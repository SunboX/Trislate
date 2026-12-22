// Compares the public meshes of src with the shipped WASM build for every STEP file below test/testfiles.
// The gallery digest (parity-digest.mjs) checks complete public results for selected folders.
// This command also covers models outside those folders, including malformed inputs.
//
//   node tools/perf/reference-corpus.mjs compute wasm|<root with src> --out <result.json>
//       [--jobs 4] [--filter <regexp>] [--sets null,abs15,inch]
//   node tools/perf/reference-corpus.mjs report <wasm.json> <reference.json> [<candidate.json>] [--list]
//   node tools/perf/reference-corpus.mjs files <wasm.json> <candidate.json>
//
// A child process per job imports the files, so an abort or an endless loop costs one entry, not the run.
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DIGEST_PARAMETER_SETS } from './parity-digest.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from '../lib/reference-build.mjs'

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CORPUS = path.join(REPOSITORY, 'test/testfiles')
const TIMEOUT_MS = 60_000
/** Entry hashes that state why an import gave no comparable result. */
const FAILURES = new Set(['THROW', 'TIMEOUT', 'EXIT'])

/**
 * @typedef {object} CorpusEntry
 * @property {string} hash Hash of all mesh arrays, or `THROW`, `TIMEOUT` or `EXIT`.
 * @property {string} [counts] Vertices/triangles per mesh, separated by spaces; the message of a thrown error.
 * @property {number} [triangles] Triangles of all meshes.
 * @property {number} [ms] Import time in the child process, without reading the file.
 */

/**
 * @typedef {object} CorpusComparison
 * @property {number} entries Entries that both results contain.
 * @property {number} comparable Entries for which WASM gives a result.
 * @property {number} referenceExact Comparable entries whose reference meshes equal the WASM meshes.
 * @property {number} candidateExact Comparable entries whose candidate meshes equal the WASM meshes.
 * @property {string[]} gained Keys that only the candidate imports exactly.
 * @property {string[]} lost Keys that only the reference imports exactly.
 * @property {string[]} changed Keys that differ between both and equal WASM in neither.
 * @property {string[]} slower Keys that take more than a second and more than three times the reference time.
 */

/**
 * Reads one numeric array of a public mesh.
 * @param {object} mesh Mesh of a `ReadStepFile` result.
 * @param {'position'|'normal'|'index'} name Array to read.
 * @returns {ArrayLike<number>} Values, or an empty array when the mesh has none.
 */
function meshArray(mesh, name) {
    return (name === 'index' ? mesh.index?.array : mesh.attributes?.[name]?.array) ?? []
}

/**
 * Hashes positions, normals and indices of an import result. Negative zero counts as zero, because the JSON bridge of the WASM
 * build does not keep its sign.
 * @param {{meshes?: object[]}} result Result of `ReadStepFile`.
 * @returns {CorpusEntry} Hash and counts of the result.
 */
export function summarizeMeshes(result) {
    const hash = createHash('sha256')
    const counts = []
    let triangles = 0
    for (const mesh of result.meshes ?? []) {
        for (const name of ['position', 'normal', 'index']) {
            const values = Float64Array.from(meshArray(mesh, name), (value) => value + 0)
            hash.update(`${name}${values.length};`)
            hash.update(new Uint8Array(values.buffer))
        }
        const meshTriangles = meshArray(mesh, 'index').length / 3
        counts.push(`${meshArray(mesh, 'position').length / 3}/${meshTriangles}`)
        triangles += meshTriangles
    }
    return { hash: hash.digest('hex').slice(0, 24), counts: counts.join(' '), triangles }
}

/**
 * States whether an entry holds meshes that can be compared.
 * @param {CorpusEntry|undefined} entry Entry of a result file.
 * @returns {boolean} False for missing entries, errors, aborts and timeouts.
 */
function isComparable(entry) {
    return entry !== undefined && !FAILURES.has(entry.hash)
}

/**
 * States whether two entries hold identical meshes.
 * @param {CorpusEntry|undefined} first First entry.
 * @param {CorpusEntry|undefined} second Second entry.
 * @returns {boolean} True when both are comparable and their hashes are equal.
 */
function isExact(first, second) {
    return isComparable(first) && isComparable(second) && first.hash === second.hash
}

/**
 * Compares two src results with the WASM result.
 * @param {Record<string, CorpusEntry>} wasm Entries of the WASM build by file and parameter set.
 * @param {Record<string, CorpusEntry>} reference Entries of the src tree to compare against.
 * @param {Record<string, CorpusEntry>} candidate Entries of the changed src tree.
 * @returns {CorpusComparison} Counts and the keys of all changes.
 */
export function compareCorpora(wasm, reference, candidate) {
    const keys = Object.keys(reference).filter((key) => wasm[key] && candidate[key])
    const comparable = keys.filter((key) => isComparable(wasm[key]))
    const differing = keys.filter((key) => reference[key].hash !== candidate[key].hash)
    return {
        entries: keys.length,
        comparable: comparable.length,
        referenceExact: comparable.filter((key) => isExact(wasm[key], reference[key])).length,
        candidateExact: comparable.filter((key) => isExact(wasm[key], candidate[key])).length,
        gained: differing.filter((key) => isExact(wasm[key], candidate[key])),
        lost: differing.filter((key) => isExact(wasm[key], reference[key])),
        changed: differing.filter((key) => !isExact(wasm[key], reference[key]) && !isExact(wasm[key], candidate[key])),
        slower: keys.filter((key) => candidate[key].ms > 1000 && candidate[key].ms > 3 * (reference[key].ms ?? Infinity))
    }
}

/**
 * Describes an entry in one word or by its mesh counts.
 * @param {CorpusEntry} entry Entry of a result file.
 * @returns {string} Failure name, vertices/triangles per mesh, or `-` without meshes.
 */
function describeEntry(entry) {
    return isComparable(entry) ? entry.counts || '-' : entry.hash
}

/**
 * Loads the reader to measure in a child process.
 * @param {string} engine `wasm` or a directory that contains `src`.
 * @returns {Promise<function(Uint8Array, object|null): object|Promise<object>>} `ReadStepFile` of the engine.
 */
async function loadReader(engine) {
    if (engine !== 'wasm') {
        return (await import(pathToFileURL(path.join(engine, 'src/index.mjs')).href)).ReadStepFile
    }
    const module = await createRequire(import.meta.url)(REFERENCE_MODULE)({
        locateFile: (file) => path.join(REFERENCE_DIR, file),
        print: () => {},
        printErr: () => {}
    })
    return (bytes, parameters) => module.ReadStepFile(bytes, parameters)
}

/**
 * Answers import requests of the parent process until it disconnects.
 * @param {string} engine Engine name as in {@link loadReader}.
 * @returns {Promise<void>} Resolves after the request handler is installed.
 */
async function runChild(engine) {
    const read = await loadReader(engine)
    process.on('message', async ({ file, set }) => {
        const bytes = new Uint8Array(readFileSync(path.join(CORPUS, file)))
        const started = performance.now()
        let entry
        try {
            entry = summarizeMeshes(await read(bytes, DIGEST_PARAMETER_SETS[set]))
        } catch (error) {
            entry = { hash: 'THROW', counts: String(error?.message ?? error).slice(0, 80) }
        }
        entry.ms = Math.round(performance.now() - started)
        process.send(entry)
    })
    process.send({ ready: true })
}

/**
 * Waits for the next message of a child process.
 * @param {import('node:child_process').ChildProcess} child Child that was started or got a request.
 * @returns {Promise<object>} The message, or an `EXIT` entry when the child ends first.
 */
function nextMessage(child) {
    return new Promise((resolve) => {
        /**
         * Reports the end of the child as a failed entry.
         * @returns {void}
         */
        const onExit = () => {
            child.off('message', onMessage)
            resolve({ hash: 'EXIT' })
        }
        /**
         * Passes the answer on.
         * @param {object} message Entry or ready signal.
         * @returns {void}
         */
        const onMessage = (message) => {
            child.off('exit', onExit)
            resolve(message)
        }
        child.once('message', onMessage)
        child.once('exit', onExit)
    })
}

/**
 * Imports one file in a child process and gives up after a minute.
 * @param {import('node:child_process').ChildProcess} child Ready child process.
 * @param {{file: string, set: string}} job File below the corpus directory and parameter set.
 * @returns {Promise<CorpusEntry>} Entry of the import.
 */
async function runJob(child, job) {
    let timer
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ hash: 'TIMEOUT' }), TIMEOUT_MS)
    })
    const answer = nextMessage(child)
    child.send(job)
    const entry = await Promise.race([answer, timeout])
    clearTimeout(timer)
    return entry
}

/**
 * Imports all selected files with one engine.
 * @param {string} engine Engine name as in {@link loadReader}.
 * @param {{jobs: number, filter: RegExp, sets: string[]}} options Child processes, path filter and parameter sets.
 * @returns {Promise<Record<string, CorpusEntry>>} Entries by `file|set`.
 */
export async function computeCorpus(engine, { jobs, filter, sets }) {
    const files = readdirSync(CORPUS, { recursive: true })
        .filter((file) => /\.(stp|step)$/i.test(file) && filter.test(file))
        .sort()
    const queue = files.flatMap((file) => sets.map((set) => ({ file, set })))
    const entries = {}
    await Promise.all(
        Array.from({ length: jobs }, async () => {
            let child = null
            while (queue.length > 0) {
                if (child === null) {
                    child = fork(fileURLToPath(import.meta.url), ['child', engine], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
                    await nextMessage(child)
                }
                const job = queue.shift()
                // Other workers can empty the queue while a replacement child starts.
                if (job === undefined) {
                    break
                }
                const entry = await runJob(child, job)
                entries[`${job.file}|${job.set}`] = entry
                // A WASM instance is unusable after an exception, and a busy or dead child cannot answer again.
                if (FAILURES.has(entry.hash)) {
                    child.kill('SIGKILL')
                    child = null
                }
            }
            child?.kill()
        })
    )
    return entries
}

/**
 * Formats a comparison of two src trees with WASM.
 * @param {Record<string, CorpusEntry>} wasm Entries of the WASM build.
 * @param {Record<string, CorpusEntry>} reference Entries of the reference tree.
 * @param {Record<string, CorpusEntry>} candidate Entries of the candidate tree.
 * @param {boolean} list Whether to list changed entries that equal WASM in neither tree.
 * @returns {string} Report text.
 */
export function formatCorpusReport(wasm, reference, candidate, list) {
    const result = compareCorpora(wasm, reference, candidate)
    /**
     * Describes one changed entry.
     * @param {string} key File and parameter set.
     * @returns {string} Line with the counts of all three results.
     */
    const line = (key) =>
        `  ${key}  wasm ${describeEntry(wasm[key])} | reference ${describeEntry(reference[key])} | candidate ${describeEntry(candidate[key])}`
    const lines = [
        `entries ${result.entries}, comparable with WASM ${result.comparable}`,
        `exact: reference ${result.referenceExact}, candidate ${result.candidateExact}`,
        `gained ${result.gained.length}, lost ${result.lost.length}, changed but inexact ${result.changed.length}, much slower ${result.slower.length}`,
        ...(result.lost.length > 0 ? ['lost:', ...result.lost.map(line)] : []),
        ...(result.slower.length > 0 ? ['much slower:', ...result.slower.map((key) => `${line(key)} ${candidate[key].ms} ms`)] : []),
        ...(list && result.changed.length > 0 ? ['changed but inexact:', ...result.changed.map(line)] : [])
    ]
    return lines.join('\n')
}

/**
 * Runs the command line.
 * @param {string[]} args Arguments without the Node binary and the script path.
 * @returns {Promise<void>} Resolves after the command has printed its result.
 * @throws {Error} If the command is unknown or `compute` lacks an output file.
 */
async function main(args) {
    /**
     * Reads the value that follows an option.
     * @param {string} name Option name including dashes.
     * @param {string} fallback Value when the option is absent.
     * @returns {string} Option value.
     */
    const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
    const [command, ...rest] = args
    if (command === 'child') {
        await runChild(rest[0])
    } else if (command === 'compute') {
        const out = option('--out', '')
        if (!out) {
            throw new Error('compute needs --out <result.json>')
        }
        const engine = rest[0] === 'wasm' ? 'wasm' : path.resolve(rest[0])
        const options = {
            jobs: Math.max(1, Number(option('--jobs', '4')) || 1),
            filter: new RegExp(option('--filter', '.')),
            sets: option('--sets', Object.keys(DIGEST_PARAMETER_SETS).join(',')).split(',')
        }
        const entries = await computeCorpus(engine, options)
        writeFileSync(out, JSON.stringify(entries))
        const values = Object.values(entries)
        const failures = [...FAILURES].map((name) => `${name} ${values.filter((entry) => entry.hash === name).length}`)
        console.log(`${values.length} entries, ${failures.join(', ')}`)
    } else if (command === 'report' || command === 'files') {
        const files = rest.filter((arg) => !arg.startsWith('--'))
        const [wasm, reference, candidate] = files.map((file) => JSON.parse(readFileSync(file, 'utf8')))
        if (command === 'report') {
            console.log(formatCorpusReport(wasm, reference, candidate ?? reference, args.includes('--list')))
        } else {
            const inexact = Object.keys(reference).filter((key) => isComparable(wasm[key]) && !isExact(wasm[key], reference[key]))
            for (const key of inexact) {
                const counts = `wasm ${describeEntry(wasm[key])} | src ${describeEntry(reference[key])}`
                console.log(`${key}  ${counts} ${reference[key].ms ?? ''} ms`)
            }
        }
    } else {
        throw new Error('Use compute, report or files; see the header of this file.')
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main(process.argv.slice(2))
}
