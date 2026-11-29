// Loads the built Windows Hello add-on in plain Node (it's Node-API, so the
// same file works in Electron) and checks its calls answer. CI runners have no
// Windows Hello set up, so `available()` is expected to be false there.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'hello', 'dist', `hello-win32-${process.arch}.node`)
const mod = { exports: {} }
process.dlopen(mod, file)
const hello = mod.exports
for (const name of ['available', 'verify']) if (typeof hello[name] !== 'function') throw new Error(`missing export ${name}`)
console.log('available:', await hello.available())
// A handle of 0 is refused before anything is shown.
let refused = false
try {
  await hello.verify(Buffer.alloc(8), 'test')
} catch {
  refused = true
}
if (!refused) throw new Error('verify accepted a null window handle')
console.log('Windows Hello add-on OK')
