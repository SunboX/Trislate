import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Collects the physical latitude segments from triangle boundaries, ignoring each face's local numbering.
 * @param {ReturnType<typeof extractPublicFace>} face One band of the joined torus.
 * @param {number} height Z coordinate of the common latitude in output units.
 * @returns {number[][]} Sorted pairs of endpoint angles in radians, increasing within each pair.
 */
function latitudeSegments(face, height) {
    const segments = []
    const { indices, positions } = face
    for (let first = 0; first < indices.length; first += 3) {
        for (let corner = 0; corner < 3; corner++) {
            const a = positions[indices[first + corner]]
            const b = positions[indices[first + ((corner + 1) % 3)]]
            if (Math.abs(a[2] - height) < 1e-10 && Math.abs(b[2] - height) < 1e-10) {
                const from = Math.atan2(a[1], a[0])
                const to = Math.atan2(b[1], b[0])
                segments.push([Math.min(from, to), Math.max(from, to)])
            }
        }
    }
    return segments.sort(([a, b], [c, d]) => a - c || b - d)
}

for (const geometry of [
    { earlierSharedFacePhase: 1.75 },
    { laterSharedFacePhase: 1.75 },
    { laterSharedFacePhase: 1.3, reverseUpperCurve: true }
]) {
    test(`joined torus bands share physical circle intervals across worker transfers ${JSON.stringify(geometry)}`, async () => {
        const reference = await referencePromise
        const seam = 0.73
        const upper = 0.5
        const minor = 1
        const phase = geometry.earlierSharedFacePhase ?? geometry.laterSharedFacePhase
        const bytes = buildPeriodicNotchedTorusFixture({ ...geometry, seam, upper, minor })
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            let transferredFaces = 0
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Copies the input topology and the resulting mesh across independent clone boundaries.
                     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs for the connected shell.
                     * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Normal mesh builder.
                     * @returns {Promise<object[]>} Transferred job results in input order.
                     */
                    async runMeshJobs(jobs, run) {
                        return Promise.all(
                            jobs.map(async (job) => {
                                const copy = structuredClone(job)
                                transferredFaces += copy.faces.length
                                return structuredClone(await run(copy))
                            })
                        )
                    }
                }
            })
            assert.ok(actual.success && expected.success)
            assert.equal(transferredFaces, 2)
            assert.equal(actual.meshes.length, 1)
            assert.equal(actual.meshes[0].brep_faces.length, 2)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))

            const height = (minor * Math.sin(upper)) / (parameters ? 25.4 : 1)
            const intervals = latitudeSegments(extractPublicFace(actual.meshes[0], 0), height)
            assert.deepEqual(latitudeSegments(extractPublicFace(actual.meshes[0], 1), height), intervals)
            // Both seam cuts must survive even when the adjacent face is transferred first.
            for (const cut of [seam, phase]) {
                assert.equal(intervals.flat().filter((angle) => Math.abs(angle - cut) < 1e-10).length, 2)
            }
            const sweep = intervals.reduce((sum, [a, b]) => sum + Math.min(b - a, 2 * Math.PI - (b - a)), 0)
            assert.ok(Math.abs(sweep - 2 * Math.PI) < 1e-10)
        }
    })
}
