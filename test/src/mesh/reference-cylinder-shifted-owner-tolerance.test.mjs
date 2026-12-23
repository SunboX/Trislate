import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolveCylinderOwnerTolerance } from '../../../src/mesh/sampler/cylinder/validated-face.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {}, printErr: () => {}
})
const publicReady = createRequire(import.meta.url)(REFERENCE_MODULE)()

test('shared cylindrical wires preserve reference mesh order across orientation and unit changes', async () => {
    const referenceBuild = await publicReady
    for (const options of [
        { firstAngle: 0.17 },
        { firstAngle: 0.17, splitArc: true },
        { firstAngle: -0.31 },
        { firstAngle: 0.43, splitArc: true }
    ]) {
        const bytes = buildSharedSphereCylinderFixture(options)
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), referenceBuild.ReadStepFile(bytes, parameters))
        }
    }
})

for (const descriptor of [
    { radius: 4.3, height: 2.8, angle: 1.1, startAngle: -0.31, meridianRadialOffset: 0.0004 },
    { radius: 2.7, height: 3.7, angle: 1.7, startAngle: -0.51, meridianRadialOffset: -0.0002, rotated: true },
    { radius: 6.7, height: 4.2, angle: 1.3, startAngle: 5.91, meridianRadialOffset: 0.0003, scale: 0.7 }
]) {
    test(`cylinder tolerance measures shifted stored coefficients ${JSON.stringify(descriptor)}`, async () => {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({ ...descriptor, taper: 0, directCylinder: true }))
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            let job
            assert.equal((await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    async runMeshJobs(jobs) {
                        job = jobs[0]
                        return jobs.map((entry) => ({ ...entry, mesh: null }))
                    }
                }
            })).success, true)
            const face = job.faces[0]
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const referenceBuild = await referenceReady
            const expected = referenceBuild.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [face.id], outputFaceIds: [1], recordOutputFaces: true, recordOriginalMeshingPass: true
            })
            assert.equal(expected.success, true)
            const publicResult = (await publicReady).ReadStepFile(bytes, parameters)
            assert.equal(publicResult.success, true)
            assert.deepEqual(expected.trace.outputFaces[0].points.flat(), publicResult.meshes[0].attributes.position.array)
            assert.deepEqual(expected.trace.outputFaces[0].triangles, publicResult.meshes[0].index.array)
            const settings = { ...job.options.meshingSettings, owningFace: face }
            const context = CylinderWirePcurveContext.buildContext(face, surface, settings)
            assert.ok(context)
            for (const entry of context.entries.filter((candidate) => candidate.edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')) {
                const reference = expected.trace.edges.find((candidate) => candidate.edgeId === entry.edge.id)
                assert.ok(reference)
                assert.deepEqual(entry.pcurve.controlPoints.map((point) => point.slice(0, 2)), reference.pcurvePoles)
                const actual = resolveCylinderOwnerTolerance(entry.edge, surface, settings) * context.workingUnitScale
                assert.equal(actual, reference.edgeTolerance, JSON.stringify({ parameters, edge: entry.edge.id, actual, referenceBuild: reference.edgeTolerance }))
            }
        }
    })
}

/** Captures independently mutable jobs at the public asynchronous runner boundary. */
async function captureExposedCylinderFace(bytes, params) {
    let job
    const result = await ReadStepFile(bytes, params, {
        parallelMesh: {
            async runMeshJobs(jobs) {
                job = structuredClone(jobs[0])
                return jobs.map((entry) => ({ ...entry, mesh: null }))
            }
        }
    })
    assert.equal(result.success, true)
    const face = job.faces[0]
    return { face, surface: AnalyticGeometry.describeSurface(face.surface.entity), settings: { ...job.options.meshingSettings, owningFace: face } }
}

test('reused external cylinder owners measure each current support against the original reference transfer', async () => {
    const diagnostic = await referenceReady
    const stock = await publicReady
    for (const [descriptor, parameters] of [
        [{ radius: 4.3, height: 2.8, startAngle: -0.31, angle: 1.1, meridianRadialOffset: 0.0004 }, null],
        [{ radius: 2.7, height: 3.7, startAngle: -0.51, angle: 1.7, meridianRadialOffset: -0.0002, rotated: true }, { linearUnit: 'inch' }]
    ]) {
        const bytesFor = (radius) => new TextEncoder().encode(
            buildLineRevolutionTrimFixture({ ...descriptor, directCylinder: true, taper: 0, cylinderRadius: radius })
        )
        const { face, surface, settings } = await captureExposedCylinderFace(bytesFor(descriptor.radius), parameters)
        const scale = settings.workingLengthScale ?? settings.lengthUnitScale ?? 1
        const edges = face.bounds.flatMap((bound) => bound.edges).filter((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
        assert.equal(edges.length, 2)
        for (const radius of [descriptor.radius, descriptor.radius * 1.1, descriptor.radius * 0.96, descriptor.radius]) {
            surface.radius = radius
            const bytes = bytesFor(radius)
            const reference = diagnostic.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [face.id], outputFaceIds: [1], recordOutputFaces: true, recordOriginalMeshingPass: true
            })
            assert.equal(reference.success, true)
            const referenceBuild = stock.ReadStepFile(bytes, parameters)
            assert.deepEqual(reference.trace.outputFaces[0].points.flat(), referenceBuild.meshes[0].attributes.position.array)
            assert.deepEqual(reference.trace.outputFaces[0].triangles, referenceBuild.meshes[0].index.array)
            for (const edge of edges) {
                const ref = reference.trace.edges.find((entry) => entry.edgeId === edge.id)
                assert.ok(ref)
                assert.equal(resolveCylinderOwnerTolerance(edge, surface, settings), ref.edgeTolerance / scale)
            }
        }
    }
})

test('exposed pcurve poles, changes to the physical interval and traced wire visits remain live', async (t) => {
    const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({
        radius: 4.3, height: 2.8, angle: 1.1, startAngle: -0.31, meridianRadialOffset: 0.0004, taper: 0, directCylinder: true
    }))
    const { face, surface, settings } = await captureExposedCylinderFace(bytes, null)
    const original = CylinderWirePcurveContext.buildContext(face, surface, settings)
    const entry = original.entries.find(({ edge }) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    const { edge } = entry
    const distance = () => resolveCylinderOwnerTolerance(edge, surface, settings)
    const freshDistance = () => {
        const copy = structuredClone({ edge, surface, settings })
        return resolveCylinderOwnerTolerance(copy.edge, copy.surface, copy.settings)
    }
    const first = distance()
    const range = edge.transferredParameterRange
    edge.transferredParameterRange = [0.03, 0.28]
    assert.notEqual(freshDistance(), first)
    assert.equal(distance(), freshDistance())
    edge.transferredParameterRange = range

    const pcurve = structuredClone(entry.pcurve)
    edge.composedCylinderPcurve = { sourceCurve: edge.curve, surface, scale: 1, domain: entry.domain.slice(), pcurve }
    assert.equal(distance(), first)
    pcurve.controlPoints[1][1] += 0.31
    assert.notEqual(freshDistance(), first)
    assert.equal(distance(), freshDistance())
    delete edge.composedCylinderPcurve

    const prior = process.env.TRACE_CAD_PERIODIC_WIRE_FACE
    const log = t.mock.method(console, 'error', () => {})
    process.env.TRACE_CAD_PERIODIC_WIRE_FACE = String(face.id)
    try {
        distance()
        face.sameSense = !face.sameSense
        distance()
        const visits = log.mock.calls.filter(({ arguments: args }) => args[0] === 'TRACE_PERIODIC_WIRE_INPUT')
        assert.equal(visits.length, 2)
        const [firstWire, reversedWire] = visits.map(({ arguments: args }) => JSON.parse(args[1]))
        assert.equal(firstWire.reverseWorkingWire, !reversedWire.reverseWorkingWire)
    } finally {
        if (prior === undefined) delete process.env.TRACE_CAD_PERIODIC_WIRE_FACE
        else process.env.TRACE_CAD_PERIODIC_WIRE_FACE = prior
    }

    const edgeOnly = { ...settings, owningFace: null }
    const untrimmed = resolveCylinderOwnerTolerance(edge, surface, edgeOnly)
    surface.radius *= 1.1
    const copy = structuredClone({ edge, surface, edgeOnly })
    const current = resolveCylinderOwnerTolerance(copy.edge, copy.surface, copy.edgeOnly)
    assert.notEqual(current, untrimmed)
    assert.equal(resolveCylinderOwnerTolerance(edge, surface, edgeOnly), current)
})
