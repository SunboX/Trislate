import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { collectEarlierDuplicateUvIds, createUvPointLookup } from '../../../src/mesh/sampler/geometry/uv-point-lookup.mjs'

/** Produces repeatable geometry without fixture fingerprints or external samples. */
function randomSource() {
    let seed = 9172361
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 2 ** 32
    }
}

/** Retains the complete pre-index registration algorithm as an independent oracle. */
function linearRegistration(candidates, budget, active, registered, scale) {
    const rangeU = scale?.rangeU ?? [0, 1]
    const rangeV = scale?.rangeV ?? [0, 1]
    const toleranceU = Math.max(Math.abs(Number(rangeU[1]) - Number(rangeU[0])) * 1e-7, 1e-12)
    const toleranceV = Math.max(Math.abs(Number(rangeV[1]) - Number(rangeV[0])) * 1e-7, 1e-12)
    const keys = new Set(active.map((uv) => `${Number(uv[0])},${Number(uv[1])}`))
    const selected = []
    for (const candidate of candidates) {
        if (selected.length >= budget) break
        let closest = null
        let distance = Infinity
        for (const uv of registered) {
            const u = candidate[0] - uv[0]
            const v = candidate[1] - uv[1]
            if (u * u >= toleranceU * toleranceU || v * v >= toleranceV * toleranceV) continue
            const squared = u * u + v * v
            if (squared < distance) {
                closest = uv
                distance = squared
            }
        }
        if (!closest) {
            closest = candidate.slice()
            registered.push(closest)
        }
        const key = `${Number(closest[0])},${Number(closest[1])}`
        if (keys.has(key)) continue
        keys.add(key)
        selected.push(closest.slice())
    }
    return selected
}

test('UV lookup preserves strict replay duplicates at cell edges, tiny/large scales and unsafe coordinates', () => {
    const random = randomSource()
    for (const scale of [1e-12, 1e-9, 1, 1e5, 1e100]) {
        const positions = Array.from({ length: 180 }, () => [(random() - 0.5) * scale, (random() - 0.5) * scale])
        for (const point of positions.slice()) {
            positions.push(point.slice(), [point[0] + 0.999999e-9, point[1]], [point[0], point[1] - 1e-9])
        }
        positions.push([0, -0], [-0, 0], [Infinity, 0], [NaN, 0], [], [], [1, 2, 3], [1, 2, 3])
        const expected = new Set()
        positions.forEach((point, index) => {
            if (positions.slice(0, index).some((previous) => PlanarGeometry.pointsEqual(point, previous))) expected.add(index)
        })
        assert.deepEqual(collectEarlierDuplicateUvIds(positions, PlanarGeometry.pointsEqual), expected)
    }
})

test('UV registration preserves nearest coordinates, earliest-ID ties, batch limits and failed-node retries', () => {
    const random = randomSource()
    for (const scale of [null, { rangeU: [-20, 80], rangeV: [-1, 2] }, { rangeU: [0, 0], rangeV: [0, 0] }]) {
        const toleranceU = Math.max(Math.abs((scale?.rangeU ?? [0, 1])[1] - (scale?.rangeU ?? [0, 1])[0]) * 1e-7, 1e-12)
        const toleranceV = Math.max(Math.abs((scale?.rangeV ?? [0, 1])[1] - (scale?.rangeV ?? [0, 1])[0]) * 1e-7, 1e-12)
        const initial = [
            [-0.5 * toleranceU, 0],
            [0.5 * toleranceU, 0],
            [-0, -0]
        ]
        initial.push(...Array.from({ length: 150 }, () => [(random() - 0.5) * 0.01, (random() - 0.5) * 0.01]))
        const candidates = [[0, toleranceV * 0.25]]
        for (const uv of initial.slice(3)) {
            candidates.push([uv[0] + (random() - 0.5) * toleranceU, uv[1] + (random() - 0.5) * toleranceV], uv.slice())
        }
        candidates.push([1e100, 1e100], [Infinity, 0], [NaN, 1])
        for (const budget of [0, 1, 50, Infinity]) {
            const actualRegistry = initial.map((uv) => uv.slice())
            const expectedRegistry = initial.map((uv) => uv.slice())
            for (let iteration = 0; iteration < 3; iteration += 1) {
                const active = initial.slice(3, 20)
                const actual = ControlNodeInsertion.retainNewControlUvs(candidates, budget, active, actualRegistry, scale)
                const expected = linearRegistration(candidates, budget, active, expectedRegistry, scale)
                assert.deepEqual(actual, expected)
                assert.deepEqual(actualRegistry, expectedRegistry)
            }
        }
    }
    const registry = [
        [-5e-8, 0],
        [5e-8, 0]
    ]
    assert.deepEqual(ControlNodeInsertion.retainNewControlUvs([[0, 0]], 1, [], registry, null), [[-5e-8, 0]])
})

test('UV lookup indexes appended registrations and excludes distant nodes without deciding coincidence', () => {
    const positions = Array.from({ length: 10000 }, (_, index) => [index, -index])
    const lookup = createUvPointLookup(positions, 1e-7, 1e-7)
    positions.push([123.00000001, -123])
    lookup.add(10000)
    const visited = []
    lookup.visit([123, -123], (index) => {
        visited.push(index)
        return false
    })
    assert.deepEqual(
        visited.toSorted((a, b) => a - b),
        [123, 10000]
    )
})

test('standalone replay keeps the complete-scan duplicate gate with explicitly null options', () => {
    const positions = [
        [1, 2],
        [3, 4],
        [1, 2]
    ]
    const outcomes = []
    ReplayBoundaryTriangles.insertReplayPoint(positions, positions, null, 2, new Set(), outcomes, null)
    assert.deepEqual(outcomes, [{ pointIndex: 2, uv: [1, 2], outcome: 'skipped_duplicate' }])
})

test('numeric UV cells preserve neighboring-cell order, signed-zero keys and early acceptance', () => {
    const positions = [[Infinity, 0], [NaN, 0], [2 ** 52, 0]]
    for (let v = -2; v <= 2; v += 1) {
        for (let u = -2; u <= 2; u += 1) positions.push([u * 4, v * 4], [u * 4 + 0.25, v * 4 + 0.25])
    }
    positions.push([-0, 0], [0, -0])
    const lookup = createUvPointLookup(positions, 1, 1)
    const appended = positions.length
    positions.push([0.5, -0.5])
    lookup.add(appended)
    for (const query of [[0, -0], [-4, 4], [4 - Number.EPSILON, -4], [Infinity, 0], [2 ** 52, 0]]) {
        const expected = []
        if (!Number.isFinite(query[0]) || Math.abs(query[0] / 4) >= 2 ** 48) {
            expected.push(...positions.keys())
        } else {
            expected.push(0, 1, 2)
            const centerU = Math.floor(query[0] / 4)
            const centerV = Math.floor(query[1] / 4)
            for (let v = centerV - 1; v <= centerV + 1; v += 1) {
                for (let u = centerU - 1; u <= centerU + 1; u += 1) {
                    positions.forEach((position, index) => {
                        if (index >= 3 && `${Math.floor(position[0] / 4)},${Math.floor(position[1] / 4)}` === `${u},${v}`) {
                            expected.push(index)
                        }
                    })
                }
            }
        }
        const visited = []
        assert.equal(
            lookup.visit(query, (index) => {
                visited.push(index)
                return false
            }),
            false
        )
        assert.deepEqual(visited, expected)
        for (const accepted of expected) {
            const prefix = []
            assert.equal(
                lookup.visit(query, (index) => {
                    prefix.push(index)
                    return index === accepted
                }),
                true
            )
            assert.deepEqual(prefix, expected.slice(0, expected.indexOf(accepted) + 1))
        }
    }
})
