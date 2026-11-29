import { useEffect, useState } from 'react'
import { isPending, type Account } from '@shared/types'
import { avatarColor, initials } from '../util'

const CACHET = 'https://cachet.hackclub.com/users/'

// Slack user id -> its profile picture URL (null: none). Kept for the session so
// rows that scroll back into view don't ask Cachet again.
const pictures = new Map<string, Promise<string | null>>()
// URLs that failed to load, so they fall back straight away next time.
const broken = new Set<string>()

function slackPicture(id: string): Promise<string | null> {
  let p = pictures.get(id)
  if (!p) {
    p = fetch(CACHET + encodeURIComponent(id))
      .then((r) => (r.ok ? r.json() : null))
      // Cachet answers unknown ids with a placeholder and no `type`.
      .then((u: { type?: string; imageUrl?: string } | null) => (u?.type === 'user' && u.imageUrl?.startsWith('https://') ? u.imageUrl : null))
      .catch(() => {
        pictures.delete(id) // offline: try again next time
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
 * being added get a grey one with their email's initial.
 */
export function Avatar({ account, size }: { account: Account; size: number }) {
  const pending = isPending(account.status)
  const text = account.fresh && pending ? account.email.charAt(0).toUpperCase() : initials(account)
  const url = useSlackPicture(account.slack.linked ? account.slack.id : undefined)
  const [loaded, setLoaded] = useState<string | null>(null)
  const [, setFailed] = useState(0)
  const showImg = url && !broken.has(url)
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: pending ? 'var(--pending-avatar)' : avatarColor(account.id) }}
    >
      {loaded === url && showImg ? null : text}
      {showImg && (
        <img
          src={url}
          alt=""
          draggable={false}
          className={loaded === url ? 'loaded' : undefined}
          onLoad={() => setLoaded(url)}
          onError={() => {
            broken.add(url)
            setFailed((n) => n + 1)
          }}
        />
      )}
    </span>
  )
}
