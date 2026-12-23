import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { PlanarEdgeAmplification } from '../../../src/mesh/sampler/planar/edge-amplification.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildParametricAnnulusFixture } from '../helpers/parametric-annulus-fixture.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceReady = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

for (const variation of [
    { radius: 3.7, gap: 0.008029, phase: 0.13, rotated: false, uScale: 0.7, vScale: 1.3 },
    { radius: 8.3, gap: 0.018011, phase: 0.47, rotated: true, uScale: 1.7, vScale: 0.3, faceSameSense: false }
]) {
    for (const linearUnit of ['millimeter', 'meter']) {
        test(`shared parametric/plane edges match reference amplification ${JSON.stringify({ ...variation, linearUnit })}`, async () => {
            const bytes = buildParametricAnnulusFixture(variation)
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: variation.radius * 0.02 * (linearUnit === 'meter' ? 0.001 : 1),
                angularDeflection: 1
            }
            const expected = (await referenceReady).ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [12, 112],
                recordOriginalMeshingPass: true,
                traceOnly: true,
                recordSurfaceNodeReplay: false,
                recordFrontierNodeReplay: false,
                recordControlNodeDecisions: false,
                recordControlIterationReplay: false,
                recordControlIterationTriangulations: false
            })
            assert.equal(expected.success, true)
            const reference = expected.trace.faces.find((face) => face.faceId === 12)
            const captures = []
            await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Reads the shared polygons after the ordinary bounds/transfer phase has completed.
                     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Independent jobs with prepared owner settings.
                     * @returns {Promise<object[]>} Empty mesh results preserving job order after inspection.
                     */
                    async runMeshJobs(jobs) {
                        for (const job of jobs) {
                            const face = job.faces.find((candidate) => candidate.id === 12)
                            if (!face) {
                                continue
                            }
                            const settings = job.options.meshingSettings
                            const before = structuredClone([
                                job.faces,
                                settings.edgeOwnerSamplingInputs,
                                settings.edgeToleranceById,
                                settings.vertexToleranceById,
                                settings.faceShapeToleranceById
                            ])
                            for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                                captures.push({
                                    edgeId: edge.id,
                                    scale: settings.lengthUnitScale,
                                    polygon: PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
                                })
                            }
                            assert.deepEqual(
                                [
                                    job.faces,
                                    settings.edgeOwnerSamplingInputs,
                                    settings.edgeToleranceById,
                                    settings.vertexToleranceById,
                                    settings.faceShapeToleranceById
                                ],
                                before,
                                'Inspecting MeshRepair intersections must preserve retained transfer curves, ranges and tolerances'
                            )
                        }
                        return jobs.map((job) => ({
                            nodeId: job.nodeId,
                            nodeOrder: job.nodeOrder,
                            groupOrder: job.groupOrder,
                            order: job.order,
                            mesh: null
                        }))
                    }
                }
            })
            assert.equal(captures.length, 2)
            for (const { edgeId, scale, polygon } of captures) {
                const referenceBuild = reference.edgePolygons.find((edge) => edge.edgeId === edgeId)
                assert.ok(polygon)
                assert.deepEqual(polygon.parameters, referenceBuild.parameters)
                assert.equal(polygon.workingLinearDeflection, referenceBuild.deflection)
                assert.equal(polygon.deflection, referenceBuild.deflection / scale)
            }
        })
    }
}

/**
 * Imports with an external deadline so a geometry/meshing phase regression cannot stall the suite.
 * @param {Uint8Array} bytes Generated STEP document.
 * @param {object} parameters Public import settings.
 * @param {boolean} [cloneJobs=false] Whether to send independent mesh job copies.
 * @param {number|null} [sourceFaceId=null] Optional single source face for the cloned job.
 * @returns {Promise<object>} Public result, rejecting on worker error or timeout.
 */
async function readInWorker(bytes, parameters, cloneJobs = false, sourceFaceId = null) {
    const worker = new Worker(new URL('../helpers/step-import-worker.mjs', import.meta.url), {
        workerData: { bytes, parameters, cloneJobs, sourceFaceId },
        resourceLimits: { maxOldGenerationSizeMb: 1024 }
    })
    let timer
    try {
        return await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Shared-polygon import exceeded its external deadline')), 90000)
            worker.once('message', resolve)
            worker.once('error', reject)
            worker.once('exit', (code) => {
                if (code !== 0) {
                    reject(new Error(`Shared-polygon worker exited with ${code}`))
                }
            })
        })
    } finally {
        clearTimeout(timer)
        await worker.terminate()
    }
}

for (const linearUnit of ['millimeter', 'meter']) {
    test(`reference shared polygons also retain an unamplified edge-discretization result in ${linearUnit}`, async () => {
        const bytes = buildParametricAnnulusFixture({ radius: 1.9, gap: 0.004123, phase: 1.1, rotated: true, uScale: 0.37, vScale: 2.9 })
        const parameters = {
            linearUnit,
            linearDeflectionType: 'absolute_value',
            linearDeflection: 1.9 * 0.02 * (linearUnit === 'meter' ? 0.001 : 1),
            angularDeflection: 1
        }
        const referenceBuild = await referenceReady
        const trace = referenceBuild.ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [12, 112],
            recordOriginalMeshingPass: true,
            traceOnly: true
        })
        assert.equal(trace.success, true)
        // The final polygons retain the original sampling parameters because mesh repair
        // must preserve this valid wire instead of forcing every narrow annulus to refine.
        for (const edge of trace.trace.faces.find((face) => face.faceId === 12).edgePolygons) {
            assert.deepEqual(edge.parameters, trace.trace.edges.find((record) => record.edgeId === edge.edgeId).finalParameters)
        }
        const baseline = await require(REFERENCE_MODULE)()
        const expected = baseline.ReadStepFile(bytes, parameters)
        const actual = await readInWorker(bytes, parameters, true)
        assert.equal(compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true }).equal, true)
    })
}

test('finalized shared polygons preserve strict geometry and unused nodes across a scaled import', { timeout: 120000 }, async () => {
    const bytes = buildPeriodicBsplineInnerWiresFixture({ uvSwapped: true, reverseFace: true })
    const parameters = { linearUnit: 'meter' }
    const baseline = await require(REFERENCE_MODULE)()
    const expected = baseline.ReadStepFile(bytes, parameters)
    const actual = await readInWorker(bytes, parameters)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(
        comparison.equal,
        true,
        'Positions, normals, connectivity, triangle order and unused-node retention must match referenceBuild'
    )
})

test('shared parametric polygons survive independent cloned mesh jobs', { timeout: 120000 }, async () => {
    const bytes = buildParametricAnnulusFixture({ radius: 5.7, gap: 0.012369, phase: 0.41, rotated: true, uScale: 0.3, vScale: 1.7 })
    const parameters = { linearUnit: 'meter', linearDeflectionType: 'absolute_value', linearDeflection: 0.000114, angularDeflection: 1 }
    const baseline = await require(REFERENCE_MODULE)()
    const expected = baseline.ReadStepFile(bytes, parameters)
    const actual = await readInWorker(bytes, parameters, true)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true)
})

test('extrusion polygons shared with planar caps survive an isolated cloned job', { timeout: 120000 }, async () => {
    const baseline = await require(REFERENCE_MODULE)()
    for (const first of [true, false]) {
        const { bytes, faceId } = buildBsplineExtrusionWireFixture({ cap: { first, returnSegments: 3 }, rational: !first })
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 }
        const expected = baseline.ReadStepFile(bytes, parameters)
        const actual = await readInWorker(bytes, parameters, true, faceId)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes.length, 1)
        assert.equal(expected.meshes[0].brep_faces.length, 2)
        assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], Number(first)), {
            strictRender: true,
            exactAttributes: true
        })
    }
})
