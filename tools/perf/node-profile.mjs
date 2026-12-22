// Writes a V8 CPU profile (200 us sampling) of warm STEP imports in Node, for src or for a WASM build.
//
//   node --max-semi-space-size=1 tools/perf/node-profile.mjs <model> <out.cpuprofile> [--src <root with src/>]
//   node tools/perf/node-profile.mjs <model> <out.cpuprofile> --wasm [<importer.js>]
//
// The model path is relative to test/testfiles or absolute. One untimed import warms the engine, then
// two imports are profiled and the mean time is printed. By default `--wasm` uses the released reference build.
// Pass a loader built with debug symbols to see function names. Analyze the result with tools/perf/cpuprofile.mjs.
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { Session } from 'node:inspector/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { REFERENCE_MODULE } from '../lib/reference-build.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Loads the requested engine and returns an import function.
 * @param {Record<string, string|true>} options `src` root or `wasm` (true or a path to the Emscripten loader).
 * @returns {Promise<(bytes: Uint8Array) => unknown>} Synchronous or asynchronous ReadStepFile wrapper.
 */
async function loadEngine(options) {
    if (options.wasm) {
        const loader = options.wasm === true ? REFERENCE_MODULE : path.resolve(options.wasm)
        const factory = createRequire(import.meta.url)(loader)
        const reader = await factory({ locateFile: (fileName) => path.join(path.dirname(loader), fileName) })
        return (bytes) => reader.ReadStepFile(bytes, null)
    }
    const { ReadStepFile } = await import(pathToFileURL(path.join(path.resolve(options.src ?? repoRoot), 'src/index.mjs')).href)
    return (bytes) => ReadStepFile(bytes, null)
}

/**
 * Profiles two warm imports and writes the profile.
 * @param {string[]} argv Command-line arguments.
 * @returns {Promise<void>} Resolves after the profile is written.
 */
async function main(argv) {
    const [model, out, ...rest] = argv
    const options = {}
    for (let index = 0; index < rest.length; index += 1) {
        const name = rest[index].slice(2)
        const next = rest[index + 1]
        if (next !== undefined && !next.startsWith('--')) {
            options[name] = next
            index += 1
        } else {
            options[name] = true
        }
    }
    const readStep = await loadEngine(options)
    const bytes = new Uint8Array(await readFile(path.isAbsolute(model) ? model : path.join(repoRoot, 'test/testfiles', model)))
    await readStep(bytes)
    const session = new Session()
    session.connect()
    await session.post('Profiler.enable')
    await session.post('Profiler.setSamplingInterval', { interval: 200 })
    await session.post('Profiler.start')
    const started = performance.now()
    await readStep(bytes)
    await readStep(bytes)
    console.error(`mean import ${((performance.now() - started) / 2).toFixed(1)} ms`)
    const { profile } = await session.post('Profiler.stop')
    await writeFile(out, JSON.stringify(profile))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main(process.argv.slice(2))
}
