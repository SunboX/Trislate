import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Checks the full serialized import, including face ranges, unused nodes, normals, winding and hierarchy.
 * @param {Uint8Array} bytes Generated shell with one or more faces.
 * @param {object|null} parameters Output units and tessellation settings, or null for defaults.
 * @param {number} faceCount Number of faces expected after transfer.
 * @param {boolean} [cloneJobs=false] Also pass jobs and results across structured-clone boundaries.
 * @returns {Promise<import('../../../src/api/types.mjs').ImportMesh>} Checked mesh for further geometric assertions.
 */
export async function compareSplineShell(bytes, parameters, faceCount, cloneJobs = false) {
    const expected = (await reference).ReadStepFile(bytes, parameters)
    assert.equal(expected.success, true)
    assert.equal(expected.meshes.length, 1)
    assert.equal(expected.meshes[0].brep_faces.length, faceCount)
    const actual = await ReadStepFile(bytes, parameters)
    assert.equal(actual.success, true)
    if (!isDeepStrictEqual(actual, expected)) {
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
        assert.fail(JSON.stringify({ parameters, comparison }))
    }
    const [mesh] = actual.meshes
    for (const { first, last } of mesh.brep_faces) {
        assert.ok(last >= first, 'Each generated face must produce triangles')
    }
    if (cloneJobs) {
        let processed = 0
        const parallel = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /**
                 * Copies the inputs and outputs of each independent mesh job as a worker would.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Transferred shell occurrences.
                 * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Importer's sampling callback.
                 * @returns {Promise<object[]>} Completed jobs in input order.
                 */
                async runMeshJobs(jobs, run) {
                    processed += jobs.length
                    return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
        })
        assert.ok(processed > 0)
        assert.deepEqual(parallel, expected)
    }
    return mesh
}
