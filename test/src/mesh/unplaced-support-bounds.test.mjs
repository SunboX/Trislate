import assert from 'node:assert/strict'
import test from 'node:test'

import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'

/**
 * Imports an exchange without sampling faces and returns the transferred meshing faces.
 * @param {Uint8Array} bytes STEP exchange.
 * @param {object|null} params Import parameters.
 * @returns {Promise<object[]>} Faces of every captured mesh job.
 */
async function captureFaces(bytes, params) {
    const faces = []
    await ReadStepFile(bytes, params, {
        parallelMesh: {
            /**
             * Captures transferred meshing inputs without sampling the faces.
             * @param {object[]} jobs Mesh jobs of the import.
             * @returns {Promise<object[]>} Jobs without meshes.
             */
            async runMeshJobs(jobs) {
                faces.push(...jobs.flatMap((job) => job.faces))
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    return faces
}

/**
 * Describes the surface a face is bounded on, as the bounds module does.
 * @param {object} face Transferred face.
 * @returns {object|null} Surface descriptor.
 */
function describe(face) {
    return AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
}

/**
 * Builds a rigid occurrence placement from a turn about Z and a translation.
 * @param {number} angle Turn in radians.
 * @param {number[]} translation Translation in working units.
 * @returns {number[][]} Row-major 4x4 matrix.
 */
function placement(angle, translation) {
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)
    return [
        [cosine, -sine, 0, translation[0]],
        [sine, cosine, 0, translation[1]],
        [0, 0, 1, translation[2]],
        [0, 0, 0, 1]
    ]
}

const PLACEMENTS = [
    undefined,
    placement(0.37, [7, -3, 2]),
    [
        [0, 0, 1, -0.25],
        [1, 0, 0, 13],
        [0, 1, 0, 0.0037]
    ].concat([[0, 0, 0, 1]]),
    placement(-2.9, [-1e3, 2e3, 17.31])
]

/**
 * Compares bounds computed one placement at a time without a cache against bounds computed
 * for all placements inside one preparation, where later placements reuse the unplaced support.
 * @param {object[]} faces Transferred faces.
 * @param {number} scale Source-to-working length factor.
 * @returns {void}
 */
function assertPlacementsReuseUnplacedSupport(faces, scale) {
    /**
     * Creates the preparation options of one bounds computation.
     * @returns {object} Fresh options object.
     */
    const createOptions = () => ({ workingLengthScale: scale, modelPrecision: 1e-7, pcurveBoundingFaces: faces })
    for (const subset of [faces, ...faces.map((face) => [face])]) {
        const expected = PLACEMENTS.map((matrix) => WorkingSurfaceBounds.resolveBounds(subset, scale, matrix, createOptions()))
        const options = createOptions()
        const actual = WorkingSurfaceBounds.withBoundsCache(options, () =>
            PLACEMENTS.map((matrix) => WorkingSurfaceBounds.resolveBounds(subset, scale, matrix, options))
        )
        assert.deepStrictEqual(actual, expected)
    }
}

test('B-spline support points are reused across placements with identical bounds', async () => {
    const faces = await captureFaces(buildSplitPeriodicBsplineBandFixture({ railSplits: [[1, 3], [2]], quarterTurns: [1, 3] }), null)
    assert.ok(faces.some((face) => describe(face)?.type === 'bspline_surface'))
    for (const scale of [1, 1 / 25.4]) {
        assertPlacementsReuseUnplacedSupport(faces, scale)
    }
})

test('revolution grids are reused across placements with identical bounds', async () => {
    for (const linearUnit of ['millimeter', 'inch']) {
        const faces = await captureFaces(buildCircularRevolutionTrimFixture({ rotated: true }), { linearUnit })
        const revolutions = faces.filter((face) => {
            const surface = describe(face)
            return surface?.sourceSurfaceOfRevolution || surface?.type === 'surface_of_revolution'
        })
        assert.ok(revolutions.length > 0)
        const scale = linearUnit === 'millimeter' ? 1 : 1 / 25.4
        const box = WorkingSurfaceBounds.resolveBounds(revolutions, scale, undefined, { workingLengthScale: scale })
        assert.ok(box, 'the revolution faces take the grid support path')
        assertPlacementsReuseUnplacedSupport(revolutions, scale)
    }
})
