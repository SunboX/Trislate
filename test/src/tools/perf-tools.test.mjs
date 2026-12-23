import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareDigests, DIGEST_PARAMETER_SETS, digestResult, listDigestJobs } from '../../../tools/perf/parity-digest.mjs'
import { CpuProfileView } from '../../../tools/perf/cpuprofile.mjs'
import { attributeHeapProfile } from '../../../tools/perf/node-alloc.mjs'
import { median } from '../../../tools/perf/node-pair.mjs'
import { HEADLESS_PAGES, isPageFinished } from '../../../tools/browser-bench/headless.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Builds a synthetic CPU profile frame.
 * @param {string} functionName Function name.
 * @param {string} [url=''] Script URL; empty for builtins and VM states.
 * @returns {{functionName: string, url: string, lineNumber: number, columnNumber: number, scriptId: string}} Call frame.
 */
function frame(functionName, url = '') {
    return { functionName, url, lineNumber: 0, columnNumber: 0, scriptId: '1' }
}

test('parity digests distinguish negative zero and every stored number', () => {
    assert.equal(digestResult({ a: [1, 2] }), digestResult({ a: [1, 2] }))
    assert.notEqual(digestResult({ a: 0 }), digestResult({ a: -0 }))
    assert.notEqual(digestResult({ a: 0.1 + 0.2 }), digestResult({ a: 0.3 }))
    assert.notEqual(digestResult({ a: 1, b: 2 }), digestResult({ b: 2, a: 1 }))
    assert.match(digestResult(null), /^[0-9a-f]{64}$/)
})

test('parity digest comparison reports differing and missing entries', () => {
    const reference = { 'a|null': { digest: 'x' }, 'b|null': { digest: 'y' }, 'c|null': { digest: 'z' } }
    const candidate = { 'a|null': { digest: 'x', ms: 3 }, 'b|null': { digest: 'q' }, 'd|null': { digest: 'w' } }
    assert.deepEqual(compareDigests(reference, candidate), { compared: 2, differing: ['b|null'], missing: ['c|null'] })
})

test('the stored reference digests cover every gallery STEP job', () => {
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'test/testfiles/models-manifest.json'), 'utf8'))
    const reference = JSON.parse(readFileSync(path.join(repoRoot, 'tools/perf/reference-digests.json'), 'utf8'))
    const jobs = listDigestJobs(manifest, {})
    const keys = jobs.map((job) => `${job.model}|${job.set}`)
    assert.equal(new Set(keys).size, keys.length)
    assert.deepEqual(keys.slice().sort(), Object.keys(reference).sort())
    for (const job of jobs) {
        // Manifest paths may point at nested fixture folders, but never outside the repository.
        assert.ok(job.file.startsWith(repoRoot + path.sep), job.file)
        assert.ok(statSync(job.file).isFile(), job.file)
        assert.ok(Object.hasOwn(DIGEST_PARAMETER_SETS, job.set))
    }
    for (const entry of Object.values(reference)) {
        assert.match(entry.digest, /^[0-9a-f]{64}$/)
    }
    const selected = listDigestJobs(manifest, { models: 'step-scenes/gear-array.step', sets: 'abs15' })
    assert.deepEqual(
        selected.map((job) => [job.model, job.set]),
        [['step-scenes/gear-array.step', 'abs15']]
    )
})

test('cpu profile views attribute self, inclusive and caller time without counting recursion twice', () => {
    const script = 'http://127.0.0.1:8091/build/browser-bench/x/src/mesh/b.mjs'
    const view = new CpuProfileView({
        nodes: [
            { id: 1, callFrame: frame('(root)'), children: [2, 6] },
            { id: 2, callFrame: frame('outer', script), children: [3] },
            { id: 3, callFrame: frame('inner', script), children: [4] },
            { id: 4, callFrame: frame('outer', script), children: [5] },
            { id: 5, callFrame: frame('slice'), children: [] },
            { id: 6, callFrame: frame('(idle)'), children: [] }
        ],
        samples: [5, 3, 6, 2],
        timeDeltas: [0, 1000, 2000, 4000, 8000],
        startTime: 0,
        endTime: 15000
    })
    const self = view.selfTimes(false)
    // Each sample owns the delta that follows it; the idle sample is excluded from busy time.
    assert.equal(self.total, 1 + 2 + 8)
    assert.deepEqual(Object.fromEntries(self.rows), { '[slice]': 1, inner: 2, outer: 8 })
    const inclusive = view.inclusiveTimes()
    assert.equal(inclusive.rows.get('outer mesh/b.mjs:1'), 11)
    assert.equal(inclusive.rows.get('inner mesh/b.mjs:1'), 3)
    const callers = view.callerTimes(new Set(['inner', 'slice']))
    assert.equal(callers.inside, 3)
    assert.deepEqual(Object.fromEntries(callers.rows), { 'outer mesh/b.mjs:1': 3 })
    assert.equal(CpuProfileView.label(frame('f', 'file:///repo/src/mesh/a.mjs')), 'f mesh/a.mjs:1')
    assert.equal(CpuProfileView.label(frame('(garbage collector)')), '[(garbage collector)]')
})

test('heap profile attribution charges self, builtin callers and inclusive stacks', () => {
    const tree = {
        callFrame: frame('(root)'),
        selfSize: 0,
        children: [
            {
                callFrame: frame('build', 'file:///repo/src/a.mjs'),
                selfSize: 100,
                children: [
                    { callFrame: frame('slice'), selfSize: 40, children: [] },
                    {
                        callFrame: frame('build', 'file:///repo/src/a.mjs'),
                        selfSize: 10,
                        children: []
                    }
                ]
            }
        ]
    }
    const self = new Map()
    assert.equal(attributeHeapProfile(tree, 'self', self), 150)
    assert.deepEqual(Object.fromEntries(self), { 'build a.mjs:1': 110, 'slice :1': 40 })
    const callers = new Map()
    attributeHeapProfile(tree, 'callers', callers)
    assert.equal(callers.get('slice <- build a.mjs:1'), 40)
    const inclusive = new Map()
    attributeHeapProfile(tree, 'inclusive', inclusive)
    assert.deepEqual(Object.fromEntries(inclusive), { 'build a.mjs:1': 150 })
})

test('paired timing medians and headless page completion follow the page contracts', () => {
    assert.equal(median([3, 1, 2]), 2)
    assert.equal(median([4, 1, 3, 2]), 2.5)
    assert.ok(Number.isNaN(median([])))
    assert.deepEqual(Object.keys(HEADLESS_PAGES).sort(), ['bench', 'cold', 'profile'])
    assert.equal(isPageFinished('bench', 'running round 2/5\nTOTAL'), false)
    assert.equal(isPageFinished('bench', 'model\ta\nTOTAL\t1'), true)
    assert.equal(isPageFinished('cold', 'DONE\nmodel\tengine\nTOTAL'), true)
    assert.equal(isPageFinished('profile', 'self ms\nprofiling'), false)
    assert.equal(isPageFinished('profile', 'self ms\n12 f'), true)
    assert.equal(isPageFinished('profile', 'ERROR boom'), true)
})
