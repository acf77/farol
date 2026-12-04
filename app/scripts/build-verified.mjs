// Verify shared/verified/FarolPipeline.dfy and compile it to shared/verified/farol-pipeline.gen.js.
//
//   bun run build:verified            (needs Dafny 4.11 on PATH, or DAFNY=/path/to/dafny)
//
// `dafny translate` checks every proof first and writes no code if one fails, so the
// generated file is always the proved model. Dafny emits a CommonJS script without
// exports that requires bignumber.js; this adds the exports and bundles it as one ES
// module with bignumber.js inlined, so the app gains no runtime dependency.
import { $ } from 'bun'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(app, 'shared/verified')
// Inside node_modules so the bundler resolves bignumber.js from the app's dependencies.
const tmp = join(app, 'node_modules/.cache/farol-verified')
const dafny = process.env.DAFNY ?? 'dafny'

rmSync(tmp, { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })
await $`${dafny} translate js ${join(dir, 'FarolPipeline.dfy')} --output ${join(tmp, 'farol-pipeline')} --include-runtime`

const js = await Bun.file(join(tmp, 'farol-pipeline.js')).text()
await Bun.write(join(tmp, 'entry.cjs'), `${js}\nmodule.exports = { FarolPipeline, _dafny, BigNumber }\n`)

const out = await Bun.build({ entrypoints: [join(tmp, 'entry.cjs')], format: 'esm', target: 'node' })
if (!out.success) {
  for (const log of out.logs) console.error(log)
  process.exit(1)
}
const header = '// GENERATED from FarolPipeline.dfy by scripts/build-verified.mjs. Do not edit; run `bun run build:verified`.\n'
await Bun.write(join(dir, 'farol-pipeline.gen.js'), header + (await out.outputs[0].text()))
rmSync(tmp, { recursive: true, force: true })
console.log('wrote shared/verified/farol-pipeline.gen.js')
