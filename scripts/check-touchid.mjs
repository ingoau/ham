// Loads the built Touch ID add-on in plain Node (it's Node-API, so the same
// file works in Electron) and checks its calls answer. Nothing is shown: CI
// runners have no Touch ID, and a bad window handle is refused first.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'touchid', 'dist', 'touchid-darwin.node')
const mod = { exports: {} }
process.dlopen(mod, file)
const touchId = mod.exports
for (const name of ['available', 'begin', 'place', 'end']) if (typeof touchId[name] !== 'function') throw new Error(`missing export ${name}`)
console.log('available:', touchId.available())
let refused = false
try {
  await touchId.begin(Buffer.alloc(8), 0, 0, 40, 40, 'test')
} catch {
  refused = true
}
if (!refused) throw new Error('begin accepted a null window handle')
touchId.place(0, 0, 40, 40)
touchId.end()
console.log('Touch ID add-on OK')
