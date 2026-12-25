import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveWireHealing } from '../../../src/mesh/sampler/pcurves/wire-healing.mjs'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/** Parameters of the whole turn. The surface consists of four quarters. */
const TURN = 4

/**
 * Describes a rational spline surface around the Z axis with a height of one.
 * @param {number} low Radius at the height 0, which is a pole for 0.
 * @param {number} high Radius at the height 1.
 * @returns {object} Surface with angles from 0 to `TURN` and heights from 0 to 1.
 */
function describeTube(low, high) {
    const corners = [
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
        [0, -1],
        [1, -1],
        [1, 0]
    ]
    const knots = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4]
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 1,
        uDomain: [0, TURN],
        vDomain: [0, 1],
        uKnotVector: knots,
        vKnotVector: [0, 0, 1, 1],
        controlPoints: corners.map(([x, y]) => [low, high].map((radius, height) => [radius * x, radius * y, height])),
        weights: corners.map((unused, index) => [low, high].map(() => (index % 2 === 0 ? 1 : Math.SQRT1_2)))
    }
}

/**
 * Describes a wire of straight parameter curves.
 * @param {{from: number[], to: number[], start: number[], end: number[], ids: number[]}[]} parts Both ends of each edge as parameters of
 *     the surface and as points, and the numbers of its vertices.
 * @returns {{edges: object[], chains: object[][]}} Edges and their samples.
 */
function describeWire(parts) {
    const edges = parts.map(({ start, end, ids }, index) => ({ id: index + 1, start, end, startVertexId: ids[0], endVertexId: ids[1] }))
    const chains = parts.map(({ from, to, start, end }) => {
        const pcurve = { type: 'line', origin: [...from, 0], direction: [to[0] - from[0], to[1] - from[1], 0], domain: [0, 1] }
        return [
            { position: start, uv: from, parameter: 0, pcurve },
            { position: end, uv: to, parameter: 1, pcurve }
        ]
    })
    return { edges, chains }
}

test('a ring around a closed spline surface has no gap', () => {
    // A repair would make the vertex of a thin tube larger than the tube itself, or it would add a pole.
    for (const radius of [0.01, 0.1, 0.4, 3]) {
        for (const lengthUnitScale of [1, 1 / 25.4, 1 / 1000]) {
            const [first, second] = [
                [radius, 0, 0.5],
                [-radius, 0, 0.5]
            ]
            const { edges, chains } = describeWire([
                { from: [0, 0.5], to: [2, 0.5], start: first, end: second, ids: [1, 2] },
                { from: [2, 0.5], to: [TURN, 0.5], start: second, end: first, ids: [2, 1] }
            ])
            const settings = { lengthUnitScale, modelPrecision: 0.001, vertexToleranceById: new Map(), edgeToleranceById: new Map() }
            const healed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, describeTube(radius, radius), settings)
            const message = JSON.stringify({ radius, lengthUnitScale, tolerances: [...settings.vertexToleranceById] })
            assert.equal(healed.insertedJunctionCount, 0, message)
            assert.equal(healed.fixedJunctionCount, 0, message)
            assert.equal(settings.vertexToleranceById.size, 0, message)
            assert.deepEqual(
                healed.chains.map((chain) => chain.map(({ uv }) => uv)),
                chains.map((chain) => chain.map(({ uv }) => uv)),
                message
            )
        }
    }
})

test('a wire that turns around a pole receives the missing edge', () => {
    const [pole, corner] = [
        [0, 0, 0],
        [0.4, 0, 1]
    ]
    const { edges, chains } = describeWire([
        { from: [0, 1], to: [0, 0], start: corner, end: pole, ids: [1, 2] },
        { from: [TURN, 0], to: [TURN, 1], start: pole, end: corner, ids: [2, 3] },
        { from: [TURN, 1], to: [0, 1], start: corner, end: corner, ids: [3, 1] }
    ])
    const settings = { modelPrecision: 0.001, vertexToleranceById: new Map(), edgeToleranceById: new Map() }
    const healed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, describeTube(0, 0.4), settings)
    assert.equal(healed.insertedJunctionCount, 1)
    assert.equal(healed.chains.length, 4)
    const added = healed.chains[1].map(({ uv }) => uv)
    assert.deepEqual(
        [added[0], added.at(-1)],
        [
            [0, 0],
            [TURN, 0]
        ]
    )
})

/** Units of a file in millimetres and units of its result. */
const units = [
    [1, 'millimeter'],
    [1, 'inch'],
    [1, 'meter'],
    [0.2, 'inch']
]

for (const [turn, support] of WireCombinations.listSupports().entries()) {
    test(`a tube stays closed in every unit where patches begin at its end: ${support}`, async () => {
        const rings = [2, 3, 4].flatMap((arcs) => [
            { arcs, start: 0.7 },
            { arcs, start: 2.2, wave: 0 }
        ])
        for (const [index, ring] of rings.entries()) {
            for (const arePatchesFirst of [false, true]) {
                const [unit, linearUnit] = units[(turn + index + (arePatchesFirst ? 3 : 0)) % units.length]
                const body = SharedRings.flare(support, ring, { arePatchesFirst, unit })
                await SharedRings.assertBody(body, JSON.stringify({ ...ring, arePatchesFirst, unit, linearUnit }), linearUnit)
            }
        }
    })
}

for (const support of WireCombinations.listSupports().filter((name) => name.startsWith('spline '))) {
    test(`all spline faces have the same points on a common arc: ${support}`, async () => {
        for (const arcs of [2, 3, 4]) {
            for (const start of [0, 0.7, 2.2]) {
                for (const arePatchesFirst of [false, true]) {
                    // With this coarse accuracy, the surfaces beside the edge ask for different points.
                    const body = SharedRings.flare(support, { arcs, start }, { arePatchesFirst, unit: 0.05, accuracy: 0.1 })
                    await SharedRings.assertBody(body, JSON.stringify({ arcs, start, arePatchesFirst }))
                }
            }
        }
    })
}
