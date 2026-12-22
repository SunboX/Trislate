// Paired Node timing of two src trees. Rounds alternate fresh Node processes (base first in
// odd rounds, candidate first in even rounds) so thermal drift and background load hit both alike.
// Each process imports every model once untimed and `runs` times timed with a 1 MB semi-space, which
// mimics Chrome's small young generation, and reports the median per model.
//
//   node tools/perf/node-pair.mjs <base-root> <candidate-root> [--rounds 4] [--runs 2] [--params <json>] <model>...
//
// Roots are directories that contain `src/`. Models are relative to test/testfiles or absolute.
// Node timings are diagnostic only: confirm browser-facing speed-ups in Chrome
// (tools/browser-bench/headless.mjs), see docs/performance-tooling.md.
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * Returns the median of a list of numbers; the mean of the middle pair for even lengths.
 * @param {number[]} values Samples; not modified.
 * @returns {number} Median, or NaN for an empty list.
 */
export function median(values) {
    const sorted = [...values].sort((left, right) => left - right)
    const middle = sorted.length >> 1
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * Imports the models in this process and prints a JSON object of median milliseconds per model.
 * @param {string} root Directory containing `src/`.
 * @param {object|null} params ReadStepFile parameters.
 * @param {number} runs Timed imports per model.
 * @param {string[]} models Model paths.
 * @returns {Promise<void>} Resolves after printing.
 */
async function timeModels(root, params, runs, models) {
    const { ReadStepFile } = await import(pathToFileURL(path.join(path.resolve(root), 'src/index.mjs')).href)
    const result = {}
    for (const model of models) {
        const bytes = await readFile(path.isAbsolute(model) ? model : path.join(repoRoot, 'test/testfiles', model))
        await ReadStepFile(bytes, params)
        const times = []
        for (let run = 0; run < runs; run += 1) {
            const started = performance.now()
            await ReadStepFile(bytes, params)
            times.push(performance.now() - started)
        }
        result[model] = median(times)
    }
    process.stdout.write(JSON.stringify(result))
}

/**
 * Runs the paired rounds and prints per-model medians, the change and totals.
 * @param {string[]} argv Command-line arguments.
 * @returns {void}
 */
function pair(argv) {
    const options = { rounds: '4', runs: '2', params: 'null' }
    const positional = []
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index].startsWith('--')) {
            options[argv[index].slice(2)] = argv[index + 1]
            index += 1
        } else {
            positional.push(argv[index])
        }
    }
    const [base, candidate, ...models] = positional
    const samples = { base: {}, candidate: {} }
    /**
     * Times all models for one side in a fresh process.
     * @param {'base'|'candidate'} side Which tree to run.
     * @returns {void}
     */
    const runSide = (side) => {
        const root = side === 'base' ? base : candidate
        const output = execFileSync(
            process.execPath,
            ['--max-semi-space-size=1', fileURLToPath(import.meta.url), '--child', root, options.params, options.runs, ...models],
            { encoding: 'utf8', maxBuffer: 1 << 24 }
        )
        for (const [model, milliseconds] of Object.entries(JSON.parse(output))) {
            ;(samples[side][model] ??= []).push(milliseconds)
        }
    }
    for (let round = 1; round <= Number(options.rounds); round += 1) {
        const order = round % 2 ? ['base', 'candidate'] : ['candidate', 'base']
        for (const side of order) {
            runSide(side)
        }
        process.stderr.write(`round ${round}/${options.rounds}\n`)
    }
    let baseTotal = 0
    let candidateTotal = 0
    console.log(`${'model'.padEnd(50)} ${'base'.padStart(9)} ${'cand'.padStart(9)}  change`)
    for (const model of models) {
        const before = median(samples.base[model])
        const after = median(samples.candidate[model])
        baseTotal += before
        candidateTotal += after
        console.log(
            `${model.padEnd(50)} ${before.toFixed(1).padStart(9)} ${after.toFixed(1).padStart(9)} ${((after / before - 1) * 100).toFixed(1).padStart(6)}%`
        )
    }
    console.log(
        `${'TOTAL'.padEnd(50)} ${baseTotal.toFixed(1).padStart(9)} ${candidateTotal.toFixed(1).padStart(9)} ${((candidateTotal / baseTotal - 1) * 100).toFixed(1).padStart(6)}%`
    )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2)
    if (argv[0] === '--child') {
        const [, root, paramsJson, runs, ...models] = argv
        await timeModels(root, JSON.parse(paramsJson), Number(runs), models)
    } else {
        pair(argv)
    }
}
