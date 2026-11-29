import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, systemPreferences: {} }))
const { oneAtATime } = await import('../src/main/biometrics')

describe('system unlock prompts', () => {
  it('shows one at a time: a second ask shares the open prompt', async () => {
    let answer: (v: boolean) => void = () => {}
    const verify = vi.fn(() => new Promise<boolean>((r) => (answer = r)))
    const bio = oneAtATime({ kind: 'windows-hello', available: async () => true, verify })
    const first = bio.verify('unlock')
    const second = bio.verify('unlock')
    expect(verify).toHaveBeenCalledTimes(1)
    answer(true)
    expect(await Promise.all([first, second])).toEqual([true, true])
    // Once answered, the next ask prompts again.
    const third = bio.verify('turn-on')
    expect(verify).toHaveBeenCalledTimes(2)
    answer(false)
    expect(await third).toBe(false)
  })
})
