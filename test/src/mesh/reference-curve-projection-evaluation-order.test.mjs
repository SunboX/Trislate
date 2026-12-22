import { AdaptorCurveProjection } from '../../../src/brep/curves/adaptor-curve-projection.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Creates a ruled support and the B-spline curve forming its first U isocurve. */
function createCurveAndSupport(degree, weighted, zeroStartTangent, trimmed) {
    const knots = [-0.5, -0.19, 0.43, 1.25]
    const multiplicities = [degree + 1, 1, degree, degree + 1]
    const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => [
        index * 0.37 + Math.cos(index * 0.628) * 0.09,
        Math.sin(index * 0.61) * 1.34,
        index * 0.13
    ])
    controlPoints[0][2] = -0
    if (zeroStartTangent) controlPoints[1] = controlPoints[0].slice()
    const weights = weighted ? controlPoints.map((_, index) => 1 + index * 0.113) : undefined
    const domain = trimmed ? [-0.22, 0.87] : [knots[0], knots.at(-1)]
    const curve = { type: 'bspline_curve', degree, knots, multiplicities, knotVector, controlPoints, domain, weights }
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: degree,
        uDomain: [0, 1],
        vDomain: domain,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: knotVector,
        controlPoints: [controlPoints, controlPoints.map(([x, y, z]) => [x, y + 0.27, z - 0.61])],
        weights: weighted ? [weights, weights] : undefined
    }
    return { curve, surface }
}

/** Returns the preceding binary64 value for a positive finite test knot. */
function previousPositive(value) {
    const bits = new DataView(new ArrayBuffer(8))
    bits.setFloat64(0, value)
    bits.setBigUint64(0, bits.getBigUint64(0) - 1n)
    return bits.getFloat64(0)
}

test('the reference segment scan publishes a residual for its retained distance sample', async () => {
    const reference = await referencePromise
    const curve = { degree: 1, knots: [0, 1], multiplicities: [2, 2], controlPoints: [[0, 0, 0], [1, 0, 0]], domain: [0, 1] }
    const point = [0.8, 0, 0]
    const expected = reference.TraceBSplineCurveProjection({ curve, point, precision: 1e-7 })
    const samples = []
    const residualSamples = []
    const actual = AdaptorCurveProjection.refineGeometricProjection(point, null, curve.domain, 1e-7, {
        /** Samples the linear B-spline with the reference point evaluation arithmetic. */
        point(parameter) {
            samples.push(parameter)
            return [parameter, 0, 0]
        },
        /** Records the first derivative request for the retained point sample. */
        sampleResidual(parameter) {
            residualSamples.push({ parameter, pointReads: samples.length })
            return parameter - point[0]
        },
        /** The reference 25-segment lattice contains the target. */
        locate() {
            assert.fail('the exact retained sample already meets the requested precision')
        }
    })
    assert.equal(expected.success, true)
    assert.deepEqual(samples, Array.from({ length: 26 }, (_, index) => 0.04 * index))
    assert.deepEqual(residualSamples, [{ parameter: expected.parameter, pointReads: 26 }])
    assert.equal(actual.parameter, expected.parameter)
    assert.deepEqual(actual.point, expected.projectedPoint)
    assert.equal(Math.sqrt(actual.distance), expected.distance)
    assert.equal(actual.residual, 0)
})

test('the extrema lattice preserves curve positions and derivatives across repeated knots and trims', async () => {
    const reference = await referencePromise
    const precision = 2.7e-5
    for (const degree of [2, 3, 6]) {
        for (const weighted of [false, true]) {
            for (const zeroStartTangent of [false, true]) {
                for (const trimmed of [false, true]) {
                    const { curve, surface } = createCurveAndSupport(degree, weighted, zeroStartTangent, trimmed)
                    const [first, last] = curve.domain
                    const parameters = [first, -0.19, -0.19 + Number.EPSILON, previousPositive(0.43), 0.43, 0.43 + Number.EPSILON, 0.696, last]
                    const probes = reference.TraceBSplineCurveProjection({ curve, point: curve.controlPoints[2], precision, parameters })
                    assert.equal(probes.success, true)
                    const options = { clampParameter: false, adaptorBounds: probes.extendedBounds, adaptorCache: { span: null } }
                    for (const [index, probe] of probes.evaluations.entries()) {
                        const label = JSON.stringify({ degree, weighted, zeroStartTangent, trimmed, parameter: probe.parameter })
                        // The reference probes the second derivative before the first and retains the same span at the next knot.
                        const second = BsplineCurve.evaluateDerivatives(curve, probe.parameter, 2, options)
                        const firstDerivative = BsplineCurve.evaluateDerivatives(curve, probe.parameter, 1, options)
                        assert.deepEqual(second, [probe.adaptorPoint, probe.adaptorD1, probe.adaptorD2], label)
                        assert.deepEqual(firstDerivative, [probe.adaptorD1Point, probe.adaptorD1Only], label)
                        const point = probe.d0Point.slice()
                        if (index % 2) point[1] += index % 3 === 0 ? 0.7 : 2.2e-6
                        const expected = reference.TraceBSplineCurveProjection({ curve, point, precision })
                        const actual = BsplineIsoProjection.projectPointToIsoLine(surface, point, 0, 0, { precision })
                        assert.equal(expected.success, true)
                        assert.deepEqual(actual.uv, [0, expected.parameter], label)
                        assert.equal(Math.sqrt(actual.distance), expected.distance, label)
                    }
                }
            }
        }
    }
})
