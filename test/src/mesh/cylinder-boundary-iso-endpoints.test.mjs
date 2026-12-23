import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticSurfacePosition } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import {
    resolveCylinderBoundaryIsoEndpointUvs
} from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/analytic-boundary-iso.mjs'

/**
 * Reference form of the seam-generator endpoint test, written with per-axis array mapping.
 * @param {object} surface Cylinder descriptor in working units.
 * @param {number[][]} points Source endpoints.
 * @returns {(number[]|null)[]} Accepted endpoint UVs.
 */
function referenceEndpointUvs(surface, points) {
    const result = [null, null]
    if (surface?.type !== 'cylinder') {
        return result
    }
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    const minimumDistances = [4 * coincidenceToleranceSquared, 4 * coincidenceToleranceSquared]
    for (const u of [0, Math.PI * 2]) {
        const origin = AnalyticSurfacePosition.evaluateCylinderPosition(surface, u, 0)
        const candidates = points.map((point) => {
            const delta = point.map((value, axis) => value - origin[axis])
            const parameter = delta[0] * surface.zAxis[0] + delta[1] * surface.zAxis[1] + delta[2] * surface.zAxis[2]
            if (parameter < -1000 || parameter > 1000) {
                return null
            }
            const residual = point.map((value, axis) => value - (origin[axis] + parameter * surface.zAxis[axis]))
            const squareDistance = residual[0] * residual[0] + residual[1] * residual[1] + residual[2] * residual[2]
            return squareDistance <= coincidenceToleranceSquared ? { parameter, squareDistance } : null
        })
        if (candidates[0] && candidates[1] && Math.abs(candidates[0].parameter - candidates[1].parameter) < 1e-9) {
            continue
        }
        for (let index = 0; index < candidates.length; index += 1) {
            const candidate = candidates[index]
            if (candidate && (result[index] === null || candidate.squareDistance < minimumDistances[index])) {
                result[index] = [u, candidate.parameter]
                minimumDistances[index] = candidate.squareDistance
            }
        }
    }
    return result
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

/**
 * Builds a cylinder with a rotated orthonormal frame.
 * @param {() => number} random Random source.
 * @returns {object} Cylinder descriptor.
 */
function createCylinder(random) {
    const angle = random() * 6
    const tilt = random() * 3
    const xAxis = [Math.cos(angle), Math.sin(angle), 0]
    const side = [-Math.sin(angle), Math.cos(angle), 0]
    const yAxis = [side[0] * Math.cos(tilt), side[1] * Math.cos(tilt), Math.sin(tilt)]
    const zAxis = [
        xAxis[1] * yAxis[2] - xAxis[2] * yAxis[1],
        xAxis[2] * yAxis[0] - xAxis[0] * yAxis[2],
        xAxis[0] * yAxis[1] - xAxis[1] * yAxis[0]
    ]
    return {
        type: 'cylinder',
        origin: [random() * 20 - 10, random() * 20 - 10, random() * 20 - 10],
        xAxis,
        yAxis,
        zAxis,
        radius: 0.1 + random() * 30
    }
}

/**
 * Evaluates a point near the cylinder at an angular offset from the seam.
 * @param {object} surface Cylinder descriptor.
 * @param {number} u Angular parameter.
 * @param {number} v Axial parameter.
 * @param {number} offset Radial displacement added along X of the frame.
 * @returns {number[]} XYZ point.
 */
function pointAt(surface, u, v, offset) {
    const point = AnalyticSurfacePosition.evaluateCylinderPosition(surface, u, v)
    return [point[0] + offset * surface.xAxis[0], point[1] + offset * surface.xAxis[1], point[2] + offset * surface.xAxis[2]]
}

/**
 * Asserts bit-identical endpoint UV results, distinguishing signed zeros.
 * @param {(number[]|null)[]} actual Result of the production function.
 * @param {(number[]|null)[]} expected Result of the reference form.
 * @returns {void}
 */
function assertSameUvs(actual, expected) {
    assert.equal(actual.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
        if (expected[index] === null) {
            assert.equal(actual[index], null)
            continue
        }
        assert.ok(Array.isArray(actual[index]))
        assert.equal(actual[index].length, 2)
        assert.ok(Object.is(actual[index][0], expected[index][0]))
        assert.ok(Object.is(actual[index][1], expected[index][1]))
    }
}

test('cylinder seam endpoint UVs match the mapped reference on random cylinders and endpoint placements', () => {
    const random = createRandom(7203)
    const outcomes = new Map()
    for (let iteration = 0; iteration < 6000; iteration += 1) {
        const surface = createCylinder(random)
        const points = []
        for (let index = 0; index < 2; index += 1) {
            const kind = Math.floor(random() * 7)
            const v = kind === 5 ? 1500 * (random() < 0.5 ? -1 : 1) : random() * 40 - 20
            const u = kind === 0 ? 0.3 + random() * 5 : kind === 1 ? 0 : Math.PI * 2
            const offset = kind === 3 ? 5e-8 : kind === 4 ? 1.5e-7 : kind === 6 ? 9.99e-8 : 0
            points.push(pointAt(surface, u, v, offset))
        }
        if (iteration % 5 === 0) {
            // Both endpoints at the same axial parameter on one generator: a degenerate iso segment.
            points[1] = points[0].slice()
        }
        const snapshot = structuredClone(points)
        const expected = referenceEndpointUvs(surface, points)
        const actual = resolveCylinderBoundaryIsoEndpointUvs(surface, points)
        assertSameUvs(actual, expected)
        assert.deepEqual(points, snapshot)
        const key = `${expected[0] === null ? 'n' : expected[0][0] === 0 ? '0' : 't'}${expected[1] === null ? 'n' : expected[1][0] === 0 ? '0' : 't'}`
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1)
    }
    // Rejections, both seam generators and mixed endpoints must all occur.
    for (const key of ['nn', '0n', 'n0', '00', 'tt', 'nt', 'tn']) {
        assert.ok((outcomes.get(key) ?? 0) > 0, `missing outcome ${key}: ${JSON.stringify([...outcomes])}`)
    }
})

test('cylinder seam endpoint UVs match the mapped reference on irregular inputs', () => {
    const surface = { type: 'cylinder', origin: [1, 2, 3], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2 }
    const onSeam = [3, 2, 7]
    const offSeam = [1, 4, 7]
    const cases = [
        [],
        [onSeam],
        [offSeam],
        [onSeam, offSeam],
        [offSeam, onSeam],
        [onSeam, onSeam],
        [onSeam, [3, 2, 7 + 5e-10]],
        [onSeam, [3, 2, 7 + 5e-9]],
        [onSeam, [3, 2, 1003]],
        [onSeam, [3, 2, 1004]],
        [onSeam, [3, 2, -997]],
        [onSeam, [3, 2, -998]],
        [[NaN, 2, 7], onSeam],
        [onSeam, [3, NaN, 7]],
        [[3, 2, Infinity], onSeam],
        [[3, 2], onSeam],
        [onSeam, [3 + 9e-8, 2, 7]],
        [onSeam, [3 + 1.1e-7, 2, 7]],
        [
            [3, 2, -0],
            [3, 2, 3]
        ],
        [onSeam, offSeam, [3, 2, 9]],
        [new Float64Array(onSeam), new Float64Array([3, 2, -4])]
    ]
    for (const points of cases) {
        assertSameUvs(resolveCylinderBoundaryIsoEndpointUvs(surface, points), referenceEndpointUvs(surface, points))
    }
    // Non-cylinders are refused before any point is read.
    for (const other of [null, undefined, { type: 'cone' }]) {
        assert.deepEqual(resolveCylinderBoundaryIsoEndpointUvs(other, [onSeam, offSeam]), [null, null])
    }
})

test('cylinder seam endpoint results are independently owned across repeated calls', () => {
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const first = resolveCylinderBoundaryIsoEndpointUvs(surface, [
        [1, 0, 2],
        [1, 0, 5]
    ])
    const copy = structuredClone(first)
    const second = resolveCylinderBoundaryIsoEndpointUvs(surface, [
        [1, 0, -3],
        [0, 1, 4]
    ])
    assert.deepEqual(first, copy)
    assert.notEqual(first, second)
    assert.notEqual(first[0], second[0])
    assert.equal(second[1], null)
    first[0][1] = 99
    assert.equal(
        resolveCylinderBoundaryIsoEndpointUvs(surface, [
            [1, 0, 2],
            [1, 0, 5]
        ])[0][1],
        2
    )
})
