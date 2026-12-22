import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineProjectionResolution } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { isBsplineSurfaceC0 } from '../../../src/brep/surfaces/bspline/domain/surface-continuity.mjs'
import {
    checkProjectedEndpointLine,
    checkProjectedEndpointLineSamples
} from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/line-check.mjs'

/** Restores signed zeros captured from compiled reference differential operations. */
function restoreReferenceNumber(key, value) {
    return value === '__negative_zero__' ? -0 : value
}

const reference = JSON.parse(
    readFileSync(new URL('../helpers/reference-bspline-line-fit-samples.json', import.meta.url), 'utf8'),
    restoreReferenceNumber
)

test('reference scalar spacing and global surface rationality retain finite-limit behavior', () => {
    for (const sample of reference.epsilon) assert.ok(Object.is(BsplineKnotInsertion.knotComparisonEpsilon(sample.argument), sample.epsilon))
    for (const { weights, expected } of reference.rationality) {
        const surface = { weights: structuredClone(weights) }
        assert.deepEqual([BsplineProjectionResolution.isSurfaceAxisRational(surface, 0), BsplineProjectionResolution.isSurfaceAxisRational(surface, 1)], expected)
    }
    const weights = [
        [1, 1],
        [1, 1]
    ]
    const surface = { weights }
    assert.equal(BsplineProjectionResolution.isSurfaceAxisRational(surface, 0), false)
    weights[1][1] = 1 + Number.EPSILON * 2
    assert.equal(BsplineProjectionResolution.isSurfaceAxisRational(surface, 0), true)
    assert.equal(BsplineProjectionResolution.isSurfaceAxisRational(surface, 1), true)
})

test('B-spline continuity retains reference periodic-seam and unclamped natural-boundary rules', () => {
    for (const { surface, referenceC1 } of reference.surfaces) {
        assert.equal(isBsplineSurfaceC0(surface), !referenceC1[0] || !referenceC1[1])
    }
})

test('direct B-spline points and compact first derivatives preserve values, tiny weights and output ownership', () => {
    for (const { surface, referenceRational, states } of reference.surfaces) {
        // B-spline surface evaluation receives the constructor's rationality flags. A retained STEP
        // weight array is ignored when both reference flags are false.
        const input = referenceRational.some(Boolean) ? surface : { ...surface, weights: null }
        const snapshot = structuredClone(input)
        for (const expected of states) {
            const point = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, expected.uv, { clampUv: false, derivativeOrder: 0 })
            assert.deepEqual(point.point, expected.d0Point)
            if (!expected.d1Available) continue
            const actual = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, expected.uv, { clampUv: false, derivativeOrder: 1 })
            assert.deepEqual(actual.point, expected.point)
            assert.deepEqual(actual.tangentU, expected.firstU)
            assert.deepEqual(actual.tangentV, expected.firstV)
            for (const field of ['secondU', 'crossDerivative', 'secondV']) assert.deepEqual(actual[field], [0, 0, 0])
            actual.point.fill(999)
            actual.tangentU.fill(999)
            actual.secondU.fill(999)
            assert.deepEqual(actual.crossDerivative, [0, 0, 0])
            assert.deepEqual(actual.secondV, [0, 0, 0])
            const fresh = CachedSurfaceEvaluation.evaluateLocalDerivativeState(input, expected.uv, { clampUv: false, derivativeOrder: 1 })
            assert.deepEqual(fresh.point, expected.point)
            assert.deepEqual(fresh.tangentU, expected.firstU)
            assert.deepEqual(input, snapshot)
        }
    }
})

test('B-spline endpoint chords retain compiled reference decisions and visited diagnostics in working units', () => {
    for (const entry of reference.lines) {
        const surface = reference.surfaces[entry.surface].surface
        const snapshot = structuredClone(surface)
        const samples = entry.parameters.map((parameter, index) => {
            const working = entry.pointsWorking[index]
            const point = working.map((value) => value / entry.scale)
            return { parameter, point: WorkingPoint.retain(point, working, entry.scale) }
        })
        assert.deepEqual(
            checkProjectedEndpointLineSamples(surface, entry.firstUv, entry.lastUv, samples, {
                lengthUnitScale: entry.scale,
                modelPrecision: entry.precision
            }),
            entry.expected
        )
        assert.deepEqual(surface, snapshot)
    }
})

test('B-spline pole transfer reads each required option once and leaves unrelated hooks untouched', () => {
    const surface = reference.surfaces[0].surface
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        knotVector: [0, 0, 1, 1],
        domain: [-0, 1],
        controlPoints: [surface.controlPoints[0][0], surface.controlPoints[1][0]]
    }
    for (const lengthUnitScale of [1, 0.001, 25.4]) {
        const reads = { scale: 0, precision: 0 }
        const settings = {
            /** Counts required length-unit reads. */
            get lengthUnitScale() {
                reads.scale++
                return lengthUnitScale
            },
            /** Counts required projection-precision reads. */
            get modelPrecision() {
                reads.precision++
                return 1e-7
            }
        }
        Object.defineProperty(settings, Symbol('unused'), {
            enumerable: true,
            /** Rejects copying options unused by the reference chord predicate. */
            get() {
                throw new Error('Unused option was copied')
            }
        })
        const actual = checkProjectedEndpointLine(curve, surface, [-0, -0], [1, -0], -0, 1, settings)
        assert.equal(actual.accepted, true)
        assert.deepEqual(reads, { scale: 1, precision: 1 })
    }
})
