import { geometryKind } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Captures the stored pcurves that the physical frontier passes to meshing for a cylinder. */
async function readFrontier(bytes, faceId, parameters = null) {
    const originalTrace = process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER
    const originalError = console.error
    let frontier
    try {
        process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER = String(faceId)
        console.error = (label, message, ...rest) => {
            if (label === 'TRACE_PERIODIC_CYLINDER_BOUNDARY') frontier = JSON.parse(message)
            else if (!label?.startsWith?.('TRACE_PERIODIC_')) originalError(label, message, ...rest)
        }
        const result = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Retains the ordinary worker's structured-cloned face and settings. */
                async runMeshJobs(jobs, run) {
                    return Promise.all(structuredClone(jobs).map(run))
                }
            }
        })
        assert.equal(frontier?.faceId, faceId)
        return { result, frontier }
    } finally {
        console.error = originalError
        if (originalTrace === undefined) delete process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER
        else process.env.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER = originalTrace
    }
}

test('surface patch assignment repairs stored ellipse pcurves independently of their position on the cutting grid', async () => {
    const require = createRequire(import.meta.url)
    const silent = { print() {}, printErr() {} }
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({ ...silent })
    const shipping = await require(path.resolve(REFERENCE_MODULE))({ ...silent })
    const bytes = buildSeparateCircularCylinderFixture({
        secondRailTilt: 0.39,
        firstAngle: 0.42,
        secondAngle: 0.47,
        faceSameSense: true,
        forwardRailOccurrences: true,
        intersectingCylinder: { length: 3.6, meridian: -0.51, vertexAngle: 2.33 }
    })
    const expected = shipping.ReadStepFile(bytes, null)
    const { faces } = reference.TraceStepTopology(bytes, { faceIds: [12, 130], traceSurfaceGeometry: true })
    assert.equal(expected.success, true)
    assert.equal(faces.length, 2)
    for (const face of faces) {
        const { result, frontier } = await readFrontier(bytes, face.sourceId)
        assert.deepStrictEqual(result, expected)
        const edges = face.wires.flatMap((wire) => wire.edges)
        const ellipses = edges.filter((edge) => edge.pcurveBspline)
        assert.equal(ellipses.length, 2)
        for (const edge of ellipses) {
            // The periodic split yields disjoint physical parameter ranges. An
            // interior tessellator sample still references its owning 2D curve.
            const sample = frontier.boundary.find(
                ({ parameter, pcurve }) =>
                    pcurve?.type === 'bspline_curve' && parameter > edge.pcurveFirstParameter && parameter < edge.pcurveLastParameter
            )
            assert.ok(sample)
            const stored = sample.pcurve.workingUnitPcurve ?? sample.pcurve
            assert.equal(stored.degree, edge.pcurveBspline.degree)
            assert.deepStrictEqual(stored.controlPoints.map(([u, v]) => [u, v]), edge.pcurveBspline.controlPoints)
            assert.deepStrictEqual(
                stored.knotVector,
                edge.pcurveBspline.knots.flatMap((knot, index) => Array(edge.pcurveBspline.multiplicities[index]).fill(knot))
            )
        }
        const computedSeams = edges.filter((edge) => edge.sourceId === 0)
        const seams = frontier.healed.filter((chain) => chain.edge === undefined)
        assert.equal(computedSeams.length, 2)
        assert.deepStrictEqual(seams.map(({ reversed }) => reversed), computedSeams.map((edge) => edge.reversed))
        assert.deepStrictEqual(seams.map(({ first, last }) => [first, last]), computedSeams.map((edge) => edge.uvEndpoints))
    }
})

test('a shared ellipse cut retains the placed parent coefficients until edge range alignment and the original joint range on both seam banks', async () => {
    const require = createRequire(import.meta.url)
    const silent = { print() {}, printErr() {} }
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({ ...silent })
    const shipping = await require(path.resolve(REFERENCE_MODULE))({ ...silent })
    const bytes = buildSeparateCircularCylinderFixture({
        secondRailTilt: 0.47,
        secondRailPhase: 0.44,
        intersectingCylinder: { length: 3.6, meridian: 1.15, vertexAngle: -0.38, first: true }
    })
    for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
        const parameters = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.4318 * scale, angularDeflection: 0.73 }
        const { result, frontier } = await readFrontier(bytes, 12, parameters)
        const expected = shipping.ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(result, expected)
        const { faces: [face] } = reference.TraceStepTopology(bytes, { ...parameters, faceIds: [12], traceSurfaceGeometry: true })
        const physicalEdges = face.wires.flatMap((wire) => wire.edges)
        const ellipsePieces = physicalEdges.filter((edge) => geometryKind(edge.curveType) === 'Ellipse')
        assert.ok(ellipsePieces.length > 1)
        for (const edge of ellipsePieces) {
            const range = [edge.pcurveFirstParameter, edge.pcurveLastParameter]
            const sample = frontier.boundary.find(
                ({ parameter, pcurve }) => pcurve?.type === 'bspline_curve' && parameter > range[0] && parameter < range[1]
            )
            assert.ok(sample)
            const stored = sample.pcurve.workingUnitPcurve ?? sample.pcurve
            assert.deepStrictEqual(stored.controlPoints.map(([u, v]) => [u, v]), edge.pcurveBspline.controlPoints)
            assert.deepStrictEqual(
                stored.knotVector,
                edge.pcurveBspline.knots.flatMap((knot, index) => Array(edge.pcurveBspline.multiplicities[index]).fill(knot))
            )
        }
        const seams = physicalEdges.filter((edge) => edge.sourceId === 0)
        assert.equal(seams.length, 2)
        assert.equal(frontier.physicalSeams.length, 1)
        for (const edge of seams) {
            assert.deepStrictEqual(frontier.physicalSeams[0].domain, [edge.firstParameter, edge.lastParameter])
            assert.deepStrictEqual(frontier.physicalSeams[0].domain, [edge.pcurveFirstParameter, edge.pcurveLastParameter])
        }
    }
})

test('both banks of a cylindrical seam retain its intersection parameter through a subsequent physical ellipse cut', async () => {
    const require = createRequire(import.meta.url)
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const bytes = buildSeparateCircularCylinderFixture({
        secondRailTilt: 0.38,
        secondRailPhase: 0.19,
        intersectingCylinder: { length: 5, meridian: 0.8, vertexAngle: 2.9, first: false }
    })
    const parameters = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.4318, angularDeflection: 0.73 }
    const { frontier } = await readFrontier(bytes, 12, parameters)
    const { faces: [face] } = reference.TraceStepTopology(bytes, { ...parameters, faceIds: [12] })
    const meridians = face.wires.flatMap((wire) => wire.edges).filter((edge) => edge.sourceId === 0)
    assert.equal(meridians.length, 2)
    assert.equal(frontier.physicalSeams.length, 1)
    for (const meridian of meridians) {
        assert.deepStrictEqual(frontier.physicalSeams[0].domain, [meridian.firstParameter, meridian.lastParameter])
        assert.deepStrictEqual(frontier.physicalSeams[0].domain, [meridian.pcurveFirstParameter, meridian.pcurveLastParameter])
    }
})
