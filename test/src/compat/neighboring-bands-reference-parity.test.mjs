import test from 'node:test'
import { SharedRings } from '../helpers/shared-rings.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'

const parameterSets = [
    null,
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 },
    { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0015, angularDeflection: 0.35 }
]

/**
 * Pairs of a band and the surface behind its upper ring. The body has the triangles of the reference with every ring.
 * @type {(string|null)[][]}
 */
const pairs = [
    ['cylinder', null],
    ['cylinder', 'cylinder'],
    ['cylinder', 'cone'],
    ['cone', null],
    ['cone', 'cylinder'],
    ['cone', 'cone'],
    ['extruded circle', null]
]

for (const [support, neighbor] of pairs) {
    test(`a body has the triangles of the reference wherever its rings begin: ${support}, ${neighbor ?? 'lids only'}`, async () => {
        for (const ring of SharedRings.circles) {
            for (const isNeighborFirst of [false, true]) {
                const { bytes } = SharedRings.join(support, neighbor, ring, { isNeighborFirst })
                for (const parameters of parameterSets) {
                    await compareGeneratedSurface(bytes, parameters)
                }
            }
        }
    })
}

test('the seam of an extruded circle divides the ring of another surface at its own parameter', async () => {
    // The extrusion finds the vertex on the circle itself. The angle that follows from the position of this vertex has a rounding error.
    for (const [neighbor, start, orders] of [
        ['cylinder', 1.1, [false, true]],
        ['cone', 1.1, [false, true]],
        ['torus', 1.1, [false]],
        ['torus', 2.2, [false, true]]
    ]) {
        for (const isNeighborFirst of orders) {
            const { bytes } = SharedRings.join('extruded circle', neighbor, { arcs: 1, start }, { isNeighborFirst })
            await compareGeneratedSurface(bytes)
        }
    }
})
