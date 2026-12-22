import assert from 'node:assert/strict'
import test from 'node:test'

import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import {
    normalizeCacheAxisParameter,
    resolveSurfaceCacheSpans,
    resolveSurfaceCacheSpansAt
} from '../../../src/brep/surfaces/bspline/evaluation/surface-cache-span-state.mjs'

/**
 * Builds a biquadratic support with a repeated interior U knot, very close knots in V and optional periodic axes.
 * @param {boolean} periodic Whether both axes use periodic normalization.
 * @returns {object} Surface descriptor holding only the fields the span state reads.
 */
function createSurface(periodic) {
    return {
        uDegree: 2,
        vDegree: 2,
        uPeriodic: periodic,
        vPeriodic: periodic,
        uKnotVector: [-1, -1, -1, 0.25, 0.25, 0.7, 1.5, 1.5, 1.5],
        vKnotVector: [0, 0, 0, 0.3, 0.3 + 4 * Number.EPSILON, 0.9, 2, 2, 2]
    }
}

/**
 * Lists parameters around every knot of an axis, including exact knots, neighbors one ulp away,
 * extrapolated values, signed zero and non-finite values.
 * @param {number[]} knots Expanded knot vector.
 * @returns {number[]} Probe parameters.
 */
function probes(knots) {
    const values = [-0, 0, -3.5, 7.25, NaN, Infinity, -Infinity, 1e-300, -1e-300]
    for (const knot of knots) {
        const scale = Math.max(Math.abs(knot), Number.MIN_VALUE) * Number.EPSILON
        values.push(knot, knot - scale, knot + scale, knot - 8 * scale, knot + 8 * scale, knot + 0.01, knot - 0.01)
    }
    return values
}

/**
 * Checks span validity directly from the supplied parameter.
 * @param {number[]} knots Expanded axis knots.
 * @param {number} degree Polynomial degree.
 * @param {boolean} periodic Whether periodic normalization applies.
 * @param {unknown} parameter Requested axis parameter.
 * @param {number|null} span Last reference cache span.
 * @returns {boolean} Whether the previous span remains valid.
 */
function referenceIsValid(knots, degree, periodic, parameter, span) {
    if (span == null) {
        return false
    }
    const first = degree
    const last = knots.length - degree - 2
    const lower = knots[first]
    const upper = knots[last + 1]
    if (periodic) {
        parameter = normalizeCacheAxisParameter(parameter, lower, upper)
    }
    const delta = parameter - knots[span]
    const length = knots[span + 1] - knots[span]
    if ((delta < 0 && span !== first) || (delta >= length && span !== last)) {
        return false
    }
    if (span === last) {
        return true
    }
    return BsplineKnotInsertion.exceedsKnotEpsilon(Math.abs(delta - length), parameter, upper)
}

/**
 * Applies the previous argument form of resolveSurfaceCacheSpans.
 * @param {object} surface Surface descriptor.
 * @param {unknown} u Normalized U parameter.
 * @param {unknown} v Normalized V parameter.
 * @param {number[]|null} previous Last span pair.
 * @returns {number[]} Retained or newly located spans.
 */
function referenceSpans(surface, u, v, previous) {
    if (
        previous &&
        referenceIsValid(surface.uKnotVector, surface.uDegree, surface.uPeriodic, u, previous[0]) &&
        referenceIsValid(surface.vKnotVector, surface.vDegree, surface.vPeriodic, v, previous[1])
    ) {
        return previous
    }
    return [
        BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u),
        BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
    ]
}

test('packed span search equals the argument search for every probe and epsilon parameter', () => {
    const storage = new Float64Array(3)
    for (const [knots, degree] of [
        [createSurface(false).uKnotVector, 2],
        [createSurface(false).vKnotVector, 2],
        [[0, 0, 0, 0, 1e-12, 1e-12, 3, 3, 3, 3], 3],
        [[-5e8, -5e8, 2e8, 2e8 + 1, 7e8, 7e8], 1]
    ]) {
        for (const parameter of probes(knots)) {
            storage[2] = parameter
            assert.equal(
                BsplineSurfacePolynomial.locateCacheSpanAt(knots, degree, storage, 2),
                BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter),
                `parameter ${parameter}`
            )
            // The default epsilon parameter is the parameter itself, also through the staged storage.
            assert.equal(
                BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter, parameter),
                BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
            )
        }
    }
    assert.equal(BsplineSurfacePolynomial.locateCacheSpanAt([0, 1], 1, storage, 0), null)
})

test('packed and argument span state follow the reference validity history of the previous implementation', () => {
    for (const periodic of [false, true]) {
        const surface = createSurface(periodic)
        const uProbes = probes(surface.uKnotVector)
        const vProbes = probes(surface.vKnotVector)
        const parameters = new Float64Array(2)
        let packed = null
        let argument = null
        let reference = null
        for (let index = 0; index < uProbes.length * 3; index += 1) {
            const u = uProbes[index % uProbes.length]
            const v = vProbes[(index * 7) % vProbes.length]
            parameters[0] = u
            parameters[1] = v
            const nextReference = referenceSpans(surface, u, v, reference)
            const nextPacked = resolveSurfaceCacheSpansAt(surface, parameters, packed)
            const nextArgument = resolveSurfaceCacheSpans(surface, u, v, argument)
            assert.deepEqual(nextPacked, nextReference, `u ${u} v ${v}`)
            assert.deepEqual(nextArgument, nextReference, `u ${u} v ${v}`)
            // A retained pair is returned as the same array, exactly where the reference keeps it.
            assert.equal(nextPacked === packed, nextReference === reference)
            assert.equal(nextArgument === argument, nextReference === reference)
            packed = nextPacked
            argument = nextArgument
            reference = nextReference
        }
    }
})

test('argument span state keeps the previous answers for coordinates that are not numbers', () => {
    const surface = createSurface(true)
    const previous = [3, 3]
    for (const value of [undefined, null, '0.5', '', true, '1e-3']) {
        assert.deepEqual(resolveSurfaceCacheSpans(surface, value, 0.31, previous), referenceSpans(surface, value, 0.31, previous))
        assert.deepEqual(resolveSurfaceCacheSpans(surface, 0.4, value, previous), referenceSpans(surface, 0.4, value, previous))
        assert.deepEqual(resolveSurfaceCacheSpans(surface, value, value, null), referenceSpans(surface, value, value, null))
    }
})
