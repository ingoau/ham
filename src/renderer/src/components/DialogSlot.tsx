import type { ReactNode } from 'react'

/**
 * A host node of its own for a dialog that mounts on demand. Without one, a
 * dialog that first mounted in front of a sibling dialog that was already
 * mounted left its overlay and sheet in the page when it closed, blocking the
 * whole window.
 */
export function DialogSlot({ children }: { children: ReactNode }) {
  return <div hidden>{children}</div>
}
