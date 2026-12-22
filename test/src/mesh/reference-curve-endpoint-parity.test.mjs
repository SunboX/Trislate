import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Compares all reference curve analysis projection outputs, including signed zero. */
function assertProjection(reference, curve, knots, multiplicities, point, scale = 1) {
    const workingCurve = { ...curve, controlPoints: curve.controlPoints.map((pole) => pole.map((value) => value * scale)) }
    const workingPoint = point.map((value) => value * scale)
    const expected = reference.TraceBSplineCurveProjection({
        curve: { ...workingCurve, knots, multiplicities },
        point: workingPoint,
        precision: 1e-3
    })
    const actual = StepEdgeParameters.projectGeometricBsplineCurve(curve, point, { lengthUnitScale: scale, modelPrecision: 1e-3 / scale })
    assert.equal(expected.success, true)
    assert.ok(actual)
    assert.equal(actual.parameter, expected.parameter)
    assert.deepEqual(actual.point, expected.projectedPoint)
    assert.equal(actual.distance, expected.distance)
}

test('bounded rational and polynomial curves project endpoints to the same positions as direct evaluation', async () => {
    const reference = await referencePromise
    let seed = 5191
    /** Supplies deterministic, code-owned synthetic geometry. */
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000)
    for (const unclamped of [false, true]) {
        for (let iteration = 0; iteration < 80; iteration += 1) {
            const degree = 1 + Math.floor(random() * 5)
            const count = degree + 1 + Math.floor(random() * 6)
            const middle = Array.from({ length: count - degree - 1 }, random).sort((left, right) => left - right)
            const knots = unclamped ? Array.from({ length: count + degree + 1 }, (_, index) => index * 0.2) : [0, ...middle, 1]
            const multiplicities = unclamped ? knots.map(() => 1) : [degree + 1, ...middle.map(() => 1), degree + 1]
            const knotVector = unclamped ? knots : [...Array(degree + 1).fill(0), ...middle, ...Array(degree + 1).fill(1)]
            const curve = {
                type: 'bspline_curve',
                degree,
                knotVector,
                domain: [knotVector[degree], knotVector[knotVector.length - degree - 1]],
                controlPoints: Array.from({ length: count }, () => Array.from({ length: 3 }, () => random() * 10 - 5)),
                weights: iteration % 2 ? Array.from({ length: count }, () => 0.2 + random() * 2) : null
            }
            for (const parameter of curve.domain) {
                const point = BsplineCurve.evaluateAdaptorPoint(curve, parameter)
                assertProjection(reference, curve, knots, multiplicities, point)
            }
        }
    }
})

test('near-closed curves use the reference computational precision and parameter extension', async () => {
    const reference = await referencePromise
    for (const scale of [1, 1 / 25.4, 7]) {
        for (const weights of [null, [1, 0.8, 1.2, 0.9]]) {
            for (const gap of [0, 1e-8, 1.49e-8, 1.5e-8, 2e-8, 5e-8, 1e-7, 2e-7]) {
                const curve = {
                    type: 'bspline_curve',
                    degree: 3,
                    domain: [0, 1],
                    knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
                    controlPoints: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [gap / scale, 0, 0]],
                    weights
                }
                const working = { ...curve, controlPoints: curve.controlPoints.map((pole) => pole.map((value) => value * scale)) }
                for (const parameter of [-0.00003, -0.00012, 1.00003]) {
                    const point = BsplineCurve.evaluateParametricPosition(working, parameter, { clampParameter: false })
                        .map((value) => value / scale)
                    assertProjection(reference, curve, [0, 1], [4, 4], point, scale)
                }
            }
        }
    }
})

test('closure is determined from the natural curve when projection uses a trimmed domain', async () => {
    const reference = await referencePromise
    for (const gap of [0, 1e-8, 1.5e-8, 1e-7]) {
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            domain: [0.2, 0.8],
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [gap, 0, 0]],
            weights: null
        }
        for (const parameter of [0.1999, 0.8001]) {
            const point = BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
            assertProjection(reference, curve, [0, 1], [4, 4], point)
        }
    }
})


test('periodic B-spline endpoint and seam projections retain reference closure', async () => {
    const reference = await referencePromise
    let seed = 9313
    /** Generates deterministic poles and positive rational weights. */
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000)
    for (let iteration = 0; iteration < 30; iteration += 1) {
        const degree = 2 + (iteration % 3)
        const count = degree + 3
        const knots = Array.from({ length: count + 1 }, (_, index) => index)
        const multiplicities = knots.map(() => 1)
        const curve = {
            type: 'bspline_curve',
            degree,
            periodic: true,
            parameterPeriodic: true,
            domain: [0, count],
            periodicDomain: [0, count],
            knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree),
            controlPoints: Array.from({ length: count }, () => Array.from({ length: 3 }, () => random() * 10 - 5)),
            weights: iteration % 2 ? Array.from({ length: count }, () => 0.3 + random() * 2) : null
        }
        for (const parameter of [0, count, 0.00001, count - 0.00001]) {
            assertProjection(reference, curve, knots, multiplicities, BsplineCurve.evaluateParametricPosition(curve, parameter))
        }
    }
})
