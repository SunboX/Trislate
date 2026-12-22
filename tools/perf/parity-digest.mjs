// Hash the complete public ReadStepFile result for every STEP model in DIGEST_FOLDERS
// under three parameter sets. An internal change or speed improvement must keep every hash.
//
// Usage:
//   node tools/perf/parity-digest.mjs compute [--src <root with src/>] [--out <file.json>] [--jobs 3]
//        [--sets null,abs15,inch] [--folders a,b] [--models folder/file,...]
//   node tools/perf/parity-digest.mjs compare <reference.json> <candidate.json>
//
// tools/perf/reference-digests.json stores the hashes of the generated STEP gallery scenes.
// See docs/performance-tooling.md for the comparison procedure.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** Gallery pages whose STEP models form the digest set. */
export const DIGEST_FOLDERS = Object.freeze(['step-scenes'])

/**
 * Parameter sets: importer defaults, a coarse absolute deflection and inch output with a relative
 * deflection. Deflections are in the output length unit, angles in radians.
 */
export const DIGEST_PARAMETER_SETS = Object.freeze({
    null: null,
    abs15: Object.freeze({ linearDeflectionType: 'absolute_value', linearDeflection: 15, angularDeflection: 3 }),
    inch: Object.freeze({
        linearUnit: 'inch',
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.001,
        angularDeflection: 0.65
    })
})

/**
 * Hashes a public import result. JSON.stringify writes -0 as 0, so negative zero is tagged first;
 * every other number keeps its shortest round-trip spelling, which identifies the binary64 value.
 * @param {unknown} result Value returned by ReadStepFile.
 * @returns {string} Hex SHA-256 digest.
 */
export function digestResult(result) {
    const text = JSON.stringify(result, (key, value) => (typeof value === 'number' && Object.is(value, -0) ? '__-0' : value))
    return createHash('sha256').update(text).digest('hex')
}

/**
 * Compares candidate digests with reference digests on the shared keys.
 * @param {Record<string, {digest: string, ms?: number}>} reference Reference entries keyed by `folder/file|set`.
 * @param {Record<string, {digest: string, ms?: number}>} candidate Candidate entries.
 * @returns {{compared: number, differing: string[], missing: string[]}} Shared key count, keys with another digest, reference keys absent from the candidate.
 */
export function compareDigests(reference, candidate) {
    const differing = []
    const missing = []
    let compared = 0
    for (const key of Object.keys(reference)) {
        if (!candidate[key]) {
            missing.push(key)
            continue
        }
        compared += 1
        if (reference[key].digest !== candidate[key].digest) {
            differing.push(key)
        }
    }
    return { compared, differing, missing }
}

/**
 * Lists the digest jobs for the requested folders, models and parameter sets.
 * @param {object} manifest Parsed `test/testfiles/models-manifest.json`.
 * @param {{folders?: string, models?: string, sets?: string}} options Comma-separated selections.
 * @returns {{model: string, file: string, set: string}[]} Jobs in stable order with absolute model paths.
 */
export function listDigestJobs(manifest, options) {
    const folders = options.folders ? options.folders.split(',') : DIGEST_FOLDERS
    const paths = new Map()
    const models = []
    for (const folder of folders) {
        for (const model of manifest.modelFolders[folder].models) {
            const name = `${folder}/${model.fileName}`
            paths.set(name, model.path ?? `./${folder}/${model.fileName}`)
            if (/\.(step|stp)$/i.test(model.fileName)) {
                models.push(name)
            }
        }
    }
    const selected = options.models ? options.models.split(',') : models
    const sets = (options.sets ?? 'null,abs15,inch').split(',')
    const jobs = []
    for (const model of selected) {
        const relative = decodeURIComponent(paths.get(model) ?? model)
        for (const set of sets) {
            jobs.push({ model, file: path.join(repoRoot, 'test/testfiles', relative), set })
        }
    }
    return jobs
}

/**
 * Parses `--name value` pairs.
 * @param {string[]} argv Arguments after the command.
 * @returns {Record<string, string>} Option values by name.
 */
function parseOptions(argv) {
    const options = {}
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index].startsWith('--')) {
            options[argv[index].slice(2)] = argv[index + 1]
            index += 1
        }
    }
    return options
}

/**
 * Computes the digests of one shard in this process.
 * @param {Record<string, string>} options `src`, `out`, `shard` (`i/n`) and the job selections.
 * @returns {Promise<void>} Resolves after the shard file is written.
 */
async function computeShard(options) {
    const source = path.resolve(options.src ?? repoRoot)
    const { ReadStepFile } = await import(pathToFileURL(path.join(source, 'src/index.mjs')).href)
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'test/testfiles/models-manifest.json'), 'utf8'))
    const [shard, shardCount] = options.shard.split('/').map(Number)
    const jobs = listDigestJobs(manifest, options).filter((job, index) => index % shardCount === shard)
    const entries = {}
    for (const job of jobs) {
        const bytes = new Uint8Array(await readFile(job.file))
        const started = performance.now()
        let digest
        try {
            digest = digestResult(await ReadStepFile(bytes, DIGEST_PARAMETER_SETS[job.set]))
        } catch (error) {
            digest = `THROW ${error?.message ?? error}`
        }
        entries[`${job.model}|${job.set}`] = { digest, ms: Number((performance.now() - started).toFixed(1)) }
    }
    await writeFile(options.out, JSON.stringify(entries))
}

/**
 * Runs `jobs` shard processes and merges their results into one sorted file.
 * @param {Record<string, string>} options Command-line options of `compute`.
 * @returns {Promise<void>} Resolves after the merged file is written.
 * @throws {Error} If a shard process fails.
 */
async function compute(options) {
    const jobCount = Math.max(1, Number(options.jobs ?? 3))
    const out = path.resolve(options.out ?? 'parity-digests.json')
    const directory = await mkdtemp(path.join(tmpdir(), 'parity-digest-'))
    try {
        const forwarded = Object.entries(options).filter(([name]) => !['jobs', 'out'].includes(name))
        await Promise.all(
            Array.from({ length: jobCount }, (unused, shard) => {
                const args = [
                    fileURLToPath(import.meta.url),
                    'shard',
                    '--shard',
                    `${shard}/${jobCount}`,
                    '--out',
                    path.join(directory, `${shard}.json`)
                ]
                for (const [name, value] of forwarded) {
                    args.push(`--${name}`, value)
                }
                return new Promise((resolve, reject) => {
                    const child = spawn(process.execPath, args, { stdio: 'inherit' })
                    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`digest shard ${shard} exited with ${code}`))))
                })
            })
        )
        const merged = {}
        for (let shard = 0; shard < jobCount; shard += 1) {
            Object.assign(merged, JSON.parse(await readFile(path.join(directory, `${shard}.json`), 'utf8')))
        }
        const sorted = Object.fromEntries(
            Object.keys(merged)
                .sort()
                .map((key) => [key, merged[key]])
        )
        await writeFile(out, JSON.stringify(sorted, null, 1))
        console.log(`wrote ${Object.keys(sorted).length} digests to ${out}`)
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
}

/**
 * Prints the comparison of two digest files and exits non-zero when any digest differs.
 * @param {string} referenceFile Reference digest file.
 * @param {string} candidateFile Candidate digest file.
 * @returns {Promise<void>} Resolves after printing.
 */
async function compareFiles(referenceFile, candidateFile) {
    const reference = JSON.parse(await readFile(referenceFile, 'utf8'))
    const candidate = JSON.parse(await readFile(candidateFile, 'utf8'))
    const { compared, differing, missing } = compareDigests(reference, candidate)
    for (const key of differing) {
        console.log(`DIFF ${key}`)
    }
    if (missing.length > 0) {
        console.log(`missing ${missing.length} reference entries in the candidate`)
    }
    console.log(`compared ${compared}, differing ${differing.length}`)
    process.exitCode = differing.length > 0 ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command, ...rest] = process.argv.slice(2)
    if (command === 'compute') {
        await compute(parseOptions(rest))
    } else if (command === 'shard') {
        await computeShard(parseOptions(rest))
    } else if (command === 'compare') {
        await compareFiles(rest[0], rest[1])
    } else {
        console.error('Usage: parity-digest.mjs compute [--src root] [--out file] [--jobs n] | compare <reference.json> <candidate.json>')
        process.exitCode = 2
    }
}
