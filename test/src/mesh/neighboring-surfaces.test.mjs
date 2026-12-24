import test from 'node:test'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/** Walls below a ring: extrusions and ruled spline surfaces, also with their seam at another angle or with the curve of the edges. */
const walls = [
    {},
    { isRuled: true },
    { seam: 0.9 },
    { isRuled: true, seam: 0.9 },
    { sharesCurve: true },
    { isRuled: true, sharesCurve: true }
]

for (const [turn, support] of WireCombinations.listSupports().entries()) {
    test(`a body stays closed where another surface begins: ${support}`, async () => {
        const rings = SharedRings.circles
        for (const [index, neighbor] of [null, ...SharedRings.listNeighbors()].entries()) {
            for (const isNeighborFirst of [false, true]) {
                const ring = rings[(turn + index + (isNeighborFirst ? 3 : 0)) % rings.length]
                const body = SharedRings.join(support, neighbor, ring, { isNeighborFirst })
                await SharedRings.assertBody(body, JSON.stringify({ neighbor, ...ring, isNeighborFirst }))
            }
        }
    })

    test(`a wall has the same points as the band on it wherever its seam lies: ${support}`, async () => {
        const rings = SharedRings.splines
        for (const [index, wall] of walls.entries()) {
            const ring = rings[(turn + index) % rings.length]
            const isWallFirst = (turn + index) % 2 === 0
            const faces = SharedRings.wall(support, wall, ring, { isWallFirst })
            await SharedRings.assertFaces(faces, JSON.stringify({ wall, ...ring, isWallFirst }))
        }
    })
}

test('the edges on one periodic spline are divided alike on both of their faces', async () => {
    const [ruled, turned, same] = [{ isRuled: true }, { isRuled: true, seam: 0.9 }, { isRuled: true, sharesCurve: true }]
    for (const [support, wall, ring] of [
        // The projection of a part must not be continued over the whole edge.
        ['cylinder', turned, { arcs: 2, curve: 2 }],
        // The curve starts before the ring, and the wall has its seam behind the first vertex.
        ['cylinder', turned, { arcs: 2, start: 0.7, curve: -0.8 }],
        ['spline cylinder', turned, { arcs: 2, start: 0.7, curve: -0.8 }],
        ['cone', turned, { arcs: 3, start: 2.2, wave: 0.18, curve: -0.8 }],
        // A seam beside the first vertex separates only a tiny piece.
        ['spline sphere', ruled, { curve: 2, wave: 0.18 }],
        ['spline sphere', same, { arcs: 2, curve: 2, wave: 0.18 }]
    ]) {
        for (const isWallFirst of [false, true]) {
            const faces = SharedRings.wall(support, wall, ring, { isWallFirst })
            await SharedRings.assertFaces(faces, JSON.stringify({ support, wall, ...ring, isWallFirst }))
        }
    }
})

test('two bands are joined at a circle that is written as one periodic spline', async () => {
    const circle = { wave: 0, spans: 120 }
    for (const ring of [
        { ...circle, arcs: 1, start: 1.1, curve: 2 },
        { ...circle, arcs: 2, start: 0.7, curve: -0.8 }
    ]) {
        for (const isNeighborFirst of [false, true]) {
            const body = SharedRings.join('cylinder', 'spline cylinder', ring, { isNeighborFirst })
            await SharedRings.assertBody(body, JSON.stringify({ ...ring, isNeighborFirst }))
        }
    }
})

test('the parts of a divided circle are as fine as the whole circle', async () => {
    for (const isNeighborFirst of [false, true]) {
        const body = SharedRings.join('extruded circle', 'spline cylinder', { arcs: 1 }, { isNeighborFirst })
        await SharedRings.assertBody(body, JSON.stringify({ isNeighborFirst }))
    }
})
