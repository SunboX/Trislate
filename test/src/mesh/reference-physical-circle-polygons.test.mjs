import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { SphericalCircleOwnerCuts } from '../../../src/mesh/sampler/sphere/patches/boundaries/periodic-seams.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Reads the curve polygon and raw cylinder pcurve used by real structured-cloned mesh jobs. */
async function captureSharedPolygons(bytes, parameters) {
    const captured = {}
    await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Runs the real cylinder frontier using serialized settings and topology. */
            async runMeshJobs(jobs, run) {
                const job = structuredClone(jobs[0])
                const settings = job.options.meshingSettings
                const incidence = [...settings.edgeOwnerSamplingInputs.values()].find(
                    (owners) =>
                        owners.some((owner) => owner.surface.type === 'sphere') && owners.some((owner) => owner.surface.type === 'cylinder')
                )
                const edgeId = incidence[0].edge.id
                Object.freeze(settings.edgePointOverrides.get(edgeId).points)
                captured.owners = incidence
                captured.settings = settings
                const cylinder = incidence.find((owner) => owner.surface.type === 'cylinder')
                const previous = process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER
                const log = console.error
                try {
                    process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER = String(cylinder.faceId)
                    // The existing frontier trace exposes the final stored pcurve of each child.
                    console.error = (label, payload) => {
                        if (label === 'TRACE_PERIODIC_CYLINDER_FRONTIER') {
                            const { pieces } = JSON.parse(payload)
                            captured.cylinder = pieces.filter((piece) => piece.edge?.id === cylinder.edge.id)
                        }
                    }
                    return [await run(job)]
                } finally {
                    console.error = log
                    if (previous === undefined) delete process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER
                    else process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER = previous
                }
            }
        }
    })
    return captured
}

test('edge discretization shares every physical circle polygon and gives each incident face its own UVs', async () => {
    const messages = []
    /** Records the raw 2D curve evaluations before Delaunay's range normalization. */
    function capture(line) {
        if (line.startsWith('TARGET_FINAL_UV|')) messages.push(line)
    }
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print: capture,
        printErr: capture
    })
    for (const first of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            faceSameSense: true,
            sphericalCap: { axis: first ? [0.57, 0.13, 0.81] : [0.93, 0.12, 0.32], first }
        })
        const parameters = {
            linearUnit: first ? 'centimeter' : 'millimeter',
            linearDeflectionType: 'absolute_value',
            linearDeflection: first ? 0.003 : 0.03,
            angularDeflection: 1
        }
        const { owners, settings, cylinder } = await captureSharedPolygons(bytes, parameters)
        const sphere = owners.find((entry) => entry.surface.type === 'sphere')
        const id = sphere.edge.id
        messages.length = 0
        const { trace } = reference.ReadStepFileWithTrace(bytes, parameters, {
            edgeIds: [id],
            faceIds: owners.map((owner) => owner.faceId),
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            traceOnly: true
        })
        const edge = trace.edges.find((record) => record.edgeId === id)
        assert.ok(edge.sameParam && edge.sameRange)
        const spherePieces = SphericalCircleOwnerCuts.resolveOwnerPieces(sphere, id, settings)
        const orderedUv = []
        for (const line of messages) {
            const match = /^TARGET_FINAL_UV\|edge=(\d+)\|pcurve=(\d+)\|index=(\d+)\|parameter=([^|]+)\|uv=(.*)$/.exec(line)
            if (!match || Number(match[1]) !== id) continue
            const owner = (orderedUv[Number(match[2])] ??= [])
            if (Number(match[3]) === 0) owner.push([])
            owner.at(-1).push({ parameter: Number(match[4]), uv: match[5].split(',').map(Number) })
        }
        for (const owner of owners) {
            const face = trace.faces.find((record) => record.faceId === owner.faceId)
            const polygons = face.edgePolygons.filter((polygon) => polygon.edgeId === id)
            const shared = EdgePointAccess.resolveEdgePointOverride(owner.edge, settings).computedSplitSampleChains
            assert.equal(shared.length, polygons.length)
            assert.ok(shared.length > 1)
            for (const samples of shared) {
                const parameters = samples.map((sample) => sample.parameter)
                const polygon = polygons.find(
                    (entry) => entry.parameters[0] === parameters[0] && entry.parameters.at(-1) === parameters.at(-1)
                )
                assert.deepEqual(parameters, polygon.parameters)
                assert.deepEqual(
                    samples.map((sample) => WorkingPoint.read(sample.position, settings.lengthUnitScale)),
                    polygon.nodes.map((node) => face.points[node])
                )
                const rawUv = orderedUv[edge.faceIds.indexOf(owner.faceId)].find(
                    (entry) => entry[0].parameter === parameters[0] && entry.at(-1).parameter === parameters.at(-1)
                )
                assert.deepEqual(
                    rawUv.map((record) => record.parameter),
                    parameters
                )
                const piece =
                    owner === sphere
                        ? spherePieces.find(({ domain }) => domain[0] === parameters[0] && domain[1] === parameters.at(-1))
                        : cylinder.find(
                              ({ samples }) => samples[0].parameter === parameters[0] && samples.at(-1).parameter === parameters.at(-1)
                          )
                const actual =
                    owner === sphere
                        ? parameters.map(piece.evaluator)
                        : piece.samples.map((sample) =>
                              StraightPcurve.evaluateSurfaceCurve(sample.pcurve.workingUnitPcurve ?? sample.pcurve, sample.parameter)
                          )
                const expected = rawUv.map((record) => record.uv)
                assert.deepEqual(actual, expected)
            }
        }
    }
})
