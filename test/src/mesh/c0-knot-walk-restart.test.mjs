import assert from 'node:assert/strict'
import test from 'node:test'
import {
    shouldRestartProjectedBsplineSurfaceWalkAtC0Knot
} from '../../../src/mesh/sampler/bspline/projected-pcurves/extrusion-projection.mjs'

/**
 * Reference form of the C0-knot restart rule: one record per axis, interior multiplicities sliced
 * out and both arrays scanned with `some()`.
 * @param {object|null|undefined} surface Hosting B-spline surface descriptor.
 * @param {number[]|null} previousUv Retained continuation seed.
 * @returns {boolean} Whether the walk restarts through the global projector.
 */
function referenceShouldRestart(surface, previousUv) {
    if (!Array.isArray(previousUv) || previousUv.length < 2) {
        return false
    }
    const axes = [
        { value: previousUv[0], degree: surface?.uDegree, knots: surface?.uKnots, multiplicities: surface?.uMultiplicities },
        { value: previousUv[1], degree: surface?.vDegree, knots: surface?.vKnots, multiplicities: surface?.vMultiplicities }
    ]
    const coincidenceTolerance = 1e-7
    for (const axis of axes) {
        const degree = Math.max(Number(axis.degree) || 0, 0)
        const knots = axis.knots ?? []
        const multiplicities = axis.multiplicities ?? []
        const hasC0InteriorKnot = multiplicities.slice(1, -1).some((multiplicity) => Number(multiplicity) >= degree)
        if (!hasC0InteriorKnot) {
            continue
        }
        if (knots.some((knot) => Math.abs(Number(knot) - axis.value) < coincidenceTolerance)) {
            return true
        }
    }
    return false
}

/**
 * Creates a deterministic pseudo-random generator.
 * @param {number} seed Integer seed.
 * @returns {() => number} Generator of values in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

const degrees = [undefined, null, 0, 1, 2, 3, -2, NaN, '2', 'x']
const knotSets = [
    undefined,
    null,
    [],
    [0],
    [0, 1],
    [0, 0.5, 1],
    [0, 0.25, 0.25, 0.75, 1],
    [0, NaN, 1],
    [-3, -1, 2, 5, 9],
    ['0', '0.5', '1'],
    new Float64Array([0, 0.5, 1, 2])
]
const multiplicitySets = [
    undefined,
    null,
    [],
    [4],
    [4, 4],
    [4, 1, 4],
    [4, 3, 4],
    [3, 1, 2, 1, 3],
    [3, 1, 3, 1, 3],
    [1, NaN, 1],
    [4, '3', 4],
    [0, 0, 0],
    new Int32Array([4, 3, 1, 4])
]
const seeds = [0, -0, 0.5, 0.25, 0.75, 1, 2, 0.5 + 5e-8, 0.5 + 2e-7, 0.5 - 9.9e-8, NaN, Infinity, -Infinity, '0.5']

test('C0-knot restart rule matches the per-axis record form on every degree, knot and multiplicity shape', () => {
    let restarts = 0
    let total = 0
    for (const uDegree of degrees) {
        for (const uKnots of knotSets) {
            for (const uMultiplicities of multiplicitySets) {
                for (const value of seeds) {
                    // The same axis data is exercised as U (V inert) and as V (U inert).
                    const asU = { uDegree, uKnots, uMultiplicities, vDegree: 3, vKnots: [0, 1], vMultiplicities: [4, 4] }
                    const asV = { vDegree: uDegree, vKnots: uKnots, vMultiplicities: uMultiplicities }
                    for (const [surface, uv] of [
                        [asU, [value, 0.3]],
                        [asV, [0.3, value]]
                    ]) {
                        const expected = referenceShouldRestart(surface, uv)
                        assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, uv), expected)
                        restarts += expected ? 1 : 0
                        total += 1
                    }
                }
            }
        }
    }
    // The grid must exercise both outcomes, otherwise a constant result would pass.
    assert.ok(restarts > 100 && total - restarts > 100)
})

test('C0-knot restart rule matches the per-axis record form on random surfaces', () => {
    const random = createRandom(20261203)
    let restarts = 0
    for (let iteration = 0; iteration < 4000; iteration += 1) {
        const surface = {}
        for (const axis of ['u', 'v']) {
            const count = Math.floor(random() * 7)
            const knots = []
            const multiplicities = []
            for (let index = 0; index < count; index += 1) {
                knots.push(Math.floor(random() * 5) / 4)
                multiplicities.push(Math.floor(random() * 5))
            }
            surface[`${axis}Degree`] = Math.floor(random() * 5)
            surface[`${axis}Knots`] = knots
            surface[`${axis}Multiplicities`] = multiplicities
        }
        const uv = [Math.floor(random() * 5) / 4 + (random() < 0.5 ? 0 : 3e-8), Math.floor(random() * 5) / 4 + (random() < 0.5 ? 0 : 3e-7)]
        const expected = referenceShouldRestart(surface, uv)
        assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, uv), expected)
        restarts += expected ? 1 : 0
    }
    assert.ok(restarts > 200 && restarts < 3800)
})

test('C0-knot restart rule rejects missing seeds and tolerates missing surfaces without reading or changing inputs', () => {
    const surface = Object.freeze({
        uDegree: 2,
        uKnots: Object.freeze([0, 0.5, 1]),
        uMultiplicities: Object.freeze([3, 2, 3]),
        vDegree: 2,
        vKnots: Object.freeze([0, 1]),
        vMultiplicities: Object.freeze([3, 3])
    })
    for (const uv of [null, undefined, [], [0.5], 'ab', { 0: 0.5, 1: 0.5, length: 2 }, new Float64Array([0.5, 0.5])]) {
        assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, uv), false)
        assert.equal(referenceShouldRestart(surface, uv), false)
    }
    for (const missing of [null, undefined, {}]) {
        assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(missing, [0.5, 0.5]), false)
    }
    const seed = Object.freeze([0.5, 0.2])
    assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, seed), true)
    // A C0 knot on V alone restarts as well, and only when the seed sits on a knot of that axis.
    const vSurface = { uDegree: 3, uKnots: [0, 1], uMultiplicities: [4, 4], vDegree: 1, vKnots: [0, 0.5, 1], vMultiplicities: [2, 1, 2] }
    assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(vSurface, [0.5, 0.25]), false)
    assert.equal(shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(vSurface, [0.25, 1]), true)
})
