// HAM's keyboard shortcuts, for the Keyboard Shortcuts settings and tooltips.
// The menu's own accelerators live in src/main/menu.ts; keep the two in step.

/** One key in a shortcut: "mod" is ⌘ on macOS and Ctrl elsewhere; "view" is ⌃ on macOS and Alt elsewhere. */
export type Key = 'mod' | 'view' | 'shift' | 'alt' | 'ctrl' | string

export interface Shortcut {
  id: string
  label: string
  /** Alternatives: each is the keys pressed together. */
  keys: Key[][]
}

export interface ShortcutGroup {
  name: string
  shortcuts: Shortcut[]
}

const s = (id: string, label: string, ...keys: Key[][]): Shortcut => ({ id, label, keys })

export const SHORTCUTS: ShortcutGroup[] = [
  {
    name: 'General',
    shortcuts: [
      s('palette', 'Search accounts and actions', ['mod', 'K'], ['mod', 'F']),
      s('add', 'Add accounts', ['mod', 'N']),
      s('search', 'Search accounts', ['/']),
      s('filter', 'Filter accounts', ['mod', 'shift', 'L']),
      s('view-n', 'Switch to view 1 to 9', ['view', '1–9']),
      s('settings', 'Settings', ['mod', ',']),
      s('shortcuts', 'Keyboard shortcuts', ['mod', '/'], ['?']),
      s('lock', 'Lock HAM', ['mod', 'L'])
    ]
  },
  {
    name: 'Grid',
    shortcuts: [
      s('move', 'Move between cells', ['←'], ['↑'], ['→'], ['↓'], ['Tab'], ['shift', 'Tab']),
      s('extend', 'Extend the selection', ['shift', '←'], ['shift', '↑'], ['shift', '→'], ['shift', '↓']),
      s('edit', 'Edit a cell', ['↵'], ['F2']),
      s('cancel', 'Cancel editing', ['Esc']),
      s('copy', 'Copy cells', ['mod', 'C']),
      s('cut', 'Cut cells', ['mod', 'X']),
      s('paste', 'Paste cells', ['mod', 'V']),
      s('clear', 'Clear cells', ['⌫']),
      s('fill-down', 'Fill down', ['mod', 'D']),
      s('undo', 'Undo', ['mod', 'Z']),
      s('redo', 'Redo', ['mod', 'shift', 'Z']),
      s('apply', 'Apply changes', ['mod', 'S'])
    ]
  },
  {
    name: 'Accounts',
    shortcuts: [
      s('panel', 'Show or hide the account panel', ['mod', 'I'], ['Space']),
      s('pick', 'Select or deselect the row', ['shift', 'Space'], ['X']),
      s('select-all', 'Select all accounts', ['mod', 'A']),
      s('deselect', 'Deselect all', ['mod', 'shift', 'A']),
      s('next', 'Next or previous account', ['J'], ['K'], ['↓'], ['↑']),
      s('ends', 'First or last account', ['G'], ['shift', 'G'], ['Home'], ['End']),
      s('open-n', 'Open account 1 to 9', ['mod', '1–9']),
      s('refresh', 'Refresh', ['mod', 'R']),
      s('hca', 'Open Hack Club Auth', ['mod', 'shift', 'D'], ['A']),
      s('slack', 'Open Slack', ['S']),
      s('copy-email', 'Copy email', ['C']),
      s('local-name', 'Edit local name', ['E']),
      s('pin', 'Pin or unpin', ['mod', 'shift', 'P']),
      s('move-row', 'Move up or down', ['alt', 'mod', '↑'], ['alt', 'mod', '↓']),
      s('new-group', 'New group', ['mod', 'shift', 'N']),
      s('new-tag', 'New tag', ['mod', 'shift', 'T'])
    ]
  }
]

/** How a key reads on this platform. */
export function keyLabel(key: Key, mac: boolean): string {
  switch (key) {
    case 'mod':
      return mac ? '⌘' : 'Ctrl'
    case 'shift':
      return mac ? '⇧' : 'Shift'
    case 'alt':
      return mac ? '⌥' : 'Alt'
    case 'view':
      return mac ? '⌃' : 'Alt'
    case 'ctrl':
      return mac ? '⌃' : 'Ctrl'
    // Windows and Linux fonts often lack these glyphs: spell them out there.
    case '↵':
      return mac ? '↵' : 'Enter'
    case '⌫':
      return mac ? '⌫' : 'Backspace'
    default:
      return key
  }
}

/** One key combination as one string: "⌘⇧N" on macOS, "Ctrl+Shift+N" elsewhere. */
export function comboText(keys: Key[], mac: boolean): string {
  return keys.map((k) => keyLabel(k, mac)).join(mac ? '' : '+')
}

export const shortcutById = (id: string): Shortcut | undefined => SHORTCUTS.flatMap((g) => g.shortcuts).find((x) => x.id === id)

/** A shortcut's first key combination as one string, for tooltips: "⌘Z" or "Ctrl+Z". */
export function shortcutText(id: string, mac: boolean): string {
  const sc = shortcutById(id)
  return sc ? comboText(sc.keys[0], mac) : ''
}
