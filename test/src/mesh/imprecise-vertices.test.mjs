import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import { createMeshClassifier } from '../../../src/mesh/sampler/triangulation/frontier.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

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

/**
 * Creates positions for vertices beside the ends of their edges.
 * @param {number} distance Distance in millimetres.
 * @param {number} seed Seed of the directions.
 * @returns {(point: number[]) => number[]} Writer for the position of the vertex at the end of an edge.
 */
function displaceBy(distance, seed) {
    const random = createRandom(seed)
    return (point) => {
        const direction = point.map(() => random() - 0.5)
        return point.map((value, axis) => value + (distance * direction[axis]) / Math.hypot(...direction))
    }
}

for (const support of ['revolved spline', 'spline cone', 'spline sphere', 'spline torus']) {
    test(`vertices beside the ends of their edges leave the face complete: ${support}`, async () => {
        const names = WireCombinations.list().filter(([other, name]) => other === support && /patch.*hole/.test(name))
        assert.ok(names.length >= 4, String(names))
        for (const [index, [, name]] of names.entries()) {
            for (const distance of [1e-6, 1e-3]) {
                const { bytes, area } = WireCombinations.build(support, name, {
                    start: 0.4 + index,
                    placeVertex: displaceBy(distance, 7 * index + 1)
                })
                const measures = await measure(bytes, null)
                const message = `${name}, ${distance} mm: ${JSON.stringify({ area, measures })}`
                assert.ok(Math.abs(measures.area - area) < 0.02 * area, message)
                assert.ok(measures.folded < 1e-3 * area, message)
            }
        }
    })
}

test('a circle around a spline surface keeps its whole length when its vertex lies a little before its start', async () => {
    /**
     * Creates positions for vertices behind each other on circles around the Z axis.
     * @param {number} distance Distance in millimetres. A negative one leads backwards.
     * @returns {(point: number[]) => number[]} Writer for the position of the vertex at the end of an edge.
     */
    const turnBy =
        (distance) =>
        ([x, y, z]) => {
            const radius = Math.hypot(x, y)
            const angle = Math.atan2(y, x) + distance / radius
            return [radius * Math.cos(angle), radius * Math.sin(angle), z]
        }
    // Both circles of the band start at different angles. The seam from one start to the other circle divides that circle.
    for (const support of ['spline cylinder', 'spline cone', 'spline sphere']) {
        for (const distance of [-1e-6, -1e-5, -1e-3, 1e-3]) {
            for (const start of [-2.5, -0.7, 2.9]) {
                const { bytes, area, border } = WireCombinations.build(support, 'band with shifted edges', {
                    start,
                    placeVertex: turnBy(distance)
                })
                const measures = await measure(bytes, null)
                const message = `${support}, ${distance} mm, ${start}: ${JSON.stringify({ area, border, measures })}`
                assert.ok(Math.abs(measures.area - area) < 0.02 * area, message)
                assert.ok(Math.abs(measures.border - border) < 0.02 * border, message)
                assert.ok(measures.folded < 1e-3 * area, message)
            }
        }
    }
})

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

test('a wire keeps its inner side when connections between its edges run backwards', () => {
    const corners = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    /**
     * Writes a square whose sides end a little behind its corners and return from there.
     * @param {number} first Smallest coordinate.
     * @param {number} last Largest coordinate.
     * @param {number} length Length of the way back.
     * @param {number} lean Deviation of the way back from the side before it, as a share of its length.
     * @returns {number[][]} Counterclockwise polygon.
     */
    const writeSquare = (first, last, length, lean) =>
        corners.flatMap((corner, index) => {
            const [x, y] = corner.map((value, axis) => value - corners.at(index - 1)[axis])
            const [u, v] = corner.map((value) => first + value * (last - first))
            return [
                [u + length * x, v + length * y],
                [u - length * lean * y, v + length * lean * x]
            ]
        })
    const lines = Array.from({ length: 12 }, (_, index) => index / 10 - 0.05)
    const points = lines.flatMap((u) => lines.map((v) => [u, v]))
    for (const length of [1e-8, 1e-5, 1e-3]) {
        for (const lean of [-1e-3, 0, 1e-3]) {
            const wires = [writeSquare(0, 1, length, lean), writeSquare(0.3, 0.7, length, lean).toReversed()]
            const classify = createMeshClassifier(wires, [1e-9, 1e-9], [0, 1], [0, 1])
            for (const [u, v] of points) {
                const isInside = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) < 0.5
                const isInHole = Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)) < 0.2
                assert.equal(classify([u, v]), isInside && !isInHole ? 0 : 1, JSON.stringify({ length, lean, u, v }))
            }
        }
    }
})

test('the direction of a polygon does not depend on rounding errors', () => {
    const square = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    const [first, second, third, fourth] = square
    const middle = [0.5, 0.5]
    /** @type {[string, number[][], number][]} */
    const cases = [
        ['square', square, 1],
        ['strip along a diagonal', [first, third, [1 - 1e-6, 1], [0, 1e-6]], 1],
        ['symmetrical crossing', [first, third, second, fourth], 0],
        ['crossing with a node at the center', [first, middle, third, second, middle, fourth], 0],
        ['two diagonals and back', [first, [0.25, 0.25], middle, second, [0.75, 0.24999999999999997], middle], 0],
        ['line and back', [first, [0.3, 0.1], [0.9, 0.3], [0.3, 0.1]], 0],
        ['single point', [middle, middle, middle], 0]
    ]
    for (const [name, polygon, direction] of cases) {
        for (const [scale, offset] of [
            [1, 0],
            [0.7, 1 / 3],
            [1e-3, 10],
            [900, -7]
        ]) {
            const placed = polygon.map((point) => point.map((value) => value * scale + offset))
            const message = JSON.stringify({ name, scale, offset })
            // A direction without sign can be the negative zero.
            assert.equal(Math.abs(PlanarGeometry.resolveDirection(placed) - direction), 0, message)
            assert.equal(Math.abs(PlanarGeometry.resolveDirection(placed.toReversed()) + direction), 0, message)
        }
    }
})
