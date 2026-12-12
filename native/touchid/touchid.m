// Touch ID inside HAM's own window, for approving an agent's request for Slack
// tokens (see src/main/biometrics.ts). macOS's LAAuthenticationView draws just
// the fingerprint, in a view HAM places over its own dialog, so there's no
// system sheet on top: the dialog says what it's for.
//
// Every call runs on Electron's main thread, which is also AppKit's.
// - available(): whether this macOS has the embedded view.
// - begin(view, x, y, width, height, reason): put the fingerprint at that spot
//   (points from the top left of the window's content view, drawn at the
//   biggest of its sizes that fits, centred) and ask for Touch ID. Resolves "verified", "canceled", "failed" (too many wrong fingers),
//   "lockout", "unavailable", or why it couldn't check. One at a time: a new
//   begin cancels the one before.
// - place(x, y, width, height): move the fingerprint (the window resized).
// - end(): stop asking and take the fingerprint away; begin's promise resolves "canceled".
//
// Like the system prompt, it only answers "is it the person at the computer?".

#define NAPI_VERSION 8
#include <node_api.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
#import <AppKit/AppKit.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <LocalAuthenticationEmbeddedUI/LocalAuthenticationEmbeddedUI.h>

static LAContext *current;
static NSView *currentView;

typedef struct {
  char *result;
  // The fingerprint view this answer is for (retained), to take it away.
  void *view;
} Answer;

// The view draws at a fixed size per control size (16, 32, 64 or 128 points):
// the biggest that fits the spot, centred in it.
static NSControlSize sizeFor(double width, double height) {
  double side = fmin(width, height);
  return side >= 128 ? NSControlSizeLarge : side >= 64 ? NSControlSizeRegular : side >= 32 ? NSControlSizeSmall : NSControlSizeMini;
}

static NSRect frameIn(NSView *host, NSView *view, double x, double y, double width, double height) {
  NSSize size = view.fittingSize;
  if (size.width <= 0 || size.height <= 0) size = NSMakeSize(width, height);
  double left = x + (width - size.width) / 2, top = y + (height - size.height) / 2;
  CGFloat bottom = host.isFlipped ? top : NSHeight(host.bounds) - top - size.height;
  return NSMakeRect(round(left), round(bottom), size.width, size.height);
}

static void place(double x, double y, double width, double height) {
  NSView *host = currentView.superview;
  if (host) currentView.frame = frameIn(host, currentView, x, y, width, height);
}

static void takeAway(NSView *view) {
  if (!view) return;
  [view removeFromSuperview];
  if (currentView == view) {
    currentView = nil;
    current = nil;
  }
}

static const char *describe(NSError *error) {
  switch (error.code) {
    case LAErrorUserCancel:
    case LAErrorAppCancel:
    case LAErrorSystemCancel:
    case LAErrorUserFallback:
      return "canceled";
    case LAErrorAuthenticationFailed:
      return "failed";
    case LAErrorBiometryLockout:
      return "lockout";
    case LAErrorBiometryNotAvailable:
    case LAErrorBiometryNotEnrolled:
    case LAErrorPasscodeNotSet:
      return "unavailable";
    default:
      return error.localizedDescription.UTF8String ?: "Touch ID didn’t work";
  }
}

// On the JS thread, once Touch ID answers.
static void settle(napi_env env, napi_value js_callback, void *context, void *data) {
  Answer *answer = data;
  if (answer) {
    takeAway((__bridge_transfer NSView *)answer->view);
    if (env) {
      napi_value text;
      napi_create_string_utf8(env, answer->result, NAPI_AUTO_LENGTH, &text);
      napi_resolve_deferred(env, (napi_deferred)context, text);
    }
    free(answer->result);
    free(answer);
  }
}

static void end(void) {
  LAContext *context = current;
  NSView *view = currentView;
  current = nil;
  currentView = nil;
  [view removeFromSuperview];
  // Its reply comes back as LAErrorAppCancel, which resolves begin's promise.
  [context invalidate];
}

static bool numbers(napi_env env, napi_value *args, size_t from, double *out) {
  for (size_t i = 0; i < 4; i++) {
    if (napi_get_value_double(env, args[from + i], &out[i]) != napi_ok || !isfinite(out[i])) return false;
  }
  return out[2] > 0 && out[3] > 0 && out[2] <= 400 && out[3] <= 400;
}

static napi_value js_available(napi_env env, napi_callback_info info) {
  bool ok = NSClassFromString(@"LAAuthenticationView") != nil;
  napi_value result;
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value js_begin(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value args[6];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 6) {
    napi_throw_type_error(env, NULL, "begin(view, x, y, width, height, reason)");
    return NULL;
  }
  void *handle = NULL;
  size_t length = 0;
  bool isBuffer = false;
  napi_is_buffer(env, args[0], &isBuffer);
  if (isBuffer) napi_get_buffer_info(env, args[0], &handle, &length);
  if (!handle || length < sizeof(void *) || !*(void **)handle) {
    napi_throw_type_error(env, NULL, "Not a window handle");
    return NULL;
  }
  double rect[4];
  if (!numbers(env, args, 1, rect)) {
    napi_throw_range_error(env, NULL, "Not a place for the fingerprint");
    return NULL;
  }
  char reason[512] = "";
  napi_get_value_string_utf8(env, args[5], reason, sizeof reason, NULL);

  napi_deferred deferred;
  napi_value promise;
  napi_create_promise(env, &deferred, &promise);
  napi_value resolved;

  if (current) end();
  Class viewClass = NSClassFromString(@"LAAuthenticationView");
  LAContext *context = [LAContext new];
  NSError *error = nil;
  if (!viewClass || ![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&error]) {
    napi_create_string_utf8(env, viewClass ? describe(error) : "unavailable", NAPI_AUTO_LENGTH, &resolved);
    napi_resolve_deferred(env, deferred, resolved);
    return promise;
  }

  napi_value name;
  napi_create_string_utf8(env, "HAM Touch ID", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function tsfn;
  if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, deferred, settle, &tsfn) != napi_ok) {
    napi_create_string_utf8(env, "Touch ID didn’t start", NAPI_AUTO_LENGTH, &resolved);
    napi_resolve_deferred(env, deferred, resolved);
    return promise;
  }

  NSView *host = (__bridge NSView *)*(void **)handle;
  LAAuthenticationView *view = [[viewClass alloc] initWithContext:context controlSize:sizeFor(rect[2], rect[3])];
  [host addSubview:view positioned:NSWindowAbove relativeTo:nil];
  current = context;
  currentView = view;
  place(rect[0], rect[1], rect[2], rect[3]);
  // Keep the same distance from the top as the window resizes, until HAM moves it.
  view.autoresizingMask = host.isFlipped ? NSViewMaxYMargin : NSViewMinYMargin;

  void *viewRef = (__bridge_retained void *)view;
  NSString *localized = reason[0] ? [NSString stringWithUTF8String:reason] : @"approve this";
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics
          localizedReason:localized
                    reply:^(BOOL success, NSError *failure) {
                      Answer *answer = malloc(sizeof(Answer));
                      answer->result = strdup(success ? "verified" : describe(failure));
                      answer->view = viewRef;
                      // Refused when HAM is quitting (Node has gone): nothing will settle it, so let it go here.
                      if (napi_call_threadsafe_function(tsfn, answer, napi_tsfn_blocking) != napi_ok) {
                        free(answer->result);
                        free(answer);
                        CFRelease(viewRef);
                      }
                      napi_release_threadsafe_function(tsfn, napi_tsfn_release);
                    }];
  return promise;
}

static napi_value js_place(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  double rect[4];
  if (argc == 4 && numbers(env, args, 0, rect)) place(rect[0], rect[1], rect[2], rect[3]);
  return NULL;
}

static napi_value js_end(napi_env env, napi_callback_info info) {
  end();
  return NULL;
}

// HAM quitting mid-check: stop it, so it doesn't answer into a Node that's gone.
static void cleanup(void *unused) {
  end();
}

NAPI_MODULE_INIT() {
  napi_add_env_cleanup_hook(env, cleanup, NULL);
  napi_property_descriptor props[] = {
    {"available", NULL, js_available, NULL, NULL, NULL, napi_default, NULL},
    {"begin", NULL, js_begin, NULL, NULL, NULL, napi_default, NULL},
    {"place", NULL, js_place, NULL, NULL, NULL, napi_default, NULL},
    {"end", NULL, js_end, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof props / sizeof *props, props);
  return exports;
}
