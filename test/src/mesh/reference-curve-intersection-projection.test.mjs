import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { createPlanarCurveExtremaFunction } from '../../../src/brep/planar/geometry/curve-extrema-function.mjs'
import { projectPlanarCurveParameter } from '../../../src/brep/intersections/curve-intersection-projection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_DIAGNOSTIC_MODULE)
const referenceReady = referenceFactory({ print: () => {}, printErr: () => {} })

/**
 * Creates matching reference and JavaScript adaptors from one code-owned control polygon.
 *
 * @param {number[][]} poles Synthetic 2D control points.
 * @param {number} degree Spline degree.
 * @param {number[]} [knots=[0,1]] Unique knots.
 * @param {number[]} [multiplicities] Knot multiplicities.
 * @param {number[]|null} [weights=null] Optional rational weights.
 * @returns {{reference: object, source: object}} Equivalent curve descriptors.
 */
function createCurve(poles, degree, knots = [0, 1], multiplicities = [degree + 1, degree + 1], weights = null) {
    const descriptor = {
        type: 'bspline_curve',
        degree,
        controlPoints: poles.map((point) => [...point, 0]),
        knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot)),
        domain: [knots[0], knots[knots.length - 1]],
        weights
    }
    return {
        reference: { degree, controlPoints: poles, knots, multiplicities, domain: descriptor.domain, weights },
        source: {
            ...descriptor,
            value: (parameter) => BsplineCurve.evaluatePoint(descriptor, parameter).slice(0, 2),
            derivatives: (parameter) => {
                const derivatives = BsplineCurve.evaluateDerivatives(descriptor, parameter, 2)
                const [point, d1, d2, d3] = Array.from({ length: 4 }, (_, order) => (derivatives[order] ?? [0, 0]).slice(0, 2))
                return { point, d1, d2, d3 }
            }
        }
    }
}

test('local curve projection follows the reference scalar root and singular-tangent branches', async () => {
    const reference = await referenceReady
    const cases = [
        {
            curve: createCurve([[-1, 0], [-1, 2], [2, 2], [0, 1], [3, -3]], 2, [0, 0.5, 1], [3, 2, 3]),
            point: [-1.0654722098261118, -0.1857889173552394],
            lower: 0.1,
            upper: 0.9
        },
        {
            curve: createCurve([[-3, -1], [-3, -3], [4, 0], [1, 2], [-1, 0]], 2, [0, 0.5, 1], [3, 2, 3]),
            point: [-0.9969789665192366, 0.5300264591351151],
            lower: 0.9,
            upper: 0.1
        },
        {
            curve: createCurve([[2, 2], [3, -2], [0, 2], [2, 1], [-1, -3]], 2, [0, 0.5, 1], [3, 2, 3]),
            point: [-0.49918525107204914, -1.3857688112184405],
            lower: 0.1,
            upper: 0.9
        },
        { curve: createCurve([[0, 0], [1, 0]], 1), point: [0.7, 0.2], lower: 0.4, upper: 0.6 },
        { curve: createCurve([[0, 0], [0, 0], [0, 0], [1, 0]], 3), point: [1e-9, 0.1], lower: 0, upper: 1 },
        { curve: createCurve([[0, 0], [0, 0], [1, 1], [2, 0]], 3), point: [1e-7, -0.2], lower: 0, upper: 0.15 },
        { curve: createCurve([[2, -3], [2, -3], [2, -3]], 2), point: [1, 0], lower: 0.25, upper: 0.75 },
        { curve: createCurve([[0, 0], [1, 0], [1, 2]], 1, [0, 0.5, 1], [2, 1, 2]), point: [1.3, -0.4], lower: 0, upper: 1 },
        {
            curve: createCurve([[-2, 1], [-1, -1], [0, 1], [1, -1], [2, 1]], 2, [0, 0.5, 1], [3, 2, 3]),
            point: [0, 0.2],
            lower: 0.15,
            upper: 0.9
        },
        { curve: createCurve([[-1, 1], [0, -1], [0, 1], [1, 1]], 3), point: [0, 0], lower: 0.9, upper: 0.15 },
        {
            curve: createCurve([[-1, 1], [0, -1], [0, 1], [1, 1]], 3, [0, 1], [4, 4], [1, 0.75, 1.25, 1]),
            point: [0.15, 0.1],
            lower: 0.1,
            upper: 0.9
        }
    ]
    cases.push({
        curve: createCurve([[-3, -4], [-3, -4], [-1, 0]], 1, [-2, 0.5, 3], [2, 1, 2],
            [0.8433584419079125, 0.48265271373093127, 0.7804589240811766]),
        point: [-1.2745156679302454, 1.752110299654305],
        lower: 2.9,
        upper: -2.1
    })
    for (const [index, sample] of cases.entries()) {
        const expected = reference.TracePlanarCurveProjection({ ...sample, curve: sample.curve.reference })
        assert.equal(expected.success, true, `reference projection ${index}`)
        const actual = projectPlanarCurveParameter(sample.curve.source, sample.point, sample.lower, sample.upper)
        assert.equal(actual, expected.parameter, `projection ${index}, locator seed ${expected.seed}`)
    }
})


test('local third derivatives and rational endpoint values match reference curve evaluation', async () => {
    const reference = await referenceReady
    const curves = [
        createCurve([[0, 0], [0, 0], [0, 0], [1, 0]], 3),
        createCurve([[1.25, -0.2], [2.1, 0.7]], 1, [0, 1], [2, 2], [0.7, 1.3]),
        createCurve([[-1, 1], [0, -1], [0, 1], [1, 1]], 3, [0, 1], [4, 4], [1, 0.75, 1.25, 1]),
        createCurve([[-3, -4], [-3, -4], [-1, 0]], 1, [-2, 0.5, 3], [2, 1, 2],
            [0.8433584419079125, 0.48265271373093127, 0.7804589240811766])
    ]
    for (const curve of curves) {
        const [lower, upper] = curve.source.domain
        const sampleParameters = [lower, lower + 0.137 * (upper - lower), lower + 0.44 * (upper - lower), upper]
        const expected = reference.TracePlanarCurveProjection({
            curve: curve.reference, point: [0.13, -0.2], lower, upper, sampleParameters
        })
        assert.equal(expected.success, true)
        for (const sample of expected.evaluations) {
            const local = BsplineCurve.evaluateLocalDerivatives(curve.source, sample.parameter, 3)
            assert.deepEqual(local[3].slice(0, 2), sample.d3, `DN3 at ${sample.parameter}`)
            // At an endpoint, reference evaluates nonuniform homogeneous poles before division.
            // Returning the exact Cartesian pole changes locator ties on constant rational spans.
            assert.deepEqual(curve.source.value(sample.parameter), sample.d0Point, `point evaluation at ${sample.parameter}`)
            const extrema = createPlanarCurveExtremaFunction(curve.source, [0.13, -0.2])
            const value = extrema.value(sample.parameter)
            assert.equal(value, sample.valueSucceeded ? sample.value : null, `F at ${sample.parameter}`)
            const values = extrema.values(sample.parameter)
            assert.deepEqual(values, sample.valuesSucceeded
                ? { value: sample.valuesValue, derivative: sample.derivative } : null, `F/DF at ${sample.parameter}`)
        }
    }
})


test('local projection matches the reference branch across generated polynomial and rational spans', async () => {
    const reference = await referenceReady
    let state = 17
    /** Produces reproducible, code-owned curve and target coordinates. */
    function random() {
        state = (Math.imul(state, 1664525) + 1013904223) | 0
        return (state >>> 0) / 4294967296
    }
    for (let kind = 0; kind < 5; kind += 1) {
        for (let index = 0; index < 500; index += 1) {
            const degree = kind % 3 + 1
            const count = 2 * degree + 1
            const poles = Array.from({ length: count }, () => [Math.round(random() * 8 - 4), Math.round(random() * 8 - 4)])
            const weights = kind >= 3 ? Array.from({ length: count }, () => 0.3 + random() * 2) : null
            const curve = createCurve(poles, degree, [-2, 0.5, 3], [degree + 1, degree, degree + 1], weights)
            const point = [random() * 4 - 2, random() * 4 - 2]
            const lower = index % 2 ? 2.9 : -2.1
            const upper = index % 2 ? -2.1 : 2.9
            const expected = reference.TracePlanarCurveProjection({ curve: curve.reference, point, lower, upper })
            assert.equal(expected.success, true)
            const actual = projectPlanarCurveParameter(curve.source, point, lower, upper)
            assert.equal(actual, expected.parameter, `curve family ${kind}, sample ${index}, locator ${expected.seed}`)
        }
    }
})
