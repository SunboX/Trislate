import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Encodes parser Maps and exact numeric distinctions independently of V8's internal string encoding. */
function encodeResultValue(key, value) {
    if (value instanceof Map) return { stepBenchmarkMap: [...value] }
    if (typeof value === 'number' && (Object.is(value, -0) || !Number.isFinite(value))) {
        return { stepBenchmarkNumber: Object.is(value, -0) ? '-0' : String(value) }
    }
    return value
}

/**
 * Hashes pipeline result values while retaining Maps, signed zero and non-finite numbers.
 *
 * @param {object} result Parsed document, token array or importer result.
 * @returns {string} SHA-256 digest independent of internal string representations.
 */
export function createStepBenchmarkDigest(result) {
    return createHash('sha256').update(JSON.stringify(result, encodeResultValue)).digest('hex')
}

/** Benchmarks a parser stage with input reads, GC and result checks outside the timed interval. */
async function main() {
    const options = { mode: 'parse', iterations: 5, warmup: 1 }
    const files = []
    for (const argument of process.argv.slice(2)) {
        const match = /^--(mode|iterations|warmup|module|output)=(.+)$/.exec(argument)
        if (match) options[match[1]] = match[2]
        else if (argument.startsWith('--')) throw new Error(`Unknown option: ${argument}`)
        else files.push(argument)
    }
    for (const key of ['iterations', 'warmup']) {
        options[key] = Number(options[key])
        if (!Number.isSafeInteger(options[key]) || options[key] < (key === 'iterations' ? 1 : 0)) {
            throw new Error(`Invalid ${key}`)
        }
    }
    const stages = {
        tokenize: ['../src/step/tokenizer.mjs', 'tokenizeStep'],
        parse: ['../src/step/parser.mjs', 'parseStep'],
        import: ['../src/index.mjs', 'ReadStepFile']
    }
    if (!stages[options.mode] || files.length === 0) {
        throw new Error(
            'Usage: node --expose-gc tools/benchmark-step-pipeline.mjs --mode=tokenize|parse|import [--iterations=5] [--warmup=1] [--module=path] [--output=path] <files...>'
        )
    }
    const [defaultModule, exportName] = stages[options.mode]
    const moduleUrl = options.module ? pathToFileURL(resolve(options.module)) : new URL(defaultModule, import.meta.url)
    const module = await import(moduleUrl.href)
    const operation = options.mode === 'tokenize' ? (module.StepTokenizer?.tokenize ?? module[exportName]) : module[exportName]
    const measurements = []
    for (const file of files) {
        const bytes = await readFile(file)
        const input = options.mode === 'import' ? bytes : new TextDecoder().decode(bytes)
        for (let iteration = 0; iteration < options.warmup; iteration += 1) await operation(input)
        const samplesMs = []
        let digest
        for (let iteration = 0; iteration < options.iterations; iteration += 1) {
            globalThis.gc?.()
            const started = performance.now()
            let result = operation(input)
            if (options.mode === 'import') result = await result
            const milliseconds = performance.now() - started
            if (options.mode === 'import' && result?.success !== true) throw new Error(`Import failed: ${file}`)
            // Preserve Maps and numeric distinctions that ordinary JSON drops.
            const currentDigest = createStepBenchmarkDigest(result)
            if (digest && digest !== currentDigest) throw new Error(`Unstable result: ${file}`)
            digest = currentDigest
            samplesMs.push(milliseconds)
            result = null
        }
        const sorted = [...samplesMs].sort((left, right) => left - right)
        const middle = Math.floor(sorted.length / 2)
        const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
        measurements.push({ file, bytes: bytes.length, samplesMs, medianMs, digest })
    }
    const report = { node: process.version, platform: process.platform, arch: process.arch, gc: !!globalThis.gc, ...options, measurements }
    const json = JSON.stringify(report, null, 2) + '\n'
    if (options.output) await writeFile(options.output, json)
    process.stdout.write(json)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
