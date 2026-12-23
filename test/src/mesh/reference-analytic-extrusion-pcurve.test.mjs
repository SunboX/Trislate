import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { linkGeneratedStep } from './generated-trim-geometry.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import {
    buildInterpolatedProjectedLinearExtrusionCurveOnSurface
} from '../../../src/mesh/sampler/bspline/projected-pcurves/extrusion-projection.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('ellipse extrusion rails retain the reference straight pcurve at every shared polygon parameter', async () => {
    const bytes = buildPeriodicNotchedExtrusionFixture({ curvedTrim: true })
    const referenceBuild = await createRequire(import.meta.url)(path.resolve(
        REFERENCE_DIAGNOSTIC_MODULE
    ))({ print: () => {}, printErr: () => {} })
    const expected = referenceBuild.ReadStepFileWithTrace(bytes, {
        linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.37
    }, { faceIds: [48], edgeIds: [10], recordOriginalMeshingPass: true, traceFullShape: true })
    assert.equal(expected.success, true)
    const reference = expected.trace.edges.find((edge) => edge.edgeId === 10 && edge.faceId === 48)
    assert.ok(reference)
    const { linked, semantic } = linkGeneratedStep(bytes)
    const faces = [...semantic.nodes.values()].filter((node) => node.kind === 'part' && node.representation)
        .flatMap((node) => PlanarTopology.build(linked, node.representation).faces)
    const face = faces.find((candidate) => candidate.id === 48)
    assert.ok(face)
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === 10)
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, AnalyticGeometry.describeSurface(face.surface.entity),
        reference.curveFirstParameter, reference.curveLastParameter, { modelPrecision: 1e-6, lengthUnitScale: 1 })
    assert.equal(pcurve.type, reference.pcurveType)
    assert.deepEqual(pcurve.origin.slice(0, 2), reference.pcurveLineLocation)
    assert.deepEqual(pcurve.direction.slice(0, 2), reference.pcurveLineDirection)
    assert.ok(reference.finalUvParameters.length > 2)
    reference.finalUvParameters.forEach((parameter, index) => {
        assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter), reference.finalUvs[index])
    })
})

test('extrusion spline interpolation retains transferred V through the reference pcurve solve', async () => {
    const bytes = buildPeriodicNotchedExtrusionFixture({ curvedTrim: true })
    const referenceBuild = await createRequire(import.meta.url)(path.resolve(
        REFERENCE_DIAGNOSTIC_MODULE
    ))({ print: () => {}, printErr: () => {} })
    const scale = 1 / 25.4
    const expected = referenceBuild.ReadStepFileWithTrace(bytes, {
        linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.035 / 25.4, angularDeflection: 0.37
    }, { faceIds: [48], edgeIds: [39], recordOriginalMeshingPass: true, traceFullShape: true })
    assert.equal(expected.success, true)
    const reference = expected.trace.edges.find((edge) => edge.edgeId === 39 && edge.faceId === 48)
    assert.ok(reference)
    const { linked, semantic } = linkGeneratedStep(bytes)
    const faces = [...semantic.nodes.values()].filter((node) => node.kind === 'part' && node.representation)
        .flatMap((node) => PlanarTopology.build(linked, node.representation).faces)
    const face = faces.find((candidate) => candidate.id === 48)
    assert.ok(face)
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === 39)
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const pcurve = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(curve, AnalyticGeometry.describeSurface(face.surface.entity), {
        modelPrecision: 1e-6, lengthUnitScale: scale
    })
    assert.equal(pcurve.type, reference.pcurveType)
    assert.ok(pcurve.workingUnitPcurve)
    assert.equal(pcurve.workingUnitPcurve.controlPoints.length, reference.pcurvePoles.length)
    assert.ok(reference.finalUvParameters.length > 2)
    reference.finalUvParameters.forEach((parameter, index) => {
        const actual = WorkingUv.read(ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter), [1, scale])
        assert.ok(actual)
        assert.ok(Math.hypot(...actual.map((value, axis) => value - reference.finalUvs[index][axis])) < 1e-12,
            `Working pcurve at ${parameter}: ${JSON.stringify(actual)} versus ${JSON.stringify(reference.finalUvs[index])}`)
    })
})

test('generated extrusion projection matches reference interpolation poles across transferred coordinate scales', async () => {
    const referenceBuild = await createRequire(import.meta.url)(path.resolve(
        REFERENCE_DIAGNOSTIC_MODULE
    ))({ print: () => {}, printErr: () => {} })
    for (const axis of [[0, 0, 1], [1, 0, 0]]) {
        const bytes = buildPeriodicNotchedExtrusionFixture({ curvedTrim: true, axis })
        const { linked, semantic } = linkGeneratedStep(bytes)
        const [face] = PlanarTopology.build(linked, semantic.roots[0].representation).faces
        assert.ok(face)
        const curve = AnalyticGeometry.describeCurve(face.bounds[1].edges[2].curve)
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const basis = surface.basisCurve
        // The reference constructor accepts compact active knots. Periodic flat
        // knot vectors also contain evaluator wings outside the natural range.
        const knots = curve.knots ?? [...new Set(curve.knotVector)]
        for (const scale of [1 / 304.8, 1 / 25.4, 1, 500]) {
            const precision = Number((1e-6 * scale).toPrecision(6))
            const input = {
                curve: {
                    degree: curve.degree,
                    controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)),
                    knots,
                    multiplicities: curve.multiplicities ?? knots.map((knot) => curve.knotVector.filter((value) => value === knot).length),
                    periodic: curve.periodic === true,
                    domain: curve.domain,
                    ...(curve.weights ? { weights: curve.weights } : {})
                },
                basisCurve: {
                    ...basis,
                    origin: basis.origin.map((value) => value * scale),
                    majorRadius: basis.majorRadius * scale,
                    minorRadius: basis.minorRadius * scale
                },
                direction: surface.extrusionVector,
                precision
            }
            const expected = referenceBuild.TraceExtrusionCurveProjection(input)
            assert.equal(expected.success, true)
            const actual = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(curve, surface, {
                lengthUnitScale: scale, modelPrecision: precision / scale
            })
            assert.equal(actual.type, expected.type)
            assert.deepEqual(actual.workingUnitPcurve.controlPoints.map((point) => point.slice(0, 2)), expected.poles,
                `Reference interpolation for face ${face.id} at working scale ${scale}`)
        }
    }
})
