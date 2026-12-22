import assert from 'node:assert/strict'
import test from 'node:test'
import { compareCorpora, formatCorpusReport, summarizeMeshes } from '../../../tools/perf/reference-corpus.mjs'

/**
 * Builds an import result with one triangle.
 * @param {number} x First coordinate of the first vertex.
 * @returns {{meshes: object[]}} Result shaped like the public importer result.
 */
function triangleResult(x) {
    return {
        meshes: [
            {
                attributes: { position: { array: [x, 0, 0, 1, 0, 0, 0, 1, 0] }, normal: { array: [0, 0, 1, 0, 0, 1, 0, 0, 1] } },
                index: { array: [0, 1, 2] }
            }
        ]
    }
}

test('mesh summaries ignore the sign of zero and notice the last bit of a coordinate', () => {
    const summary = summarizeMeshes(triangleResult(0))

    assert.equal(summary.counts, '3/1')
    assert.equal(summary.triangles, 1)
    assert.equal(summarizeMeshes(triangleResult(-0)).hash, summary.hash)
    assert.notEqual(summarizeMeshes(triangleResult(Number.MIN_VALUE)).hash, summary.hash)
    assert.equal(summarizeMeshes({ success: false }).counts, '')
})

test('corpus comparison separates gained, lost and still inexact entries', () => {
    const wasm = { a: { hash: '1' }, b: { hash: '2' }, c: { hash: '3' }, d: { hash: 'THROW' } }
    const reference = { a: { hash: '1', ms: 5 }, b: { hash: 'x', ms: 5 }, c: { hash: 'y', ms: 5 }, d: { hash: 'z', ms: 5 } }
    const candidate = { a: { hash: 'TIMEOUT' }, b: { hash: '2', ms: 4000 }, c: { hash: 'w', ms: 5 }, d: { hash: 'z', ms: 5 } }
    const result = compareCorpora(wasm, reference, candidate)

    assert.deepEqual([result.entries, result.comparable, result.referenceExact, result.candidateExact], [4, 3, 1, 1])
    assert.deepEqual([result.gained, result.lost, result.changed, result.slower], [['b'], ['a'], ['c'], ['b']])
    assert.match(formatCorpusReport(wasm, reference, candidate, true), /gained 1, lost 1, changed but inexact 1, much slower 1/)
})
