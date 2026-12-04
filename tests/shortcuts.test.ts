import { describe, expect, it } from 'vitest'
import { comboText, shortcutText } from '../src/renderer/src/shortcuts'

describe('shortcut text', () => {
  it('uses symbols on macOS and spells keys out elsewhere', () => {
    expect(shortcutText('new-group', true)).toBe('⌘⇧N')
    expect(shortcutText('new-group', false)).toBe('Ctrl+Shift+N')
    expect(comboText(['↵'], false)).toBe('Enter')
    expect(comboText(['⌫'], false)).toBe('Backspace')
    expect(comboText(['↵'], true)).toBe('↵')
  })
})
