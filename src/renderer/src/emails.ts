const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export function isEmail(value: string): boolean {
  return EMAIL.test(value)
}

/** Pasted text split on newlines, commas and semicolons, blanks dropped. */
export function splitEmailList(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

/** Emails from pasted text: split on newlines, commas and semicolons. */
export function parseEmailList(text: string): string[] {
  return splitEmailList(text).filter((s) => EMAIL.test(s))
}
