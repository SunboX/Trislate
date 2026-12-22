import assert from 'node:assert/strict'
import test from 'node:test'

import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveSpanEntries } from '../../../src/brep/surfaces/bspline/curves/curve-span-entries.mjs'
import { writeCartesianCubic } from '../../../src/brep/surfaces/bspline/curves/cartesian-cubic.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../src/brep/surfaces/bspline/adaptors/extrusion-adaptor.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'

const UNCLAMPED = Object.freeze({ clampUv: false })

/**
 * Copies values into an array whose elements kind is holey, as an array filled after `new Array(n)` is.
 * @param {unknown[]} values Element values.
 * @returns {unknown[]} Holey copy with the same values.
 */
function holey(values) {
    const result = new Array(values.length)
    for (let index = 0; index < values.length; index += 1) {
        result[index] = values[index]
    }
    return result
}

/**
 * Builds a clamped curve with unequal spans and a repeated interior knot.
 * @param {number} degree Curve degree.
 * @param {boolean} rational Whether to attach non-uniform weights.
 * @param {number} dimension Pole coordinate count (2 for a pcurve).
 * @param {boolean} [holeyStorage=false] Whether poles and weights use holey arrays.
 * @returns {object} B-spline curve descriptor.
 */
function createCurve(degree, rational, dimension, holeyStorage = false) {
    const knotVector = [...new Array(degree + 1).fill(-0.4), 0.15, 0.15, 0.62, ...new Array(degree + 1).fill(1.9)]
    const count = knotVector.length - degree - 1
    const controlPoints = Array.from({ length: count }, (_, i) => {
        const pole = [0.7 * i - 0.3, Math.cos(i * 1.3), -0.4 * i * i + 0.1].slice(0, dimension)
        return holeyStorage ? holey(pole) : pole
    })
    const weights = rational ? Array.from({ length: count }, (_, i) => 0.6 + ((3 * i) % 4) * 0.21) : null
    return {
        type: 'bspline_curve',
        degree,
        periodic: false,
        knotVector,
        domain: [-0.4, 1.9],
        controlPoints: holeyStorage ? holey(controlPoints) : controlPoints,
        weights: holeyStorage && weights ? holey(weights) : weights
    }
}

/**
 * Lists curve parameters covering bounds, knots, interior and extrapolated values.
 * @returns {number[]} Parameters.
 */
function curveParameters() {
    return [-0.4, 1.9, 0.15, 0.62, -0.399, 0.1499999999, 0.4, 1.2, 1.8999, -0.45, 1.95, -0, 0]
}

/**
 * Serializes numbers with signed zeros and non-finite values kept distinct.
 * @param {unknown} value Array of numbers.
 * @returns {string} Exact text.
 */
function exact(value) {
    return JSON.stringify(Array.from(value), (key, item) =>
        typeof item === 'number' && (Object.is(item, -0) || !Number.isFinite(item)) ? String(Object.is(item, -0) ? '-0' : item) : item
    )
}

test('adaptor point writer equals the newly owned adaptor point on every path', () => {
    for (const degree of [1, 2, 3, 5]) {
        for (const rational of [false, true]) {
            for (const dimension of [2, 3]) {
                const curve = createCurve(degree, rational, dimension)
                for (const bounds of [null, [-0.2, 1.4], [-0.4, 1.9]]) {
                    for (const parameter of curveParameters()) {
                        const expected = BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds)
                        for (const out of [[0.5, 0.5, 0.5, 0.5], new Float64Array(4)]) {
                            const written = BsplineCurve.writeAdaptorPoint(curve, parameter, bounds, null, out, 1)
                            const point = written === out ? Array.from(out).slice(1, 4) : written
                            assert.equal(exact(point), exact(expected), `degree ${degree} rational ${rational} parameter ${parameter}`)
                            if (written === out) {
                                assert.equal(out[0], out instanceof Float64Array ? 0 : 0.5)
                            }
                        }
                    }
                }
            }
        }
    }
})

test('span point writer equals the newly owned span point bit for bit', () => {
    for (const degree of [1, 2, 3, 4]) {
        for (const rational of [false, true]) {
            const curve = createCurve(degree, rational, 3)
            const count = curve.controlPoints.length
            for (let span = degree; span < count; span += 1) {
                const entry = BsplineCurveSpanEntries.resolve(curve, span, degree, count)
                if (!entry) {
                    continue
                }
                for (const fraction of [-0.25, 0, 0.3, 0.5, 1, 1.4]) {
                    const parameter = entry.spanStart + fraction * entry.spanLength
                    const out = new Float64Array(5)
                    BsplineCurveSpanEntries.writePointAtParameter(entry, parameter, out, 2)
                    const array = [0.5, 0.5, 0.5]
                    BsplineCurveSpanEntries.writePointAtParameter(entry, parameter, array, 0)
                    const expected = BsplineCurveSpanEntries.evaluatePointAtParameter(entry, parameter)
                    assert.equal(exact(out.subarray(2)), exact(expected))
                    assert.equal(exact(array), exact(expected))
                }
            }
        }
    }
})

test('holey pole and weight storage evaluates exactly like packed storage', () => {
    for (const degree of [2, 3]) {
        for (const rational of [false, true]) {
            for (const dimension of [2, 3]) {
                const packed = createCurve(degree, rational, dimension)
                const sparseKind = createCurve(degree, rational, dimension, true)
                for (const parameter of curveParameters()) {
                    assert.equal(
                        exact(BsplineCurve.evaluateParametricPosition(sparseKind, parameter)),
                        exact(BsplineCurve.evaluateParametricPosition(packed, parameter))
                    )
                    assert.equal(
                        exact(BsplineCurve.evaluateAdaptorPoint(sparseKind, parameter, [-0.3, 1.8])),
                        exact(BsplineCurve.evaluateAdaptorPoint(packed, parameter, [-0.3, 1.8]))
                    )
                    const derivatives = BsplineCurve.evaluateDerivatives(sparseKind, parameter, 2, { clampParameter: false })
                    const expected = BsplineCurve.evaluateDerivatives(packed, parameter, 2, { clampParameter: false })
                    assert.equal(exact(derivatives.flat()), exact(expected.flat()))
                }
            }
        }
    }
})

test('packed cubic kernel reads holey, planar and nullish third coordinates like the nullish default', () => {
    const knots = [0, 0, 0, 0, 0.3, 0.3, 1.1, 2, 2, 2, 2]
    const base = Array.from({ length: 7 }, (_, i) => [i * 0.31 - 1, Math.sin(i), 0.25 * i * i - 0.5])
    const variants = [
        base,
        base.map((pole) => holey(pole)),
        base.map((pole, i) => (i % 2 ? [pole[0], pole[1]] : pole)),
        base.map((pole, i) => (i % 3 === 0 ? [pole[0], pole[1], null] : holey(pole))),
        base.map((pole, i) => (i % 3 === 1 ? holey([pole[0], pole[1], undefined]) : pole))
    ]
    const parameters = new Float64Array(2)
    const out = new Float64Array(4)
    const expected = new Float64Array(3)
    for (const poles of variants) {
        const reference = poles.map((pole) => [pole[0], pole[1], pole[2] ?? 0])
        for (let first = 0; first + 3 < poles.length; first += 1) {
            if (knots[first + 4] === knots[first + 3]) {
                continue
            }
            for (const fraction of [0, 0.37, 0.5, 1]) {
                const parameter = knots[first + 3] + fraction * (knots[first + 4] - knots[first + 3])
                parameters[1] = parameter
                writeCartesianCubic(poles, first, knots, parameters, 1, out, 1)
                writeCartesianCubic(reference, first, knots, parameters, 1, expected, 0)
                assert.equal(exact(out.subarray(1)), exact(expected))
            }
        }
    }
})

/**
 * Builds a biquadratic support with an interior knot in each direction.
 * @param {boolean} rational Whether to attach non-uniform, holey weight rows.
 * @returns {object} B-spline surface descriptor.
 */
function createSurface(rational) {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnotVector: [0, 0, 0, 0.4, 1, 1, 1],
        vKnotVector: [0, 0, 0, 0.55, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints: Array.from({ length: 4 }, (_, u) =>
            Array.from({ length: 4 }, (_, v) => holey([u * 0.33, v * 0.29, 0.05 * Math.cos(u + 2 * v)]))
        ),
        weights: rational
            ? Array.from({ length: 4 }, (_, u) => holey(Array.from({ length: 4 }, (_, v) => 0.8 + ((u + v) % 3) * 0.15)))
            : null
    }
}

test('cached surface point writer reports the length of the newly owned point', () => {
    for (const rational of [false, true]) {
        const surface = createSurface(rational)
        for (const uv of [
            [0, 0],
            [0.4, 0.55],
            [0.13, 0.91],
            [1, 1],
            [-0.1, 1.2],
            [Number.NaN, 0.5]
        ]) {
            const expected = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED)
            const out = [0.5, 0.5, 0.5]
            const length = CachedSurfaceEvaluation.writeCachedPoint(surface, uv, 0, UNCLAMPED, out, 0)
            assert.equal(length, expected === null ? 0 : expected.length)
            if (expected !== null) {
                assert.equal(exact(out), exact(expected))
            }
        }
    }
    assert.equal(CachedSurfaceEvaluation.writeCachedPoint({ controlPoints: [] }, [0, 0], 0, UNCLAMPED, [0, 0, 0], 0), 0)
})

test('extrusion adaptor point keeps the basis adaptor point arithmetic', () => {
    const basisCurve = createCurve(3, true, 3)
    const surface = { type: 'linear_extrusion', basisCurve, extrusionVector: [0.2, -0.7, 1.3] }
    for (const parameter of curveParameters()) {
        for (const v of [-1.5, 0, 0.25, 3]) {
            const point = BsplineCurve.evaluateAdaptorPoint(basisCurve, parameter, basisCurve.domain)
            const expected = [point[0] + v * 0.2, point[1] + v * -0.7, point[2] + v * 1.3]
            assert.equal(exact(evaluateBsplineExtrusionAdaptorPoint(surface, [parameter, v])), exact(expected))
        }
    }
})

test('same-parameter stations reuse no state between interleaved measurements', () => {
    const surface = createSurface(true)
    /**
     * Builds one 3D edge and its pcurve on the shared support.
     * @param {number} shift Offset that makes each edge distinct.
     * @returns {{curve: object, pcurve: object}} Edge curve and pcurve.
     */
    const createEdge = (shift) => {
        const uvPoles = [
            [0.1 + shift, 0.2],
            [0.45, 0.5 - shift],
            [0.8, 0.7 + shift],
            [0.9 - shift, 0.95]
        ]
        const pcurve = {
            type: 'bspline_curve',
            degree: 3,
            periodic: false,
            knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
            domain: [0, 1],
            controlPoints: uvPoles,
            weights: null
        }
        const controlPoints = uvPoles.map((uv) => {
            const point = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED)
            return [point[0], point[1] + 0.001 * shift, point[2]]
        })
        return { pcurve, curve: { ...pcurve, controlPoints } }
    }
    const edges = [createEdge(0), createEdge(0.03), createEdge(0.07)]
    const isolated = edges.map(({ curve, pcurve }) => measureSharedParameterPcurveTolerance(curve, surface, pcurve))
    for (const value of isolated) {
        assert.ok(Number.isFinite(value) && value > 0)
    }
    for (let round = 0; round < 3; round += 1) {
        const order = [2, 0, 1, 0, 2, 1]
        for (const index of order) {
            const { curve, pcurve } = edges[index]
            assert.equal(measureSharedParameterPcurveTolerance(curve, surface, pcurve), isolated[index])
            assert.equal(
                measureSharedParameterPcurveTolerance(curve, surface, pcurve, { domain: [0.1, 0.9] }),
                measureSharedParameterPcurveTolerance(curve, surface, pcurve, { domain: [0.1, 0.9] })
            )
        }
    }
})
