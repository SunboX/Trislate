import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { replaceCylindricalWirePaths } from '../helpers/cylindrical-wire-composition-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)()

test('contractible cylinder ranges use the working deflections of their ordered edge occurrences', async (t) => {
    const reference = await referenceReady
    const diagnostic = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })
    // Trace an L-shaped strip cut by two windows. The reversed inner loop has complementary bound sense.
    // Coordinates are azimuth in radians and fractions of the cylinder height.
    const stepped = replaceCylindricalWirePaths(buildSeparateCircularCylinderFixture({ radius: 3.45, height: 6, faceSameSense: true }), {
        holes: [
            {
                points: [
                    [0.15, 0.1],
                    [2.65, 0.1],
                    [2.65, 0.62],
                    [1.81, 0.62],
                    [1.81, 0.92],
                    [0.15, 0.92],
                    [0.15, 0.1]
                ]
            },
            {
                points: [
                    [0.37, 0.28],
                    [0.37, 0.78],
                    [1.34, 0.78],
                    [1.34, 0.28],
                    [0.37, 0.28]
                ],
                reversed: true
            },
            {
                points: [
                    [1.71, 0.23],
                    [1.71, 0.42],
                    [2.25, 0.42],
                    [2.25, 0.23],
                    [1.71, 0.23]
                ]
            }
        ],
        // Drop the original full circles, leaving only the three contractible loops.
        boundOrder: [2, 3, 4]
    })
    const faceId = 12
    const source = new TextDecoder().decode(stepped)
    const cases = []
    for (const placement of [{}, { permutation: [2, 0, 1], translation: [1.7, -2.3, 4.1] }]) {
        cases.push({ bytes: buildStepFaceSubsetFixture(source, faceId, placement, { lengthPrecision: 1e-6 }), edgeCounts: [6, 4, 4] })
    }
    for (const rotated of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            includeCircularBounds: false,
            rotated,
            faceSameSense: !rotated,
            holes: [
                { startAngle: 0.22, endAngle: 2.35, lower: -0.3, upper: 2.4, splineRails: rotated },
                { startAngle: 0.65, endAngle: 1.15, lower: 0.3, upper: 1.6 }
            ]
        })
        cases.push({ bytes, edgeCounts: [4, 4] })
    }
    const previousFace = process.env.TRACE_CAD_CYLINDER_MULTIWIRE
    const previousDebug = globalThis.__cylinderMultiwireDebugResult
    t.after(() => {
        if (previousFace === undefined) {
            delete process.env.TRACE_CAD_CYLINDER_MULTIWIRE
        } else {
            process.env.TRACE_CAD_CYLINDER_MULTIWIRE = previousFace
        }
        if (previousDebug === undefined) {
            delete globalThis.__cylinderMultiwireDebugResult
        } else {
            globalThis.__cylinderMultiwireDebugResult = previousDebug
        }
    })
    process.env.TRACE_CAD_CYLINDER_MULTIWIRE = String(faceId)
    for (const { bytes, edgeCounts } of cases) {
        for (const params of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.015, angularDeflection: 1, linearUnit: 'inch' }
        ]) {
            const trace = diagnostic.ReadStepFileWithTrace(bytes, params, {
                faceIds: [faceId],
                traceOnly: true,
                traceFullShape: true,
                recordOriginalMeshingPass: true
            }).trace.faces[0]
            delete globalThis.__cylinderMultiwireDebugResult
            const expected = reference.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
            const { wires, geometryScale } = globalThis.__cylinderMultiwireDebugResult
            assert.deepEqual(
                wires.map((wire) => wire.adaptors.length),
                edgeCounts
            )
            // Bound sense may reverse traversal, so compare physical IDs independently of use order.
            const edges = wires.flatMap((wire) => wire.bound.edges.map((edge) => edge.id))
            assert.deepEqual(
                edges.sort((a, b) => a - b),
                trace.edgePolygons.map((edge) => edge.edgeId).sort((a, b) => a - b)
            )
            assert.equal(geometryScale.angularStep, trace.rangeSplitterAngularStep)
            assert.equal(geometryScale.deltaU, trace.rangeSplitterDelta[0])
        }
    }
})
