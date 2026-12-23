import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const stock = require(path.resolve(REFERENCE_MODULE))()
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})
const inch = { linearUnit: 'inch', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 1 }
const centimeter = { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.25 }

test('curved extrusion connectors retain the original projected poles, knots and ordered polygon parameters', async () => {
    const previousFace = process.env.DEBUG_EXTRUSION_FACE_ID
    const previousSnapshot = globalThis.__linearExtrusionBoundaryDebugResult
    try {
        for (const [degree, rational, parameters] of [[2, false, inch], [3, true, centimeter]]) {
            const { bytes, faceId } = buildBsplineExtrusionWireFixture({ degree, rational, perturb: 0.071 })
            process.env.DEBUG_EXTRUSION_FACE_ID = String(faceId)
            const actual = await ReadStepFile(bytes, parameters)
            const snapshot = globalThis.__linearExtrusionBoundaryDebugResult
            assert.equal(snapshot.faceId, faceId)
            const reference = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [faceId],
                edgeIds: snapshot.edgeSamples.map(({ edge }) => edge.id),
                recordOriginalMeshingPass: true,
                recordShapeHealing: true
            })
            assert.equal(reference.success, true)
            for (const { edge, samples } of snapshot.edgeSamples) {
                const referenceEdge = reference.trace.edges.find((record) => record.edgeId === edge.id)
                assert.ok(referenceEdge)
                const pcurve = samples[0].pcurve.workingUnitPcurve ?? samples[0].pcurve
                assert.equal(pcurve.type, referenceEdge.pcurveType)
                assert.equal(pcurve.degree, referenceEdge.pcurveDegree)
                assert.deepStrictEqual(pcurve.controlPoints.map(([u, v]) => [u, v]), referenceEdge.pcurvePoles)
                const knots = referenceEdge.pcurveKnots.flatMap((knot, index) => Array(referenceEdge.pcurveMultiplicities[index]).fill(knot))
                assert.deepStrictEqual(pcurve.knotVector, knots)
                const ordered = samples[0].parameter > samples.at(-1).parameter ? samples.toReversed() : samples
                assert.deepStrictEqual(ordered.map(({ parameter }) => parameter), referenceEdge.finalParameters)
            }
            assert.deepStrictEqual(actual, (await stock).ReadStepFile(bytes, parameters))
        }
    } finally {
        if (previousFace === undefined) delete process.env.DEBUG_EXTRUSION_FACE_ID
        else process.env.DEBUG_EXTRUSION_FACE_ID = previousFace
        if (previousSnapshot === undefined) delete globalThis.__linearExtrusionBoundaryDebugResult
        else globalThis.__linearExtrusionBoundaryDebugResult = previousSnapshot
    }
})

test('opposite rail offsets and reversed support and bound preserve the complete reference mesh', async () => {
    const reference = await stock
    for (const [degree, rational, perturb, sameSense] of [[2, true, -0.043, true], [3, false, 0.013, false]]) {
        const { bytes } = buildBsplineExtrusionWireFixture({ degree, rational, perturb, faceSense: sameSense, boundSense: sameSense })
        for (const parameters of [null, centimeter, inch]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.ok(expected.meshes[0].index.array.length > 0)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
        }
    }
})
