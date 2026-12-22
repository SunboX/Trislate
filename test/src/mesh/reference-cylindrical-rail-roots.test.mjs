import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { PeriodicCircleSeam } from '../../../src/mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('contractible holes on a cylinder retain their shared physical intersection graph', async () => {
    const bytes = buildSeparateCircularCylinderFixture({
        coneContinuation: true,
        rotated: true,
        holes: [{ startAngle: 0.7, endAngle: 1.2, splineRails: true }]
    })
    const [referenceBuild, diagnostic] = await Promise.all([
        require(path.resolve(REFERENCE_MODULE))({ print: () => {}, printErr: () => {} }),
        require(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })
    ])
    const parameters = { linearUnit: 'centimeter' }
    const expected = referenceBuild.ReadStepFile(bytes, parameters)
    const faces = []
    const actual = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /**
             * Captures each face on the shared edge before the mesh worker applies its shell-wide split.
             * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Face mesh jobs with their transferred topology.
             * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes one mesh job.
             * @returns {Promise<object[]>} Completed jobs in dispatch order.
             */
            async runMeshJobs(jobs, run) {
                const copies = structuredClone(jobs)
                for (const job of copies) {
                    faces.push(...job.faces)
                }
                return Promise.all(copies.map(run))
            }
        }
    })
    const cylinder = faces.find((face) => face.surface.type === 'CYLINDRICAL_SURFACE')
    assert.ok(cylinder)
    const topology = diagnostic.TraceStepTopology(bytes, { ...parameters, faceIds: [cylinder.id] })
    assert.ok(topology.success)
    assert.equal(topology.faces.length, 1)
    const referenceWires = topology.faces[0].wires
    assert.equal(referenceWires.length, 2)
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
    const shared = [...owners.values()].find((incidences) =>
        incidences.some((owner) => owner.faceId === cylinder.id) &&
        incidences.some((owner) => owner.faceId !== cylinder.id) &&
        incidences[0].edge.curveType === 'CIRCLE'
    )
    assert.ok(shared)
    const edge = shared[0].edge
    // This job still owns the source rail. The completed face contains two separate 3D curves
    // for that rail; the mesher must apply the same cut once across both incident supports.
    const children = referenceWires.flatMap((wire) => wire.edges).filter((item) => item.sourceId === edge.id)
        .sort((left, right) => left.firstParameter - right.firstParameter)
    assert.equal(children.length, 2)
    assert.notEqual(children[0].edgeIndex, children[1].edgeIndex)
    assert.equal(children[0].lastParameter, children[1].firstParameter)
    const settings = { lengthUnitScale: 10, edgeOwnerSamplingInputs: owners }
    const schedule = PeriodicCircleSeam.resolveMissingSeamCuts(edge, AnalyticGeometry.describeCurve(edge.curve), settings, { includeStages: true })
    assert.deepEqual(schedule.cuts, [children[0].lastParameter])
    assert.deepEqual(schedule.stages.map((stage) => stage.faceId), shared.map((owner) => owner.faceId))
    assert.deepStrictEqual(actual, expected)
})
