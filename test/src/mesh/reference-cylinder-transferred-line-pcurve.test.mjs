import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE

test('transferred oblique line keeps reference cylindrical pcurve samples after unit conversion', async () => {
    const bytes = buildSharedSphereCylinderFixture({ firstAngle: 0.17 })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const scale = 1 / 304.8
    const faces = PlanarTopology.build(linked, semantic.roots[0].representation, { lengthUnitScale: scale }).faces
    const referenceBuild = await createRequire(import.meta.url)(referencePath)({ print() {}, printErr() {} })
    let interpolated = 0
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        if (surface?.type !== 'cylinder') continue
        const context = CylinderWirePcurveContext.buildContext(face, surface, { lengthUnitScale: scale, modelPrecision: 1e-7, samplePolygons: false })
        assert.ok(context)
        for (const entry of context.entries) {
            if (entry.pcurve.type !== 'bspline_curve' || entry.workingCurve?.type !== 'line') continue
            interpolated += 1
            const [first, last] = entry.workingCurve.domain
            const step = (last - first) / 22
            const parameters = [
                first,
                first + 7 * step,
                first + 19 * step,
                ...Array.from({ length: 301 }, (_, index) => first + ((last - first) * index) / 300)
            ]
            const reference = referenceBuild.TraceStepTopology(bytes, { linearUnit: 'foot', faceIds: [face.id], pcurveParameters: parameters })
            assert.equal(reference.success, true)
            const referenceEdge = reference.faces.flatMap((item) => item.wires.flatMap((wire) => wire.edges)).find((edge) => edge.sourceId === entry.edge.id)
            assert.ok(referenceEdge)
            assert.deepStrictEqual(
                entry.pcurve.controlPoints.map((point) => point.slice(0, 2)),
                referenceEdge.pcurveBspline.controlPoints
            )
            for (const sample of referenceEdge.pcurveSamples) {
                const uv = BsplineCurve.evaluateAdaptorPoint(entry.pcurve, sample.parameter, [
                    referenceEdge.pcurveFirstParameter,
                    referenceEdge.pcurveLastParameter
                ])
                assert.deepStrictEqual(uv.slice(0, 2), sample.uv)
            }
        }
    }
    assert.ok(interpolated > 0, 'The generated wire exercises the referenceBuild interpolation fallback')
})

test('a cylindrical wire context repeats its pcurves from unchanged caller settings', () => {
    const bytes = buildSharedSphereCylinderFixture({ firstAngle: 0.17 })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const faces = PlanarTopology.build(linked, semantic.roots[0].representation, { lengthUnitScale: 1 }).faces
    const settings = Object.freeze({ lengthUnitScale: 1, modelPrecision: 1e-7, samplePolygons: false })
    let projected = 0
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        if (surface?.type !== 'cylinder') {
            continue
        }
        // The endpoint continuation of one wire walk must not reach the caller or the next walk.
        const first = CylinderWirePcurveContext.buildContext(face, surface, settings)
        const second = CylinderWirePcurveContext.buildContext(face, surface, settings)
        assert.deepEqual(second, first)
        assert.deepEqual(Object.keys(settings), ['lengthUnitScale', 'modelPrecision', 'samplePolygons'])
        projected += first.entries.filter((entry) => !entry.edge.pcurve).length
    }
    assert.ok(projected > 1, 'several edges are projected with a continued endpoint cache')
})
