import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalAcceptanceEnv } from '../../scripts/lib/pos-local-acceptance-env.mjs'

const original = '# Preserve this comment\r\nUNRELATED="keep this"\r\nATTEMPT_STATE=pending\r\n'
const updated = original.replace('ATTEMPT_STATE=pending', 'ATTEMPT_STATE=confirmed')
const lockName = '.env.local.pos-acceptance.lock'
let directory: string
let checkout: string
let source: string

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xprout-pos-env-'))
  checkout = path.join(directory, 'workspace', 'xprout')
  fs.mkdirSync(checkout, { recursive: true })
  source = path.join(checkout, '.env.local')
})

afterEach(() => {
  vi.restoreAllMocks()
  const resolved = path.resolve(directory)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('xprout-pos-env-')) throw new Error('Refuse cleanup outside the test fixture directory')
  fs.rmSync(directory, { recursive: true, force: true })
})

function makeConfig(area: string, app: string, filename = '.env.local') {
  const root = path.join(directory, area, app)
  fs.mkdirSync(root, { recursive: true })
  const target = path.join(root, filename)
  fs.writeFileSync(target, original)
  return target
}

function makeLink(target: string) {
  try {
    fs.symlinkSync(target, source, 'file')
    return true
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

describe('POS local acceptance environment', () => {
  it('reads and replaces a regular file while preserving unrelated settings and line endings', () => {
    fs.writeFileSync(source, original)
    const config = createLocalAcceptanceEnv(source)
    expect(config.read()).toEqual({ content: original, env: { UNRELATED: 'keep this', ATTEMPT_STATE: 'pending' } })
    config.replace(original, updated)
    expect(config.read()).toEqual({ content: updated, env: { UNRELATED: 'keep this', ATTEMPT_STATE: 'confirmed' } })
    expect(fs.readdirSync(checkout)).toEqual(['.env.local'])
    if (process.platform !== 'win32') expect(fs.statSync(source).mode & 0o077).toBe(0)
  })

  it('replaces the target in an owner-configured same-app directory and preserves its link', ({ skip }) => {
    const target = makeConfig('stored-config', 'xprout')
    if (!makeLink(target)) return skip()
    const linkPath = fs.readlinkSync(source)
    const config = createLocalAcceptanceEnv(source)
    config.replace(config.read().content, updated)
    expect(fs.lstatSync(source).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(source)).toBe(linkPath)
    expect(fs.readFileSync(target, 'utf8')).toBe(updated)
    expect(fs.readdirSync(path.dirname(target))).toEqual(['.env.local'])
  })

  it('rejects symbolic links outside the same-app local configuration', ({ skip }) => {
    for (const [app, name] of [['another-app', '.env.local'], ['xprout', '.env.production']]) {
      const target = makeConfig('stored-config', app, name)
      if (!makeLink(target)) return skip()
      expect(() => createLocalAcceptanceEnv(source)).toThrowError(expect.objectContaining({ code: 'local_env_target_unsupported' }))
      expect(fs.readFileSync(target, 'utf8')).toBe(original)
      fs.unlinkSync(source)
    }
  })

  it('rejects a changed link target even when its new location and contents also match', ({ skip }) => {
    const target = makeConfig('stored-config', 'xprout')
    const alternate = makeConfig('alternate-config', 'xprout')
    if (!makeLink(target)) return skip()
    const config = createLocalAcceptanceEnv(source)
    fs.unlinkSync(source)
    if (!makeLink(alternate)) return skip()
    expect(() => config.read()).toThrowError(expect.objectContaining({ code: 'local_env_target_changed' }))
    expect(() => config.replace(original, updated)).toThrowError(expect.objectContaining({ code: 'local_env_target_changed' }))
    expect(fs.readFileSync(target, 'utf8')).toBe(original)
    expect(fs.readFileSync(alternate, 'utf8')).toBe(original)
  })

  it('preserves concurrent edits already present before replacement', () => {
    fs.writeFileSync(source, original)
    const config = createLocalAcceptanceEnv(source)
    const expected = config.read().content
    const concurrent = original + 'CONCURRENT=new\r\n'
    fs.writeFileSync(source, concurrent)
    expect(() => config.replace(expected, updated)).toThrowError(expect.objectContaining({ code: 'local_env_content_changed' }))
    expect(fs.readFileSync(source, 'utf8')).toBe(concurrent)
    expect(fs.readdirSync(checkout)).toEqual(['.env.local'])
  })

  it('preserves late concurrent edits after the replacement file is prepared', () => {
    fs.writeFileSync(source, original)
    const config = createLocalAcceptanceEnv(source)
    const concurrent = original + 'Late=edit\r\n'
    const sync = fs.fsyncSync
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(fd => {
      sync(fd)
      fs.writeFileSync(source, concurrent)
    })
    expect(() => config.replace(original, updated)).toThrowError(expect.objectContaining({ code: 'local_env_content_changed' }))
    expect(fs.readFileSync(source, 'utf8')).toBe(concurrent)
    expect(fs.readdirSync(checkout)).toEqual(['.env.local'])
  })

  it('cleans up only its own temporary file and lock after a failed atomic rename', () => {
    fs.writeFileSync(source, original)
    const unrelated = '.env.local.pos-acceptance.unrelated.tmp'
    fs.writeFileSync(path.join(checkout, unrelated), 'leave alone')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('private failure detail') })
    expect(() => createLocalAcceptanceEnv(source).replace(original, updated)).toThrowError(expect.objectContaining({
      code: 'local_env_write_failed',
      message: 'The local POS acceptance configuration could not be accessed or changed.',
    }))
    expect(fs.readFileSync(source, 'utf8')).toBe(original)
    expect(fs.readFileSync(path.join(checkout, unrelated), 'utf8')).toBe('leave alone')
    expect(fs.readdirSync(checkout).sort()).toEqual(['.env.local', unrelated].sort())
  })

  it('refuses a concurrent writer lock and leaves that lock untouched', () => {
    fs.writeFileSync(source, original)
    const lock = path.join(checkout, lockName)
    fs.mkdirSync(lock)
    expect(() => createLocalAcceptanceEnv(source).replace(original, updated)).toThrowError(expect.objectContaining({ code: 'local_env_locked' }))
    expect(fs.statSync(lock).isDirectory()).toBe(true)
    expect(fs.readFileSync(source, 'utf8')).toBe(original)
  })
})
