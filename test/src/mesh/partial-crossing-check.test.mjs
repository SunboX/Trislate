import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { PlanarEdgeAmplification } from '../../../src/mesh/sampler/planar/edge-amplification.mjs'
import { MeshFaceChecker, UncrossedPlanarFace } from '../../../src/mesh/sampler/triangulation/mesh-face-checker.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'

const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.2, angularDeflection: 1 }

/**
 * Builds a square plate, a ring in its hole and a disk in the ring.
 * @param {number} width Width of the ring, whose outer radius is 10.
 * @param {boolean} [isSpline=false] Whether the ring lies on a flat spline surface instead of the plane.
 * @returns {Uint8Array} STEP file with three connected faces.
 */
function buildPlateWithRing(width, isSpline = false) {
    const file = new GeneratedStepFaces()
    const corners = [
        [-15, -15, 0],
        [15, -15, 0],
        [15, 15, 0],
        [-15, 15, 0]
    ]
    const outline = corners.map((corner, index) => file.line(corner, corners[(index + 1) % 4]))
    const [outer, inner] = [
        [10, 0],
        [10 - width, 0.4]
    ].map(([radius, angle]) => {
        const point = [radius * Math.cos(angle), radius * Math.sin(angle), 0]
        return [file.arc([0, 0, 0], radius, point, point)]
    })
    const [first, second, third, fourth] = corners.map((corner) => file.point(corner))
    const ring = isSpline
        ? file.add(
              `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${first},${fourth}),(${second},${third})),.UNSPECIFIED.,.F.,.F.,.F.,` +
                  '(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)'
          )
        : file.plane()
    file.face(file.plane(), [outline, GeneratedStepFaces.reverse(outer)])
    file.face(ring, [outer, GeneratedStepFaces.reverse(inner)])
    file.face(file.plane(), [inner])
    return file.bytes()
}

/**
 * Builds a prism on an outline of three lines and a spline that comes close to one of them.
 * @param {number} depth Height of the two poles that pull the spline down to the line at height 0.
 * @returns {Uint8Array} STEP file with two caps, three flat sides and one extruded side.
 */
function buildSplinePrism(depth) {
    const file = new GeneratedStepFaces()
    const corners = [
        [0, 0],
        [20, 0],
        [20, 8],
        [0, 8]
    ]
    const poles = [
        [20, 8],
        [14, 8],
        [12, depth],
        [8, depth],
        [6, 8],
        [0, 8]
    ]
    const [bottom, top] = [0, 5].map((height) =>
        corners.map((corner, index) => {
            const [start, end] = [corner, corners[(index + 1) % 4]].map((point) => [...point, height])
            return index === 2 ? file.edge(file.cubic(poles.map((pole) => [...pole, height])), start, end) : file.line(start, end)
        })
    )
    const columns = corners.map((corner) => file.line([...corner, 0], [...corner, 5]))
    file.face(file.plane(), [GeneratedStepFaces.reverse(bottom)], { sameSense: false })
    file.face(file.plane(file.placement([0, 0, 5])), [top])
    const extrusion = file.add(`VECTOR('',${file.direction([0, 0, 1])},1.)`)
    const sides = [
        file.plane(file.placement([0, 0, 0], [0, -1, 0])),
        file.plane(file.placement([20, 0, 0], [1, 0, 0], [0, 1, 0])),
        file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${file.cubic(poles.map((pole) => [...pole, 0]))},${extrusion})`),
        file.plane(file.placement([0, 0, 0], [-1, 0, 0], [0, 1, 0]))
    ]
    sides.forEach((side, index) => {
        file.face(side, [[bottom[index], columns[(index + 1) % 4], ...GeneratedStepFaces.reverse([columns[index], top[index]])]])
    })
    return file.bytes()
}

/**
 * Imports a file and checks its connected faces.
 * @param {Uint8Array} bytes STEP file.
 * @returns {Promise<{amplifications: (object|null)[], failures: boolean[], meshes: object[]}>} Amplification of each edge and result of
 *     each face in file order, and the meshes of the complete import.
 */
async function inspect(bytes) {
    const entries = transferFaces(bytes, parameters)
    const edges = entries.flatMap(({ face }) => face.bounds.flatMap((bound) => bound.edges))
    const [{ settings }] = entries
    return {
        amplifications: edges.map((edge) => PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)),
        failures: entries.map(({ face }) => PlanarEdgeAmplification.hasSharedEdgeAmplificationFailure(face, settings)),
        meshes: (await ReadStepFile(bytes, parameters)).meshes
    }
}

/** @type {[string, Uint8Array, boolean][]} */
const models = [
    ['wide ring', buildPlateWithRing(3), false],
    ['ring within the chords of a coarse circle', buildPlateWithRing(0.9), false],
    ['narrow ring', buildPlateWithRing(0.02), true],
    ['ring as wide as rounding errors', buildPlateWithRing(1e-5), true],
    ['wide ring on a spline surface', buildPlateWithRing(3, true), false],
    ['narrow ring on a spline surface', buildPlateWithRing(0.02, true), true],
    ['spline far from a line', buildSplinePrism(1), false],
    ['spline through a line', buildSplinePrism(-2), false]
]

for (const [name, bytes, isAmplified] of models) {
    test(`faces without a check leave the result of their neighbours unchanged: ${name}`, async (t) => {
        const proof = t.mock.method(UncrossedPlanarFace, 'isProven')
        const actual = await inspect(bytes)
        const results = new Set(proof.mock.calls.map(({ result }) => result))
        assert.ok(results.has(true))
        proof.mock.mockImplementation(() => false)
        assert.deepEqual(actual, await inspect(bytes))
        assert.equal(actual.amplifications.some(Boolean), isAmplified)
        assert.ok(actual.meshes[0].index.array.length > 0)
    })
}

test('a face needs a check only when it has no proof or belongs to a crossing', (t) => {
    const check = t.mock.method(MeshFaceChecker, 'collectIntersectingEdges')
    const counts = [3, 0.9, 0.02].map((width) => {
        const [{ face, settings }] = transferFaces(buildPlateWithRing(width), parameters)
        const before = check.mock.callCount()
        PlanarEdgeAmplification.resolveSharedEdgeAmplification(face.bounds[0].edges[0], settings)
        const count = check.mock.callCount() - before
        // The result covers all edges of the connected faces.
        PlanarEdgeAmplification.resolveSharedEdgeAmplification(face.bounds[1].edges[0], settings)
        assert.equal(check.mock.callCount(), before + count)
        return count
    })
    assert.deepEqual(counts.slice(0, 2), [0, 1])
    // The first crossing starts the rounds over all three faces.
    assert.ok(counts[2] > 3, String(counts[2]))
})
