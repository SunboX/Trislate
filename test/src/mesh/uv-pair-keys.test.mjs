import assert from 'node:assert/strict'
import test from 'node:test'
import { UvPairMap } from '../../../src/mesh/sampler/triangulation/uv-pair-map.mjs'
import { TriangleRefinement } from '../../../src/mesh/sampler/triangulation/triangle-refinement.mjs'
import { CandidateUvKeys } from '../../../src/mesh/sampler/bspline/refinement/control-uv-membership.mjs'
import { TrimmedUvKeyIndex } from '../../../src/mesh/sampler/triangulation/trimmed-uv-key-index.mjs'
import { GenerationMarks } from '../../../src/mesh/sampler/triangulation/generation-marks.mjs'
import { ReplayTriangleGeometry } from '../../../src/mesh/sampler/bspline/polygons/replay-triangle-utils.mjs'
import { buildCircleSelector } from '../helpers/circle-selector.mjs'
import { MinSizeRejection } from '../../../src/mesh/sampler/bspline/refinement/min-size-rejection.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'

/**
 * Deterministic 32-bit linear congruential generator.
 * @param {number} seed Initial state.
 * @returns {function(): number} Next value in [0, 1) per call.
 */
function generator(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

// Coordinates whose string forms collide or nearly collide: signed zeros, NaN, infinities and close doubles.
const SPECIAL = [
    0,
    -0,
    NaN,
    Infinity,
    -Infinity,
    1,
    1 + Number.EPSILON,
    0.1,
    0.30000000000000004,
    1e21,
    -1e-320,
    5e-324,
    2 ** 53,
    undefined,
    null
]

test('UvPairMap keys pairs exactly like a `${u},${v}` string Map', () => {
    const random = generator(7)
    const map = new UvPairMap(4)
    for (let round = 0; round < 3; round += 1) {
        const reference = new Map()
        map.clear()
        for (let step = 0; step < 4000; step += 1) {
            const pick = () => (random() < 0.3 ? SPECIAL[Math.floor(random() * SPECIAL.length)] : Math.floor(random() * 40) / 8)
            const u = pick()
            const v = pick()
            const key = `${u},${v}`
            const added = !reference.has(key)
            if (added) {
                reference.set(key, step)
            }
            assert.equal(map.setIfAbsent(u, v, step), added, key)
            assert.equal(map.has(u, v), true, key)
            assert.equal(map.get(u, v), reference.get(key), key)
            const probeU = pick()
            const probeV = pick()
            assert.equal(map.get(probeU, probeV), reference.get(`${probeU},${probeV}`))
            assert.equal(map.has(probeU, probeV), reference.has(`${probeU},${probeV}`))
        }
        assert.equal(map.size, reference.size)
    }
    map.clear()
    assert.equal(map.size, 0)
    assert.equal(map.get(0, 0), undefined)
})

/**
 * Reference membership: the keys of every listed node.
 * @param {number[][]} positions Node UVs.
 * @param {function(number): boolean} keep Whether a node index belongs to the reference set.
 * @returns {Set<string>} Reference keys.
 */
function referenceKeys(positions, keep) {
    const keys = new Set()
    positions.forEach((uv, index) => {
        if (keep(index)) {
            keys.add(TriangleRefinement.trimmedUvKey(uv))
        }
    })
    return keys
}

test('candidate UV keys answer every candidate as the keys of all nodes, across cell edges and magnitudes', () => {
    const random = generator(11)
    const cell = 2 ** -20
    for (let round = 0; round < 60; round += 1) {
        const scale = [1, 1e-6, 1e3, 1e8, 1e20, 1e22][round % 6]
        const positions = []
        for (let index = 0; index < 300; index += 1) {
            const kind = random()
            if (kind < 0.25) {
                // Values straddling a 2^-20 cell edge by less than one decimal bin.
                const edge = Math.floor(random() * 64) * cell
                positions.push([edge + (random() - 0.5) * 3e-12, edge - (random() - 0.5) * 3e-12])
            } else if (kind < 0.3) {
                positions.push([SPECIAL[Math.floor(random() * 8)], (random() - 0.5) * scale])
            } else {
                positions.push([(random() - 0.5) * scale, (random() - 0.5) * scale])
            }
        }
        const candidates = []
        for (let index = 0; index < 40; index += 1) {
            const source = positions[Math.floor(random() * positions.length)]
            // Nudges within the decimal bin keep some candidates on the key of an existing node.
            const nudge = random() < 0.5 ? 0 : (random() - 0.5) * 1e-12
            candidates.push([source[0] + nudge, source[1] - nudge])
        }
        if (round % 10 === 9) {
            candidates.push([NaN, 0])
        }
        const boundaryCount = 20
        const indices = []
        for (let index = 0; index < 400; index += 1) {
            indices.push(Math.floor(random() * positions.length))
        }
        const active = new Set(indices)
        const allKeys = referenceKeys(positions, () => true)
        const activeKeys = referenceKeys(positions, (index) => index < boundaryCount || active.has(index))
        const all = CandidateUvKeys.all(positions, candidates)
        const activeResult = CandidateUvKeys.active(positions, boundaryCount, indices, candidates)
        for (const uv of candidates) {
            const key = TriangleRefinement.trimmedUvKey(uv)
            assert.equal(all.has(key), allKeys.has(key), `${round} ${key}`)
            assert.equal(activeResult.has(key), activeKeys.has(key), `${round} ${key}`)
        }
    }
    assert.equal(CandidateUvKeys.all([[0, 0]], []).size, 0)
})

test('coordinate bounds equal the spread Math.min and Math.max of each axis', () => {
    const lists = [
        [],
        [[1, 2]],
        [
            [0, -0],
            [-0, 0]
        ],
        [
            [3, NaN],
            [-1, 4]
        ],
        [
            [Infinity, -Infinity],
            [5, 6]
        ],
        // A hole maps to undefined, which Math.min and Math.max read as NaN.
        [[1, 1], , [2, 2]]
    ]
    for (const points of lists) {
        const us = points.map((uv) => uv[0])
        const vs = points.map((uv) => uv[1])
        assert.deepEqual(ReplayTriangleGeometry.coordinateBounds(points), [
            Math.min(...us),
            Math.max(...us),
            Math.min(...vs),
            Math.max(...vs)
        ])
    }
})

/**
 * Reference min-size gate: the former selector that kept one node triplet array per bound triangle.
 * @param {number[]} uv Candidate UV.
 * @param {number[]} position Candidate XYZ.
 * @param {{positions: number[][], indices: number[], triangleOrders?: number[]}} triangulation Detached triangulation.
 * @param {{position: number[]}[]} evaluations Node evaluations.
 * @param {number} minSizeSquared Squared spacing limit.
 * @returns {boolean} Whether a node of a shot triangle lies strictly closer than the limit.
 */
function referenceRejects(uv, position, triangulation, evaluations, minSizeSquared) {
    const { positions, indices } = triangulation
    const nodesById = new Map()
    const triangles = []
    for (let index = 0; index < indices.length; index += 3) {
        const id = Number.isInteger(triangulation.triangleOrders?.[index / 3]) ? triangulation.triangleOrders[index / 3] : index / 3 + 1
        const nodes = [indices[index], indices[index + 1], indices[index + 2]]
        if (nodes.every((node) => Number.isInteger(node) && node >= 0 && node < positions.length)) {
            nodesById.set(id, nodes)
            triangles.push({ id, nodes })
        }
    }
    const selector = buildCircleSelector(positions, triangles)
    return selector
        .selectTriangleIds(uv)
        .map((id) => nodesById.get(id))
        .filter(Boolean)
        .some((nodes) => nodes.some((node) => Vector3.squareDistance(position, evaluations[node].position) < minSizeSquared))
}

test('the detached min-size selector rejects exactly where the per-triangle triplet selector did', () => {
    const random = generator(23)
    for (let round = 0; round < 25; round += 1) {
        const positions = Array.from({ length: 40 }, () => [random(), random()])
        const evaluations = positions.map((uv) => ({ position: [uv[0], uv[1], random() * 0.01] }))
        const indices = []
        const triangleOrders = []
        for (let triangle = 0; triangle < 60; triangle += 1) {
            for (let corner = 0; corner < 3; corner += 1) {
                // An occasional out-of-range node leaves its triangle unbound.
                indices.push(random() < 0.01 ? positions.length + 3 : Math.floor(random() * positions.length))
            }
            // Repeated IDs bind again; the last triplet answers for the ID.
            triangleOrders.push(random() < 0.1 ? 1 + Math.floor(random() * 5) : triangle + 10)
        }
        const triangulation = { positions, indices, triangleOrders, rangeScale: null }
        for (let query = 0; query < 30; query += 1) {
            const uv = [random(), random()]
            const position = [uv[0], uv[1], 0]
            const minSizeSquared = random() * 0.02
            assert.equal(
                MinSizeRejection.rejects(uv, position, triangulation, evaluations, minSizeSquared),
                referenceRejects(uv, position, triangulation, evaluations, minSizeSquared),
                `${round}:${query}`
            )
        }
    }
})

test('the trimmed key index answers like a Set of live node keys plus added keys', () => {
    const random = generator(29)
    const cell = 2 ** -20
    const irregular = [NaN, Infinity, -Infinity, 1e303, -1e303]
    for (let round = 0; round < 40; round += 1) {
        const scale = [1, 1e-9, 1e4, 1e21][round % 4]
        const positions = []
        for (let index = 0; index < 200; index += 1) {
            const kind = random()
            if (kind < 0.3) {
                const edge = (Math.floor(random() * 32) - 16) * cell
                positions.push([edge + (random() - 0.5) * 3e-12, -edge + (random() - 0.5) * 3e-12])
            } else if (kind < 0.35) {
                positions.push([irregular[Math.floor(random() * irregular.length)], random() < 0.5 ? -0 : 0.25])
            } else {
                positions.push([(random() - 0.5) * scale, (random() - 0.5) * scale])
            }
        }
        const boundaryCount = 15
        const indices = Array.from({ length: 150 }, () => Math.floor(random() * positions.length))
        const active = new Set(indices)
        const reference = referenceKeys(positions, (index) => index < boundaryCount || active.has(index))
        const index = new TrimmedUvKeyIndex(positions, boundaryCount, indices)
        for (let query = 0; query < 300; query += 1) {
            const source = positions[Math.floor(random() * positions.length)]
            const nudge = random() < 0.4 ? 0 : (random() - 0.5) * 2.5e-12
            const uv = random() < 0.1 ? [irregular[Math.floor(random() * irregular.length)], 0.25] : [source[0] + nudge, source[1] - nudge]
            const key = TriangleRefinement.trimmedUvKey(uv)
            assert.equal(index.has(key, uv), reference.has(key), `${round} ${key}`)
            if (random() < 0.2) {
                index.add(key)
                reference.add(key)
            }
        }
    }
})

test('generation marks answer like a fresh Set after every begin', () => {
    const random = generator(31)
    const marks = new GenerationMarks()
    const odd = [-0, -1, 0.5, NaN, 2 ** 20, 2 ** 20 + 1, 2 ** 40, undefined, '3']
    for (let round = 0; round < 50; round += 1) {
        marks.begin()
        const reference = new Set()
        for (let step = 0; step < 200; step += 1) {
            const pick = () => (random() < 0.15 ? odd[Math.floor(random() * odd.length)] : Math.floor(random() * 300))
            const value = pick()
            if (random() < 0.5) {
                marks.add(value)
                reference.add(value)
            }
            const probe = pick()
            assert.equal(marks.has(probe), reference.has(probe), String(probe))
        }
    }
})
