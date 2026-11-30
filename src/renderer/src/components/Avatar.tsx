import { useEffect, useState } from 'react'
import { User } from 'lucide-react'
import { isPending, type Account } from '@shared/types'
import { avatarColor, initials, nameless } from '../util'

const CACHET = 'https://cachet.hackclub.com/users/'
const LIMIT = 6 // requests to Cachet at once
const QUEUED_RETRIES = [3000, 8000] // waits after a 202 (Cachet is still fetching the user)

// Slack user id -> its profile picture URL (null: none). Kept for the session so
// rows that scroll back into view don't ask Cachet again.
const pictures = new Map<string, Promise<string | null>>()
// Pictures that have loaded (shown at once on remount) or failed (initials at once).
const loadedUrls = new Set<string>()
const broken = new Set<string>()

/** Forget every cached picture (HAM is locking). */
export function forgetAvatars() {
  pictures.clear()
  loadedUrls.clear()
  broken.clear()
}

let active = 0
const waiting: (() => void)[] = []
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= LIMIT) await new Promise<void>((go) => waiting.push(go))
  active++
  try {
    return await task()
  } finally {
    active--
    waiting.shift()?.()
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function lookup(id: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    const r = await limited(() => fetch(CACHET + encodeURIComponent(id)))
    // 202: not cached yet, Cachet is fetching it. Its body is a placeholder.
    if (r.status === 202 && attempt < QUEUED_RETRIES.length) {
      await sleep(QUEUED_RETRIES[attempt])
      continue
    }
    if (r.status === 202 || !r.ok) throw new Error(`Cachet: ${r.status}`)
    const u = (await r.json()) as { type?: string; imageUrl?: string }
    return u?.type === 'user' && u.imageUrl?.startsWith('https://') ? u.imageUrl : null
  }
}

function slackPicture(id: string): Promise<string | null> {
  let p = pictures.get(id)
  if (!p) {
    p = lookup(id).catch(() => {
      pictures.delete(id) // offline, rate limited or still queued: try again on the next mount
      return null
    })
    pictures.set(id, p)
  }
  return p
}

function useSlackPicture(id: string | undefined): string | null {
  const [found, setFound] = useState<{ id: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!id) return
    let live = true
    void slackPicture(id).then((url) => live && setFound({ id, url }))
    return () => {
      live = false
    }
  }, [id])
  return id && found?.id === id ? found.url : null
}

/**
 * The account's Slack profile picture, from Cachet. Until it loads, and for
 * accounts without one, a coloured square with its initials. Accounts still
 * being added get a muted tile: a person while there's no name yet, else initials.
 */
export function Avatar({ account, size }: { account: Account; size: number }) {
  const pending = isPending(account.status)
  const unnamed = nameless(account)
  // Pending accounts stay grey, even ones signing in again.
  const url = useSlackPicture(account.slack.linked && !pending ? account.slack.id : undefined)
  const [, rerender] = useState(0)
  const showImg = url && !broken.has(url)
  const loaded = showImg && loadedUrls.has(url)
  return (
    <span
      className={pending ? 'avatar pending' : 'avatar'}
      aria-hidden="true"
      // Small avatars keep 10px initials (readable at grid size); bigger ones scale.
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)), background: pending ? undefined : avatarColor(account.id) }}
    >
      {loaded ? null : unnamed ? <User size={Math.round(size * 0.55)} strokeWidth={2.25} /> : initials(account)}
      {showImg && (
        <img
          src={url}
          alt=""
          draggable={false}
          className={loaded ? 'loaded' : undefined}
          onLoad={() => {
            loadedUrls.add(url)
            rerender((n) => n + 1)
          }}
          onError={() => {
            broken.add(url)
            rerender((n) => n + 1)
          }}
        />
      )}
    </span>
  )
}
