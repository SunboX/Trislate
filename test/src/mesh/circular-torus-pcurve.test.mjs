import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { CircularTorusPcurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { TorusMeridianPcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

for (const options of [{ scale: 1 }, { scale: 2.4, rotated: true }, { scale: 1.7, reverseSurfaceReference: true }]) {
    test(`projected torus circle lines preserve reference parameterization after ${JSON.stringify(options)}`, async () => {
        const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
        const bytes = buildSplitMeridianTorusFixture(options)
        const result = reference.TraceStepTopology(bytes, { faceIds: [12] })
        assert.equal(result.success, true)
        const face = result.faces[0]
        for (const edge of face.wires.flatMap((wire) => wire.edges).filter((edge) => edge.localCircle)) {
            const pcurve = CircularTorusPcurve.describe(
                { type: 'torus', ...face.localTorus },
                { type: 'circle', ...edge.localCircle },
                edge.firstParameter,
                edge.lastParameter
            )
            assert.ok(pcurve)
            assert.equal(geometryKind(edge.pcurveType), 'Line')
            const first = CircularTorusPcurve.evaluate(pcurve, edge.pcurveFirstParameter)
            // Face healing translates the original line by a complete parameter period.
            pcurve.origin = pcurve.origin.map((value, axis) =>
                value + Math.round((edge.uvEndpoints[0][axis] - first[axis]) / (2 * Math.PI)) * (2 * Math.PI)
            )
            for (const [index, parameter] of [edge.pcurveFirstParameter, edge.pcurveLastParameter].entries()) {
                const actual = CircularTorusPcurve.evaluate(pcurve, parameter)
                for (let axis = 0; axis < 2; axis += 1) {
                    assert.ok(Math.abs(actual[axis] - edge.uvEndpoints[index][axis]) <= 2e-14)
                }
            }
        }
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const sourceFace = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
        const range = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(
            sourceFace,
            AnalyticGeometry.describeSurface(sourceFace.surface.entity),
            { lengthUnitScale: 1, modelPrecision: 1e-7 }
        ).uRange
        const referenceUValues = face.wires.flatMap((wire) => wire.edges.flatMap((edge) => edge.uvEndpoints.map((uv) => uv[0])))
        assert.equal(range.start, Math.min(...referenceUValues), 'Reference shell assembly U-period start')
        assert.equal(range.end, Math.max(...referenceUValues), 'Reference shell assembly U-period end')
    })
}
