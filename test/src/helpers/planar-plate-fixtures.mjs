import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from './planar-wire-fixture.mjs'

/**
 * Links an in-memory STEP model and resolves its representation tree.
 * @param {Uint8Array} bytes Generated STEP document.
 * @returns {{linked: object, semantic: object}} Linked entities and semantic document.
 */
export function resolvePlate(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    return { linked, semantic: SemanticDocumentBuilder.build(linked) }
}

/**
 * Builds an annulus with an independently placed circle entity for every outer arc.
 * @param {number} count Number of equal intervals on the outer circle.
 * @param {number} phase Angular position of the first vertex, in radians.
 * @returns {Uint8Array} Planar annulus with a closed inner circle.
 */
export function buildSegmentedRing(count, phase) {
    const points = Array.from({ length: count }, (_, index) => {
        const angle = phase + (2 * Math.PI * index) / count
        return [5 * Math.cos(angle), 5 * Math.sin(angle), 0]
    })
    const loops = [points.map((_, index) => index), [count]]
    const edgeCurves = points.map(() => ({ type: 'circle', center: [0, 0, 0], radius: 5 }))
    points.push([2, 0, 0])
    edgeCurves.push({ type: 'circle', center: [0, 0, 0], radius: 2 })
    return createPlanarWireFixture(points, loops, { edgeCurves }).bytes
}

/**
 * Builds a square plate with a regular array of through-holes.
 * @param {number} count Number of rows and columns.
 * @param {boolean} [split=false] Split each circular hole into two independently defined semicircles.
 * @returns {Uint8Array} Planar model in millimeters.
 */
export function buildPerforatedPlate(count, split = false) {
    const length = 3 * count
    const points = [
        [0, 0, 0],
        [length, 0, 0],
        [length, length, 0],
        [0, length, 0]
    ]
    const loops = [[0, 1, 2, 3]]
    const edgeCurves = []
    const radius = 0.75
    for (let i = 0; i < count; ++i) {
        for (let j = 0; j < count; ++j) {
            const center = [3 * i + 1.5, 3 * j + 1.5, 0]
            const loop = []
            for (const offset of split ? [radius, -radius] : [radius]) {
                loop.push(points.length)
                edgeCurves[points.length] = { type: 'circle', center, radius }
                points.push([center[0] + offset, center[1], 0])
            }
            loops.push(loop)
        }
    }
    return createPlanarWireFixture(points, loops, { edgeCurves }).bytes
}

/**
 * Cuts a rectangular slot into the upper edge of a plate.
 * @param {number} depth Reach of the slot into the plate.
 * @param {object} [options={}] Plane, boundary and unit options.
 * @returns {Uint8Array} Eight-edge concave face.
 */
export function buildSlottedPlate(depth, options = {}) {
    const points = [
        [0, 0, 0],
        [10, 0, 0],
        [10, 6, 0],
        [7, 6, 0],
        [7, 6 - depth, 0],
        [3, 6 - depth, 0],
        [3, 6, 0],
        [0, 6, 0]
    ]
    return createPlanarWireFixture(points, [points.map((_, i) => i)], options).bytes
}
