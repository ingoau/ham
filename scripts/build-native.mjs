// Builds this platform's native add-on for the app lock:
// - Windows: Windows Hello (native/hello, Rust) into native/hello/dist, one
//   file per architecture: hello-win32-x64.node and hello-win32-arm64.node.
// - macOS: Touch ID inside HAM's window (native/touchid, Objective-C) into
//   native/touchid/dist/touchid-darwin.node, one file for arm64 and x64.
// Elsewhere it does nothing.
//   node scripts/build-native.mjs            # x64 and arm64
//   node scripts/build-native.mjs x64        # just one (Windows)
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const native = join(dirname(fileURLToPath(import.meta.url)), '..', 'native')

function buildHello() {
  const TRIPLES = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' }
  const crate = join(native, 'hello')
  const arches = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TRIPLES)
  mkdirSync(join(crate, 'dist'), { recursive: true })
  for (const arch of arches) {
    const triple = TRIPLES[arch]
    if (!triple) throw new Error(`Unknown architecture ${arch}`)
    execFileSync('rustup', ['target', 'add', triple], { stdio: 'inherit' })
    execFileSync('cargo', ['build', '--release', '--locked', '--target', triple], { cwd: crate, stdio: 'inherit' })
    copyFileSync(join(crate, 'target', triple, 'release', 'ham_hello.dll'), join(crate, 'dist', `hello-win32-${arch}.node`))
    console.log(`Built native/hello/dist/hello-win32-${arch}.node`)
  }
}

function buildTouchId() {
  const dir = join(native, 'touchid')
  const headers = join(dirname(createRequire(import.meta.url).resolve('node-api-headers/package.json')), 'include')
  mkdirSync(join(dir, 'dist'), { recursive: true })
  // Electron needs macOS 12, which is also when the embedded Touch ID view arrived.
  // Node-API symbols come from Electron when it loads the add-on.
  execFileSync(
    'xcrun',
    [
      'clang', '-bundle', '-undefined', 'dynamic_lookup', '-fobjc-arc', '-fmodules', '-O2',
      '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror',
      '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0',
      '-I', headers,
      '-framework', 'AppKit', '-framework', 'LocalAuthentication', '-weak_framework', 'LocalAuthenticationEmbeddedUI',
      '-o', join(dir, 'dist', 'touchid-darwin.node'),
      join(dir, 'touchid.m')
    ],
    { stdio: 'inherit' }
  )
  console.log('Built native/touchid/dist/touchid-darwin.node')
}

if (process.platform === 'win32') buildHello()
else if (process.platform === 'darwin') buildTouchId()
else console.log('No native add-on on this platform, skipping.')
