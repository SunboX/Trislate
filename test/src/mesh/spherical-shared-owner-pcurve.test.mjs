import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { SphericalWirePcurves } from '../../../src/mesh/sampler/sphere/patches/wire-pcurves.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const outputOptions = [
    { linearUnit: 'foot', linearDeflection: 0.00019 },
    { linearUnit: 'meter', linearDeflection: 0.00019 * 0.3048 }
]

/**
 * Checks the transferred pcurves on each spherical incidence in a cloned job.
 * @param {object[]} jobs Worker jobs containing transferred owner records.
 * @param {object} reference Diagnostic topology for the same document.
 * @param {Set<number>} degrees Receives each observed pcurve degree.
 * @returns {number} Count of distinct shared circular edges.
 */
function checkStoredCircleCurves(jobs, reference, degrees) {
    const checked = new Set()
    for (const job of jobs) {
        const settings = job.options.meshingSettings
        for (const owners of settings.edgeOwnerSamplingInputs.values()) {
            const owner = owners.find((entry) => entry.surface.type === 'sphere' && entry.edge.curveType === 'CIRCLE')
            if (!owner || !owners.some((entry) => entry.surface.type === 'cylinder') || checked.has(owner.edge)) {
                continue
            }
            checked.add(owner.edge)
            const expectedFace = reference.faces.find((face) => face.sourceId === owner.faceId)
            const expected = expectedFace.wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === owner.edge.id)
            assert.ok(expected.pcurveBspline)
            assert.ok(owner.edge.transferredOwnerPcurve)
            const faceSettings = resolveFaceRepairSettings(owner, settings)
            const evaluator = SphericalWirePcurves.resolveWireOwnerPcurve(owner, faceSettings)
            const actual = evaluator.surfacePcurve
            degrees.add(actual.degree)
            assert.equal(actual.degree, expected.pcurveBspline.degree)
            assert.deepEqual(actual.controlPoints.map((point) => point.slice(0, 2)), expected.pcurveBspline.controlPoints)
            const knots = expected.pcurveBspline.knots.flatMap((knot, index) => Array(expected.pcurveBspline.multiplicities[index]).fill(knot))
            assert.deepEqual(actual.knotVector, knots)
            for (const { parameter, uv } of expected.pcurveSamples) {
                assert.deepEqual(evaluator(parameter), uv)
            }
            // Each read materializes an independent 2D curve, including its mutable control points.
            const before = actual.controlPoints[0][0]
            actual.controlPoints[0][0] = before + 1
            assert.equal(SphericalWirePcurves.resolveWireOwnerPcurve(owner, faceSettings).surfacePcurve.controlPoints[0][0], before)
        }
    }
    return checked.size
}

test('adjacent cylinders retain every spherical circle coefficient when an arc is subdivided', async () => {
    const referenceBuild = await require(path.resolve(REFERENCE_MODULE))({ print: () => {}, printErr: () => {} })
    const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {},
        printErr: () => {}
    })
    const degrees = new Set()
    for (const splitArc of [false, true]) {
        const source = new TextDecoder().decode(buildSharedSphereCylinderFixture({ splitArc, firstAngle: 0.37 }))
        const faceIds = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((item) => Number(item[1]))
        const bytes = buildStepFaceSubsetFixture(source, faceIds, {}, { lengthUnit: 'inch', lengthPrecision: 0.012 })
        for (const units of outputOptions) {
            const parameters = { linearDeflectionType: 'absolute_value', angularDeflection: 0.8, ...units }
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            const reference = diagnostic.TraceStepTopology(bytes, { linearUnit: units.linearUnit, faceIds })
            assert.equal(reference.success, true)
            let checked = 0
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Checks transferred owners before dispatch and runs the complete jobs.
                     * @param {object[]} jobs Pending worker inputs.
                     * @param {(job: object) => Promise<object>} run Worker implementation.
                     * @returns {Promise<object[]>} Completed jobs.
                     */
                    async runMeshJobs(jobs, run) {
                        const copies = structuredClone(jobs)
                        checked += checkStoredCircleCurves(copies, reference, degrees)
                        return Promise.all(copies.map(run))
                    }
                }
            })
            assert.equal(checked, splitArc ? 4 : 3)
            assert.deepEqual(actual, expected)
        }
    }
    assert.deepEqual([...degrees].sort(), [1, 3])
})
