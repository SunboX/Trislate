import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE
let referencePromise

/** Compares the range helper with the actual compiled surface parameter subdivision on one reference support. */
async function compareReferenceRange(input) {
    referencePromise ??= require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const reference = await referencePromise
    assert.equal(typeof reference.TraceDefaultRangeSplitterRange, 'function')
    const expected = reference.TraceDefaultRangeSplitterRange(input)
    assert.equal(expected.success, true, JSON.stringify(input))
    const surface = {
        type: 'bspline_surface',
        uDomain: expected.domainU,
        vDomain: expected.domainV,
        uPeriodic: expected.periodicU,
        vPeriodic: expected.periodicV,
        uClosed: expected.closedU,
        vClosed: expected.closedV
    }
    const boundary = [
        { uv: [input.rangeU[0], input.rangeV[0]] },
        { uv: [input.rangeU[1], input.rangeV[1]] }
    ]
    assert.deepEqual(BsplineRangeScale.resolveSurfaceRange(surface, boundary.map((sample) => sample.uv), 0), expected.rangeU, JSON.stringify(input))
    assert.deepEqual(BsplineRangeScale.resolveSurfaceRange(surface, boundary.map((sample) => sample.uv), 1), expected.rangeV, JSON.stringify(input))
    return expected
}

test('periodic classifier ranges preserve reference seam limits and adjacent doubles', async () => {
    const period = Math.PI * 2
    for (const rangeU of [
        [0, period],
        [0, period + Number.EPSILON * 4],
        [-Number.MIN_VALUE, period],
        [Number.EPSILON, period + 0.0001],
        [-0.3, period + 0.2],
        [0.2, period + 0.2],
        [period, period * 2 + 0.1]
    ]) {
        await compareReferenceRange({ periodic: true, rangeU, rangeV: [0.15, 0.85] })
    }
})

test('nonperiodic classifier ranges clip overlap and preserve disjoint intervals like reference', async () => {
    for (const rangeU of [[-0.2, 1.2], [-2, -1], [1.5, 2], [0, 1], [0.2, 0.8]]) {
        await compareReferenceRange({ periodic: false, rangeU, rangeV: [-0.1, 1.1] })
    }
})

test('geometrically closed nonperiodic supports use reference finite-domain clipping', async () => {
    const expected = await compareReferenceRange({ periodic: false, closed: true, rangeU: [-0.2, 1.2], rangeV: [-0.1, 1.1] })
    assert.equal(expected.closedU, true)
    assert.equal(expected.periodicU, false)
})

test('analytic extrusion classifier ranges use the reference strict period comparison', async () => {
    referencePromise ??= require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const reference = await referencePromise
    const period = Math.PI * 2
    for (const type of ['circle', 'ellipse']) {
        for (const rangeU of [[0, period + Number.EPSILON * 4], [-Number.EPSILON * 4, period], [0.2, period + 0.3]]) {
            const input = { periodic: true, support: `${type}_extrusion`, rangeU, rangeV: [0, 1] }
            const expected = reference.TraceDefaultRangeSplitterRange(input)
            assert.equal(expected.success, true)
            assert.equal(expected.periodicU, true)
            const surface = {
                type: 'linear_extrusion',
                basisCurve: { type, domain: expected.domainU },
                vDomain: expected.domainV
            }
            const boundaryUvs = [[rangeU[0], 0], [rangeU[1], 1]]
            assert.deepEqual(BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 0), expected.rangeU, JSON.stringify(input))
        }
    }
})

test('sampling a closed nonperiodic B-spline preserves the extrapolated seam position', async () => {
    referencePromise ??= require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const reference = await referencePromise
    const surface = {
        type: 'bspline_surface',
        sourceKind: 'direct',
        uDegree: 3,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [4, 4],
        vMultiplicities: [2, 2],
        uKnotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [[0, 0, 0], [0, 0, 1]],
            [[1, 0, 0], [1, 0, 1]],
            [[0, 1, 0], [0, 1, 1]],
            [[0, 0, 0], [0, 0, 1]]
        ],
        weights: null,
        uClosed: true,
        vClosed: false,
        uPeriodic: false,
        vPeriodic: false
    }
    for (const rangeU of [[0, 1], [-Number.EPSILON, 1], [0, 1 + Number.EPSILON]]) {
        const samples = []
        const sampleUvs = []
        const step = 0.05 * (rangeU[1] - rangeU[0])
        for (let index = 1, currentU = rangeU[0] + step; index <= 20; index += 1, currentU += step) {
            sampleUvs.push([currentU, 0], [currentU, 0.5], [currentU, 1])
        }
        const expected = reference.TraceDefaultRangeSplitterRange({
            periodic: false,
            closed: true,
            rangeU: [0, 1],
            rangeV: [0, 1],
            sampleUvs
        })
        assert.equal(expected.success, true)
        assert.equal(expected.closedU, true)
        assert.equal(expected.periodicU, false)
        BsplineRangeScale.computeSurfaceAxisLength(surface, rangeU, [0, 1], 0, { debugSegments: samples })
        assert.deepEqual(samples.map((sample) => sample.end), expected.points, JSON.stringify(rangeU))
    }
})
