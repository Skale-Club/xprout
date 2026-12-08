import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import dotenv from 'dotenv'

const envName = '.env.local'
const equal = (left, right) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right

function failure(code) {
  return Object.assign(new Error('The local POS acceptance configuration could not be accessed or changed.'), { code })
}

function checked(code, operation) {
  try {
    return operation()
  } catch (error) {
    if (typeof error?.code === 'string' && error.code.startsWith('local_env_')) throw error
    throw failure(code)
  }
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino
}

export function createLocalAcceptanceEnv(localPath) {
  const source = path.resolve(localPath)
  const target = checked('local_env_unavailable', () => {
    if (!equal(path.basename(source), envName)) throw failure('local_env_target_unsupported')
    const sourceFile = fs.lstatSync(source)
    const resolved = fs.realpathSync(source)
    if (!equal(path.basename(resolved), envName) || !fs.lstatSync(resolved).isFile()) throw failure('local_env_target_unsupported')
    // An existing owner-configured link can point to this app's separate
    // configuration directory. Keep that exact target for this handle.
    if (!sourceFile.isFile() && !(sourceFile.isSymbolicLink() && equal(path.basename(path.dirname(resolved)), 'xprout'))) {
      throw failure('local_env_target_unsupported')
    }
    return resolved
  })

  function assertTarget() {
    checked('local_env_target_changed', () => {
      if (!equal(fs.realpathSync(source), target) || !fs.lstatSync(target).isFile()) throw failure('local_env_target_changed')
    })
  }

  function readContent() {
    return checked('local_env_read_failed', () => {
      assertTarget()
      const file = fs.openSync(target, 'r')
      try {
        const opened = fs.fstatSync(file)
        const current = fs.lstatSync(target)
        if (!opened.isFile() || !current.isFile() || !sameFile(opened, current)) {
          throw failure('local_env_target_changed')
        }
        const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file))
        assertTarget()
        const latest = fs.lstatSync(target)
        if (!sameFile(opened, latest)) throw failure('local_env_target_changed')
        if (opened.size !== latest.size || opened.mtimeMs !== latest.mtimeMs) throw failure('local_env_content_changed')
        return content
      } finally {
        fs.closeSync(file)
      }
    })
  }

  function read() {
    const content = readContent()
    return { content, env: dotenv.parse(content) }
  }

  function replace(expectedContent, nextContent) {
    if (typeof expectedContent !== 'string' || typeof nextContent !== 'string') throw failure('local_env_invalid_content')
    assertTarget()
    const lock = path.join(path.dirname(target), '.env.local.pos-acceptance.lock')
    const acquired = checked('local_env_lock_failed', () => {
      try {
        fs.mkdirSync(lock, { mode: 0o700 })
      } catch (error) {
        if (error?.code === 'EEXIST') throw failure('local_env_locked')
        throw error
      }
      return fs.lstatSync(lock)
    })
    try {
      checked('local_env_write_failed', () => {
        if (readContent() !== expectedContent) throw failure('local_env_content_changed')
        const temporary = path.join(path.dirname(target), `.env.local.pos-acceptance.${randomUUID()}.tmp`)
        const fd = fs.openSync(temporary, 'wx', 0o600)
        let renamed = false
        try {
          try {
            fs.writeFileSync(fd, nextContent, 'utf8')
            fs.fsyncSync(fd)
          } finally {
            fs.closeSync(fd)
          }
          // The lock serializes these helpers. A separate editor need not use
          // it, so reread the file immediately before the atomic replacement.
          if (readContent() !== expectedContent) throw failure('local_env_content_changed')
          fs.renameSync(temporary, target)
          renamed = true
        } finally {
          if (!renamed) fs.unlinkSync(temporary)
        }
      })
    } finally {
      checked('local_env_lock_release_failed', () => {
        if (!sameFile(acquired, fs.lstatSync(lock))) throw failure('local_env_lock_release_failed')
        fs.rmdirSync(lock)
      })
    }
  }

  return { read, replace }
}
