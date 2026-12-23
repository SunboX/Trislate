import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { loadFixtureBytes } from './fixture-loader.mjs'
import { extractPublicFace } from './reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Imports complete models, then selects every placed occurrence of the requested source faces.
 * Private mesh markers follow hierarchy serialization, whose public order can differ from job order.
 * @param {string} fixturePath Repo-owned STEP model.
 * @param {number[]} faceIds Source topology faces to inspect.
 * @param {object|null} [parameters=null] Shared reference/public import parameters.
 * @param {function(Uint8Array, object|null):Uint8Array} [prepareReferenceInput] Optional equivalent STEP definition for the reference oracle.
 * @returns {Promise<Map<number, object[]>>} Placed public source/reference face occurrences and preparation data.
 */
export async function importSelectedReferenceRenderedFaces(fixturePath, faceIds, parameters = null, prepareReferenceInput) {
    const bytes = await loadFixtureBytes(fixturePath)
    const jobsByOrder = new Map()
    const actual = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Carries test-only source identity through the ordinary complete-model serializer. */
            async runMeshJobs(jobs, runJob) {
                return Promise.all(
                    jobs.map(async (job) => {
                        jobsByOrder.set(job.order, job)
                        const result = await runJob(job)
                        if (result.mesh) {
                            result.mesh.testSourceJobOrder = job.order
                            result.mesh.testSourceFaceIds = job.faces.map((face) => face.id)
                        }
                        return result
                    })
                )
            }
        }
    })
    const expected = (await referencePromise).ReadStepFile(prepareReferenceInput ? prepareReferenceInput(bytes, parameters) : bytes, parameters)
    assert.equal(actual.success, true)
    assert.equal(expected.success, true)
    assert.deepEqual(actual.root, expected.root)
    assert.equal(actual.meshes.length, expected.meshes.length)
    const faces = new Map()
    for (const [meshIndex, mesh] of actual.meshes.entries()) {
        const job = jobsByOrder.get(mesh.testSourceJobOrder)
        for (const [faceIndex, id] of mesh.testSourceFaceIds.entries()) {
            if (!faceIds.includes(id)) continue
            const instances = faces.get(id) ?? []
            instances.push({
                face: job.faces[faceIndex],
                settings: {
                    ...job.options.meshingSettings,
                    supportTransform: job.options.matrix,
                    workingSurfaceTransform:
                        job.options.meshingSettings.triangulationWorkingLocation ??
                        job.options.meshingSettings.occurrenceWorkingSurfaceTransform
                },
                actual: extractPublicFace(mesh, faceIndex),
                expected: extractPublicFace(expected.meshes[meshIndex], faceIndex)
            })
            faces.set(id, instances)
        }
    }
    assert.deepEqual(
        [...faces.keys()].sort((a, b) => a - b),
        faceIds.slice().sort((a, b) => a - b)
    )
    return faces
}
