// Builds the Windows Hello add-on (native/hello) into native/hello/dist, one
// file per architecture: hello-win32-x64.node and hello-win32-arm64.node.
// Only on Windows, where the MSVC toolchain is; elsewhere it does nothing.
//   node scripts/build-native.mjs            # x64 and arm64
//   node scripts/build-native.mjs x64        # just one
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TRIPLES = { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' }

if (process.platform !== 'win32') {
  console.log('Windows Hello add-on: only built on Windows, skipping.')
  process.exit(0)
}

const crate = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'hello')
const arches = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TRIPLES)
mkdirSync(join(crate, 'dist'), { recursive: true })
for (const arch of arches) {
  const triple = TRIPLES[arch]
  if (!triple) throw new Error(`Unknown architecture ${arch}`)
  execFileSync('rustup', ['target', 'add', triple], { stdio: 'inherit' })
  execFileSync('cargo', ['build', '--release', '--locked', '--target', triple], { cwd: crate, stdio: 'inherit' })
  copyFileSync(join(crate, 'target', triple, 'release', 'ham_hello.dll'), join(crate, 'dist', `hello-win32-${arch}.node`))
  console.log(`Built native/hello/dist/hello-win32-${arch}.node`)
}
