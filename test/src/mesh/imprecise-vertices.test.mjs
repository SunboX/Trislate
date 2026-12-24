import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const FINE = { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.15 }

/**
 * Measures an imported face.
 * @param {Uint8Array} bytes STEP file.
 * @param {object|null} parameters Import parameters, or null for the defaults.
 * @returns {Promise<{triangles: number, area: number, border: number, folded: number}>} Measures of the mesh.
 */
async function measure(bytes, parameters) {
    const result = await ReadStepFile(bytes, parameters)
    assert.ok(result.success)
    return { triangles: result.meshes[0].index.array.length / 3, ...MeshMeasures.ofResult(result) }
}

test('edges that cross beside their common vertex bound a face like edges that end on it', async () => {
    /**
     * Writes a face on the surface z = x * y, whose wire is a rectangle in the plane of X and Y.
     * @param {number} gap Distance of each curve from the line between its vertices, towards the inside of the face.
     * @returns {Uint8Array} STEP file.
     */
    const writeRectangle = (gap) => {
        const file = new GeneratedStepFaces()
        /**
         * Finds a point of the surface.
         * @param {number[]} place Coordinates X and Y.
         * @returns {number[]} Point.
         */
        const at = ([x, y]) => [x, y, x * y]
        // The parameter along X does not run evenly, so that the lines of the edges are no lines of the parameter plane.
        const rows = [0, 0.2, 0.6, 4].map((x) => `(${file.point(at([x, 0]))},${file.point(at([x, 4]))})`)
        const surface = file.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',3,1,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)`
        )
        const corners = [
            [0.05, 1],
            [3, 1],
            [3, 3],
            [0.05, 3]
        ]
        const wire = corners.map((start, index) => {
            const end = corners[(index + 1) % 4]
            const side = end.map((value, axis) => value - start[axis])
            const shift = [-side[1], side[0]].map((value) => (gap * value) / Math.hypot(...side))
            const poles = [0, 1, 2, 3].map((pole) => at(start.map((value, axis) => value + (pole / 3) * side[axis] + shift[axis])))
            return file.edge(file.cubic(poles), at(start), at(end))
        })
        file.face(surface, [wire])
        return file.bytes()
    }
    for (const parameters of [null, FINE]) {
        const exact = await measure(writeRectangle(0), parameters)
        assert.ok(exact.area > 16)
        for (const gap of [1e-5, 1e-4, 1e-3]) {
            const measures = await measure(writeRectangle(gap), parameters)
            const message = JSON.stringify({ gap, exact, measures })
            assert.ok(Math.abs(measures.area - exact.area) < 2e-3 * exact.area, message)
            assert.ok(Math.abs(measures.border - exact.border) < 1e-3 * exact.border, message)
            assert.equal(measures.folded, 0, message)
        }
    }
})
