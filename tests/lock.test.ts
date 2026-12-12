import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const { Store } = await import('../src/main/store')
const { LockService, checkPassword, hashPassword, retryDelay, FREE_TRIES } = await import('../src/main/lock')
const { removeTempDirs, tempFile } = await import('./main-helpers')
type Biometrics = import('../src/main/lock').Biometrics

afterAll(removeTempDirs)

// Cheap scrypt so the tests run fast; the real cost is in KDF.
const kdf = { N: 1024, r: 8, p: 1 }

function setup(opts: { biometrics?: Biometrics | null; file?: string } = {}) {
  const file = opts.file ?? tempFile()
  const store = new Store(file)
  let now = 1_000_000
  const hooks = { onLock: vi.fn(), onChange: vi.fn(), forget: vi.fn(async () => {}) }
  const lock = new LockService(store, opts.biometrics ?? null, hooks, { kdf, now: () => now })
  return { file, store, lock, hooks, tick: (ms: number) => (now += ms) }
}

function fakeBiometrics(pass = true, available = true) {
  return { kind: 'touch-id' as const, available: vi.fn(async () => available), verify: vi.fn(async () => pass) }
}

describe('passwords', () => {
  it('only the same password matches its hash, and each hash has its own salt', async () => {
    const a = await hashPassword('correct horse', kdf)
    const b = await hashPassword('correct horse', kdf)
    expect(a.salt).not.toBe(b.salt)
    expect(a.hash).not.toBe(b.hash)
    expect(await checkPassword('correct horse', a)).toBe(true)
    expect(await checkPassword('correct hors', a)).toBe(false)
    expect(await checkPassword('', a)).toBe(false)
  })

  it('treats differently composed accents as the same password', async () => {
    const saved = await hashPassword('café', kdf)
    expect(await checkPassword('café', saved)).toBe(true)
  })

  it('never matches with broken saved parameters', async () => {
    const saved = await hashPassword('pw12', kdf)
    expect(await checkPassword('pw12', { ...saved, N: 1000 })).toBe(false)
  })

  it('waits only after the free tries, doubling up to a cap', () => {
    expect(retryDelay(FREE_TRIES - 1)).toBe(0)
    expect(retryDelay(FREE_TRIES)).toBe(30_000)
    expect(retryDelay(FREE_TRIES + 1)).toBe(60_000)
    expect(retryDelay(FREE_TRIES + 20)).toBe(15 * 60_000)
  })
})

describe('the app lock', () => {
  it('is off until a password is set, and then locks', async () => {
    const { lock, hooks } = setup()
    expect(lock.status()).toMatchObject({ enabled: false, locked: false })
    expect(lock.lock()).toBe(false)
    expect(await lock.enable('abc', 5)).toEqual({ ok: false, message: 'Use at least 4 characters' })
    expect(await lock.enable('abcd', 5)).toEqual({ ok: true })
    // Turning it on doesn't lock straight away.
    expect(lock.status()).toMatchObject({ enabled: true, locked: false, idleMinutes: 5 })
    expect(await lock.enable('other', 5)).toMatchObject({ ok: false })
    expect(lock.lock()).toBe(true)
    expect(hooks.onLock).toHaveBeenCalledTimes(1)
    expect(lock.isLocked()).toBe(true)
  })

  it('starts locked when a password was saved, and never saves the password itself', async () => {
    const { file, lock, store } = setup()
    await lock.enable('hunter22', 15)
    store.flush()
    expect(readFileSync(file, 'utf8')).not.toContain('hunter22')
    const again = setup({ file })
    expect(again.lock.status()).toMatchObject({ enabled: true, locked: true })
    expect(await again.lock.unlock('hunter22')).toEqual({ ok: true })
    expect(again.lock.isLocked()).toBe(false)
  })

  it('makes each try wait after too many wrong passwords, across restarts', async () => {
    const { file, lock, store, tick } = setup()
    await lock.enable('right', 15)
    lock.lock()
    for (let i = 1; i < FREE_TRIES; i++) expect(await lock.unlock('wrong')).toEqual({ ok: false, message: 'Wrong password', retryAt: null })
    const r = await lock.unlock('wrong')
    expect(r).toMatchObject({ ok: false, retryAt: 1_000_000 + 30_000 })
    // Even the right password waits.
    expect(await lock.unlock('right')).toMatchObject({ ok: false, retryAt: 1_030_000 })
    store.flush()
    expect(setup({ file }).lock.status().retryAt).not.toBeNull()
    tick(30_000)
    expect(await lock.unlock('right')).toEqual({ ok: true })
    expect(store.lock).toMatchObject({ failures: 0, retryAt: 0 })
  })

  it('checks one guess at a time, so a burst can’t get past the limit', async () => {
    const { lock, store } = setup()
    await lock.enable('right', 15)
    lock.lock()
    const results = await Promise.all(Array.from({ length: 8 }, () => lock.unlock('wrong')))
    expect(store.lock!.failures).toBe(FREE_TRIES)
    expect(results.filter((r) => !r.ok && r.message.startsWith('Too many tries'))).toHaveLength(8 - FREE_TRIES)
  })

  it('won’t take a password it can’t save', async () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ version: 99, accounts: [] }))
    const { lock } = setup({ file })
    expect(await lock.enable('abcd', 15)).toMatchObject({ ok: false })
    expect(lock.status().enabled).toBe(false)
  })

  it('locks once the computer has been idle for the chosen time, unless that’s never', async () => {
    const { lock } = setup()
    await lock.enable('abcd', 5)
    lock.idleCheck(4 * 60)
    expect(lock.isLocked()).toBe(false)
    lock.idleCheck(5 * 60)
    expect(lock.isLocked()).toBe(true)
    await lock.unlock('abcd')
    lock.setIdle(0)
    lock.idleCheck(10_000)
    expect(lock.isLocked()).toBe(false)
    // Only the offered choices.
    lock.setIdle(7)
    expect(lock.status().idleMinutes).toBe(0)
  })

  it('changes and turns off only with the current password', async () => {
    const { lock } = setup()
    await lock.enable('first', 15)
    expect(await lock.changePassword('nope', 'second')).toMatchObject({ ok: false, message: 'Wrong password' })
    expect(await lock.changePassword('first', 'abc')).toMatchObject({ ok: false })
    expect(await lock.changePassword('first', 'second')).toEqual({ ok: true })
    lock.lock()
    expect(await lock.unlock('first')).toMatchObject({ ok: false })
    expect(await lock.unlock('second')).toEqual({ ok: true })
    expect(await lock.disable('first')).toMatchObject({ ok: false })
    expect(await lock.disable('second')).toEqual({ ok: true })
    expect(lock.status()).toMatchObject({ enabled: false, locked: false })
  })

  it('forgets: signs everything out first, then turns the lock off', async () => {
    const { lock, hooks } = setup()
    await lock.enable('abcd', 15)
    lock.lock()
    hooks.forget.mockImplementationOnce(async () => {
      // Still locked while accounts sign out.
      expect(lock.isLocked()).toBe(true)
    })
    await lock.reset()
    expect(hooks.forget).toHaveBeenCalledTimes(1)
    expect(lock.status()).toMatchObject({ enabled: false, locked: false })
  })

  it('keeps a password set while accounts were signing out', async () => {
    const { lock, hooks } = setup()
    await lock.enable('abcd', 15)
    lock.lock()
    hooks.forget.mockImplementationOnce(async () => {
      await lock.unlock('abcd')
      await lock.disable('abcd')
      await lock.enable('newer', 15)
    })
    await lock.reset()
    expect(lock.status()).toMatchObject({ enabled: true })
  })

  it('stays locked if signing out fails', async () => {
    const { lock, hooks } = setup()
    await lock.enable('abcd', 15)
    lock.lock()
    hooks.forget.mockRejectedValueOnce(new Error('offline'))
    await expect(lock.reset()).rejects.toThrow('offline')
    expect(lock.status()).toMatchObject({ enabled: true, locked: true })
  })

  it('ignores an unusable saved lock', () => {
    const file = tempFile()
    writeFileSync(file, JSON.stringify({ version: 3, accounts: [], lock: { hash: 'x', salt: '', N: 1024, r: 8, p: 1 } }))
    expect(setup({ file }).lock.status()).toMatchObject({ enabled: false, locked: false })
  })
})

describe('Touch ID and Windows Hello', () => {
  it('turns on only once the person passes it, and unlocks with it', async () => {
    const bio = fakeBiometrics()
    const { lock } = setup({ biometrics: bio })
    await lock.refreshBiometry()
    expect(lock.status()).toMatchObject({ biometry: 'touch-id', biometrics: false })
    expect(await lock.setBiometrics(true)).toMatchObject({ ok: false, message: 'Set a password first' })
    await lock.enable('abcd', 15)
    bio.verify.mockResolvedValueOnce(false)
    expect(await lock.setBiometrics(true)).toEqual({ ok: false, message: '' })
    expect(lock.status().biometrics).toBe(false)
    expect(await lock.setBiometrics(true)).toEqual({ ok: true })
    expect(bio.verify).toHaveBeenLastCalledWith('turn-on')
    lock.lock()
    bio.verify.mockResolvedValueOnce(false)
    expect(await lock.unlockWithBiometrics()).toEqual({ ok: false, message: '' })
    expect(lock.isLocked()).toBe(true)
    expect(await lock.unlockWithBiometrics()).toEqual({ ok: true })
    expect(bio.verify).toHaveBeenLastCalledWith('unlock')
    expect(lock.isLocked()).toBe(false)
  })

  it('isn’t offered when it isn’t set up, even if it was turned on', async () => {
    const bio = fakeBiometrics()
    const { lock } = setup({ biometrics: bio })
    await lock.refreshBiometry()
    await lock.enable('abcd', 15)
    await lock.setBiometrics(true)
    bio.available.mockResolvedValue(false)
    await lock.refreshBiometry()
    expect(lock.status()).toMatchObject({ biometry: null, biometrics: false })
    lock.lock()
    expect(await lock.unlockWithBiometrics()).toMatchObject({ ok: false })
    expect(lock.isLocked()).toBe(true)
  })

  it('asks inside HAM’s window when it can, to approve Slack tokens', async () => {
    const inline = { verify: vi.fn(async (): Promise<string> => 'verified'), place: vi.fn(), cancel: vi.fn() }
    const bio = { ...fakeBiometrics(), inline }
    const { lock } = setup({ biometrics: bio })
    await lock.refreshBiometry()
    await lock.enable('abcd', 15)
    await lock.setBiometrics(true)
    expect(lock.status()).toMatchObject({ biometrics: true, biometryInline: true })
    const spot = { x: 10, y: 20, width: 32, height: 32 }
    expect(await lock.confirmWithBiometrics(spot)).toEqual({ ok: true })
    expect(inline.verify).toHaveBeenLastCalledWith('approve-tokens', spot)
    inline.verify.mockResolvedValueOnce('canceled')
    expect(await lock.confirmWithBiometrics(spot)).toEqual({ ok: false, message: '' })
    inline.verify.mockResolvedValueOnce('failed')
    expect(await lock.confirmWithBiometrics(spot)).toEqual({ ok: false, message: expect.stringContaining('didn’t recognize you') })
    inline.verify.mockRejectedValueOnce(new Error('Not a place for the fingerprint'))
    expect(await lock.confirmWithBiometrics(spot)).toEqual({ ok: false, message: 'Not a place for the fingerprint' })
    // Without a spot it's the system's prompt, as before.
    bio.verify.mockClear()
    expect(await lock.confirmWithBiometrics()).toEqual({ ok: true })
    expect(bio.verify).toHaveBeenCalledWith('approve-tokens')
    lock.placeBiometrics(spot)
    expect(inline.place).toHaveBeenCalledWith(spot)
    // Locking stops a check that's asking.
    lock.lock()
    expect(inline.cancel).toHaveBeenCalled()
  })

  it('unlocks inside HAM’s window too, and says why it locked', async () => {
    const inline = { verify: vi.fn(async (): Promise<string> => 'verified'), place: vi.fn(), cancel: vi.fn() }
    const { lock, store } = setup({ biometrics: { ...fakeBiometrics(), inline } })
    await lock.refreshBiometry()
    await lock.enable('abcd', 15)
    await lock.setBiometrics(true)
    expect(lock.status().reason).toBeNull()
    lock.idleCheck(store.lock!.idleMinutes * 60)
    expect(lock.status()).toMatchObject({ locked: true, reason: 'idle' })
    const spot = { x: 1, y: 2, width: 32, height: 32 }
    inline.verify.mockResolvedValueOnce('lockout')
    expect(await lock.unlockWithBiometrics(spot)).toEqual({ ok: false, message: expect.stringContaining('locked after too many tries') })
    expect(lock.isLocked()).toBe(true)
    expect(await lock.unlockWithBiometrics(spot)).toEqual({ ok: true })
    expect(inline.verify).toHaveBeenLastCalledWith('unlock', spot)
    expect(lock.isLocked()).toBe(false)
    lock.lock('screen')
    expect(lock.status().reason).toBe('screen')
  })

  it('is never offered without a system unlock', async () => {
    const { lock } = setup()
    await lock.refreshBiometry()
    await lock.enable('abcd', 15)
    expect(await lock.setBiometrics(true)).toMatchObject({ ok: false })
    expect(lock.status()).toMatchObject({ biometry: null, biometrics: false })
  })
})
