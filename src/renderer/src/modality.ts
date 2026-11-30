// Which kind of input was used last, kept on <html data-input="pointer|keyboard">.
// Focus rings show for keyboard use only (styles.css): after a click, focus that
// moves by itself (a popover handing focus back to its trigger, a dialog focusing
// its first item) stays put for the keyboard but doesn't light up.

/** Keys that move focus or act on it. Escape (closing something you clicked open), shortcuts with a modifier and typing don't count. */
const NAV_KEYS = new Set(['Tab', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])

export function trackInputModality(doc: Document = document): () => void {
  const root = doc.documentElement
  const set = (mode: 'pointer' | 'keyboard') => {
    if (root.dataset.input !== mode) root.dataset.input = mode
  }
  const onPointer = () => set('pointer')
  const onKey = (e: KeyboardEvent) => {
    if (!e.metaKey && !e.ctrlKey && !e.altKey && NAV_KEYS.has(e.key)) set('keyboard')
  }
  doc.addEventListener('pointerdown', onPointer, true)
  doc.addEventListener('keydown', onKey, true)
  return () => {
    doc.removeEventListener('pointerdown', onPointer, true)
    doc.removeEventListener('keydown', onKey, true)
  }
}
