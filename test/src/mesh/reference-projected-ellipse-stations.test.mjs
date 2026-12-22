import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { EllipseCylinderPcurve } from '../../../src/mesh/sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Reads the working poles and repeated knots printed by sampled curve projection before wire shifts. */
function readProjectedEllipse(line) {
    const [, poles, knots] = line.match(/\|poles=([^|]+)\|knots=(.+)/)
    return {
        poles: poles.split(';').map((pair) => pair.split(',').map(Number)),
        knots: knots.split(';').flatMap((pair) => {
            const [knot, multiplicity] = pair.split(',').map(Number)
            return Array(multiplicity).fill(knot)
        })
    }
}

test('projected cylindrical ellipses retain reference interpolation poles and knots in working coordinates', async (context) => {
    const lines = []
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(modulePath)({ print: (line) => lines.push(line), printErr: (line) => lines.push(line) })
    for (const variant of [
        { secondAngle: 0, secondRailTilt: 0.31, scale: 0.07 },
        { secondAngle: 0.73, secondRailTilt: 0.37, scale: 2.1, rotated: true },
        { secondAngle: 0.37, secondRailPhase: 0.17, secondRailTilt: 0.73 }
    ]) {
        for (const [linearUnit, lengthUnitScale] of [['millimeter', 1], ['inch', 1 / 25.4]]) {
            await context.test(JSON.stringify({ ...variant, linearUnit }), () => {
                const bytes = buildSeparateCircularCylinderFixture(variant)
                lines.length = 0
                const result = reference.ReadStepFileWithTrace(bytes, { linearUnit }, {
                    faceIds: [12], edgeIds: [31], recordOriginalMeshingPass: true, traceFullShape: true, recordShapeHealing: true
                })
                assert.equal(result.success, true)
                const projected = lines.filter((line) => line.startsWith('PROJECTED_PCURVE|degree=3|'))
                assert.equal(projected.length, 1)
                const expected = readProjectedEllipse(projected[0])
                StepGeometryScope.withScope(() => {
                    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
                    const semantic = SemanticDocumentBuilder.build(linked)
                    const face = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
                    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'ELLIPSE')
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                    assert.ok(StepGeometryScope.descriptorOwner(curve))
                    assert.equal(StepGeometryScope.descriptorOwner(curve), StepGeometryScope.descriptorOwner(surface))
                    for (const [ellipse, support] of [[curve, surface], [structuredClone(curve), structuredClone(surface)]]) {
                        const pcurve = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, ellipse, support, { lengthUnitScale })
                        const working = pcurve.workingUnitPcurve ?? pcurve
                        assert.deepEqual(working.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
                        assert.deepEqual(working.knotVector, expected.knots)
                    }
                }, lengthUnitScale)
            })
        }
    }
})

test('ellipse projection diagnostics preserve the reference repaired probes, interpolation and full import', async () => {
    const lines = []
    const require = createRequire(import.meta.url)
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await require(modulePath)({ print: (line) => lines.push(line), printErr: (line) => lines.push(line) })
    const shipping = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const bytes = buildSeparateCircularCylinderFixture({ secondAngle: 0.73, secondRailTilt: 0.37, scale: 2.1, rotated: true })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const document = SemanticDocumentBuilder.build(linked)
    const face = PlanarTopology.build(linked, document.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
    const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'ELLIPSE')
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    for (const [linearUnit, lengthUnitScale] of [['millimeter', 1], ['inch', 1 / 25.4]]) {
        lines.length = 0
        const options = { linearUnit }
        const traced = reference.ReadStepFileWithTrace(bytes, options, {
            faceIds: [face.id],
            edgeIds: [edge.id],
            projectionPoints: [edge.start.map((value) => value * lengthUnitScale)],
            projectionPointTolerance: 1e-7,
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            recordShapeHealing: true
        })
        assert.equal(traced.success, true)
        const fixed = lines.filter((line) => line.startsWith('PROJECTED_LINE_PERIODIC|stage=fixed|'))
        const fits = lines.filter((line) => line.startsWith('TARGET_PCURVE_INTERPOLATION|'))
        assert.equal(fixed.length, 1)
        assert.equal(fits.length, 1)
        const probes = [...fixed[0].matchAll(/\|uv[0-3]=([^|]+)/g)].map(([, pair]) => pair.split(',').map(Number))
        const samples = fits[0].match(/\|samples=([^|]+)/)[1].split(';').map((row) => row.split(',').map(Number))
        const expected = shipping.ReadStepFile(bytes, options)
        assert.deepEqual(await ReadStepFile(bytes, options), expected)

        const logged = []
        const originalError = console.error
        const previous = process.env.TRACE_CAD_PROJECTED_ELLIPSE
        try {
            process.env.TRACE_CAD_PROJECTED_ELLIPSE = '1'
            console.error = (tag, payload, ...rest) => {
                if (tag === 'PROJECTED_ELLIPSE_INPUT') logged.push(JSON.parse(payload))
                else originalError(tag, payload, ...rest)
            }
            EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, { lengthUnitScale })
            assert.equal(logged.length, 1)
            assert.deepEqual(logged[0].probes, probes)
            assert.equal(logged[0].recompute, fixed[0].endsWith('|recompute=1'))
            assert.deepEqual(logged[0].samples.map(({ parameter, uv }) => [parameter, ...uv]), samples)
            assert.deepEqual(logged[0].workingPcurve.controlPoints.map((point) => point.slice(0, 2)), readProjectedEllipse(
                lines.find((line) => line.startsWith('PROJECTED_PCURVE|degree=3|'))
            ).poles)
            logged.length = 0
            assert.deepEqual(await ReadStepFile(bytes, options), expected)
            assert.ok(logged.length > 0)
        } finally {
            console.error = originalError
            if (previous === undefined) delete process.env.TRACE_CAD_PROJECTED_ELLIPSE
            else process.env.TRACE_CAD_PROJECTED_ELLIPSE = previous
        }
    }
})
