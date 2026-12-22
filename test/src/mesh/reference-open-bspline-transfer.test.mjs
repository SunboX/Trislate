import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('descending open spline transfer reverses the supporting geometry when adjusting 3D edge parameters', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const [degree, knots, multiplicities] of [
        [2, [0, 1], [3, 3]],
        [3, [0, 1], [4, 4]],
        [5, [0, 1], [6, 6]],
        [3, [0.13, 0.27, 0.59, 1.17, 2.83], [4, 1, 1, 1, 4]]
    ]) {
        for (const translation of [
            [0, 0, 0],
            [13.7, -8.3, 0]
        ]) {
            const points = [
                [0, 0, 0],
                [4, 0, 0],
                [4, 3, 0],
                [0, 3, 0]
            ].map((p) => p.map((v, axis) => v + translation[axis]))
            const poleCount = multiplicities.reduce((sum, value) => sum + value, 0) - degree - 1
            const poles = Array.from({ length: poleCount }, (_, i) =>
                [4 * (1 - i / (poleCount - 1)), -Math.sin((Math.PI * i) / (poleCount - 1)), 0].map((v, axis) => v + translation[axis])
            )
            const { bytes, faceId } = createPlanarWireFixture(points, [[0, 1, 2, 3]], {
                edgeCurves: [{ type: 'bspline', poles, degree, knots, multiplicities }]
            })
            const reference = referenceBuild.TraceStepTopology(bytes, { faceIds: [faceId], disableShapeProcessing: true })
            assert.equal(reference.success, true)
            const expected = reference.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.localBspline)
            assert.ok(expected)
            const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
            const topology = PlanarTopology.build(document, representation, { fixPlanarIntersections: false })
            const actual = topology.faces.find((face) => face.id === faceId).bounds[0].edges.find((edge) => edge.id === expected.sourceId)
            const curve = AnalyticGeometry.describeCurve(actual.curve)
            assert.deepEqual(curve.controlPoints, expected.localBspline.controlPoints)
            assert.deepEqual(
                curve.knotVector,
                expected.localBspline.knots.flatMap((knot, index) => Array(expected.localBspline.multiplicities[index]).fill(knot))
            )
            assert.deepEqual(actual.transferredParameterRange, [expected.firstParameter, expected.lastParameter])
            assert.deepEqual(actual.start, points[0])
            assert.deepEqual(actual.end, points[1])
        }
    }
})

test('standalone and shell spline edges use their own representation uncertainty for an interior trim', async () => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)()
    for (const directFace of [false, true]) {
        const { bytes, faceId } = createPlanarWireFixture([[0.001, 0, 0], [0.01, 0, 0], [2, 1, 0], [1, 1, 0]], [[0, 1, 2, 3]], {
            edgeCurves: [{ type: 'bspline', degree: 2, poles: [[0, 0, 0], [2, -1, 0], [0.008, 0, 0]], knots: [0, 1], multiplicities: [3, 3] }],
            directFace,
            lengthUncertainty: 0.02,
            otherRepresentationUncertainty: 1e-10
        })
        const trace = referenceBuild.TraceStepTopology(bytes, { faceIds: [faceId], disableShapeProcessing: true })
        const expected = trace.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.localBspline)
        const doc = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const name = directFace ? 'SHAPE_REPRESENTATION' : 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION'
        const representation = [...doc.entities.values()].find((entity) => entity.name === name)
        const topology = PlanarTopology.build(doc, representation, { fixPlanarIntersections: false })
        const edge = topology.faces.find((face) => face.id === faceId).bounds[0].edges.find((candidate) => candidate.id === expected.sourceId)
        assert.ok(expected.firstParameter > 0 && expected.lastParameter < 1)
        assert.deepEqual(edge.transferredParameterRange, [expected.firstParameter, expected.lastParameter])
    }
})
