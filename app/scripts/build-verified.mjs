// Verify the Dafny models that the app runs and compile each to its shared/verified/build/*.gen.js.
// Models only checked against the code by property tests (FarolMandatory.dfy) are not
// compiled; `bun run verify:all` checks every model.
//
//   bun run build:verified            (needs Dafny 4.11 on PATH, or DAFNY=/path/to/dafny)
//   bun scripts/build-verified.mjs --check
//
// `dafny translate` checks every proof first and writes no code if one fails, so each
// generated file is the proved model. Dafny emits a CommonJS script without exports
// that requires bignumber.js; this adds the exports and bundles it as one ES module
// with bignumber.js inlined, so the app gains no runtime dependency.
//
// `--check` writes nothing: it compiles each model and fails when the committed *.gen.js
// differs, so a model change without a regenerated file cannot pass. It skips the proofs,
// because `verify:all` runs it right after checking them.
import { $ } from 'bun'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Each model: its Dafny module name (also the file name) and the generated file. */
const MODELS = [{ module: 'FarolPipeline', out: 'farol-pipeline.gen.js' }]

const check = process.argv.includes('--check')
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(app, 'shared/verified')
// Compiled output sits in its own build folder, which source checks skip.
const outDir = join(dir, 'build')
// Inside node_modules so the bundler resolves bignumber.js from the app's dependencies.
const tmp = join(app, 'node_modules/.cache/farol-verified')
const dafny = process.env.DAFNY ?? 'dafny'
// Same limit as `verify:all`: the default 30 s per proof is too tight on a busy machine.
const proofs = check ? ['--no-verify'] : ['--verification-time-limit', '120']

let stale = false
for (const { module, out } of MODELS) {
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  await $`${dafny} translate js ${join(dir, `${module}.dfy`)} --output ${join(tmp, 'model')} --include-runtime ${proofs}`

  const js = await Bun.file(join(tmp, 'model.js')).text()
  await Bun.write(join(tmp, 'entry.cjs'), `${js}\nmodule.exports = { ${module}, _dafny, BigNumber }\n`)

  const built = await Bun.build({ entrypoints: [join(tmp, 'entry.cjs')], format: 'esm', target: 'node' })
  if (!built.success) {
    for (const log of built.logs) console.error(log)
    process.exit(1)
  }
  const header = `// GENERATED from ${module}.dfy by scripts/build-verified.mjs. Do not edit; run \`bun run build:verified\`.\n`
  const code = header + (await built.outputs[0].text())
  const target = Bun.file(join(outDir, out))
  if (!check) {
    await Bun.write(target, code)
    console.log(`wrote shared/verified/build/${out}`)
  } else if ((await target.exists()) && (await target.text()) === code) {
    console.log(`shared/verified/build/${out} matches ${module}.dfy`)
  } else {
    console.error(`shared/verified/build/${out} does not match ${module}.dfy: run \`bun run build:verified\` and commit it`)
    stale = true
  }
}
rmSync(tmp, { recursive: true, force: true })
if (stale) process.exit(1)
