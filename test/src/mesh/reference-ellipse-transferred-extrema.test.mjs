import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { EllipseExtrema } from '../../../src/brep/surfaces/analytic/conics/ellipse-extrema.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('ellipse endpoint extrema retain the reference analytical and quartic root representatives', async (context) => {
    const stock = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const logs = []
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(modulePath)({
        print: (line) => logs.push(line),
        printErr: (line) => logs.push(line)
    })
    for (const variant of [
        { secondAngle: 0, secondRailTilt: 0.31, scale: 0.07 },
        { secondAngle: Math.PI / 2, secondRailTilt: 0.62, scale: 1.3, rotated: true },
        { secondAngle: Math.PI, secondRailTilt: 0.43, scale: 3.7 },
        { secondAngle: 1e-13, secondRailTilt: 0.51, scale: 0.8 },
        { secondAngle: 0.73, secondRailTilt: 0.37, scale: 2.1, rotated: true }
    ]) {
        await context.test(JSON.stringify(variant), async () => {
            const bytes = buildSeparateCircularCylinderFixture(variant)
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            // CURVE_PROJECTION_BEGIN observes the original STEP vertex before later physical child ranges exist.
            const face = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
            const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === 31)
            const ellipse = AnalyticGeometry.describeCurve(edge.curve)
            logs.length = 0
            const traced = reference.ReadStepFileWithTrace(bytes, null, {
                faceIds: [face.id],
                edgeIds: [edge.id],
                projectionPoints: [edge.start],
                recordOriginalMeshingPass: true
            })
            assert.equal(traced.success, true)
            const begin = logs.findIndex((line) => line.startsWith('CURVE_PROJECTION_BEGIN|') && line.includes('|type=2|'))
            assert.ok(begin >= 0, 'The reference original transfer must record the ellipse endpoint projection')
            const result = logs.slice(begin + 1).find((line) => line.startsWith('CURVE_PROJECTION_RESULT|'))
            assert.ok(result)
            const expected = Number(result.match(/\|parameter=([^|]+)/)[1])
            assert.equal(EllipseExtrema.resolveEllipseClosestParameter(ellipse, edge.start), expected)
            // The tilted rail sets the composite grid's seam. Check the neighboring circular rail
            // after reference wire splitting along a line and edge range copy, before its polygon is tessellated.
            const tracedFaces = reference.TraceStepTopology(bytes, { faceIds: [face.id], traceSurfaceGeometry: true }).faces
            const ranges = tracedFaces.flatMap((child) => child.wires.flatMap((wire) => wire.edges
                .filter((item) => geometryKind(item.curveType) === 'Circle')
                .map((item) => [item.firstParameter, item.lastParameter])))
            const published = []
            const actual = await ReadStepFile(bytes, null, {
                parallelMesh: {
                    async runMeshJobs(jobs, run) {
                        const copies = structuredClone(jobs)
                        for (const [ordinal, child] of copies.flatMap((job) => job.faces).entries()) {
                            if (child.composedCylinderSurfaceBounds) {
                                assert.deepStrictEqual(child.composedCylinderSurfaceBounds.rangeU, tracedFaces[ordinal].surfaceBounds.slice(0, 2))
                            }
                            for (const item of child.bounds.flatMap((bound) => bound.edges)) {
                                if (item.curveType === 'CIRCLE') published.push(item.workingParameterRange)
                            }
                        }
                        return Promise.all(copies.map(run))
                    }
                }
            })
            assert.ok(ranges.length > 0)
            assert.deepStrictEqual(published.sort((a, b) => a[0] - b[0]), ranges.sort((a, b) => a[0] - b[0]))
            assert.deepStrictEqual(actual, stock.ReadStepFile(bytes, null))
        })
    }
})
