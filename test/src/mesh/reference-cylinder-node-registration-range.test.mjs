import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { assertCylinderClassifierWire, assertCylinderUvTriangles } from './reference-public-cylinder-replay-test-helpers.mjs'
import { createOrderedCylinderNodeRegistry } from '../../../src/mesh/sampler/cylinder/boundary-pcurves.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

test('cylindrical frontier registration consumes the adjusted range of the original meshing pass', () => {
    const geometries = [
        { radius: 1.3, height: 7.1, firstAngle: 0.45, secondAngle: 1.2 },
        { radius: 2.1, height: 4.3, rotated: true, firstAngle: 0.22, secondAngle: 2.2, holes: [{ startAngle: 0.8, endAngle: 1.36 }] }
    ]
    for (const geometry of geometries) {
        const bytes = buildSeparateCircularCylinderFixture(geometry)
        for (const [linearUnit, sourceScaleV] of [
            ['millimeter', 1],
            ['meter', 0.001]
        ]) {
            const result = reference.ReadStepFileWithTrace(
                bytes,
                { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.006 * sourceScaleV, angularDeflection: 0.7 },
                { faceIds: [12], recordOriginalMeshingPass: true, traceFullShape: true, traceOnly: true, recordPcurvePolygons: true }
            )
            assert.equal(result.trace.faces.length, 1)
            const face = result.trace.faces[0]
            const [uMin, vMin] = face.rangeSplitterRangeMin
            const [uMax, vMax] = face.rangeSplitterRangeMax
            const [deltaU, deltaV] = face.rangeSplitterDelta
            // Registration runs after parameter range adjustment. Only the support radius and the adjusted face basis are needed from this point.
            const scale = {
                rangeU: [uMin, uMax],
                domainBoundsU: [uMin, uMax],
                domainBoundsV: [vMin, vMax],
                computedVRange: vMax - vMin,
                sourceScaleV,
                deltaU,
                deltaV
            }
            const registry = createOrderedCylinderNodeRegistry(
                { radius: geometry.radius },
                [],
                { faceTolerance: face.faceTolerance },
                scale
            )
            const documentUvs = face.uvNodes.map(([u, v]) => [u, v / sourceScaleV])
            assert.ok(documentUvs.length > 0)
            documentUvs.forEach((uv, index) => assert.equal(registry.register(uv), index))
            const edgeNodes = face.edgePolygons.flatMap((polygon) => polygon.nodes)
            assert.equal(new Set(edgeNodes).size, documentUvs.length)
            assert.ok(edgeNodes.length > documentUvs.length)
            for (const index of edgeNodes) {
                assert.equal(registry.register(documentUvs[index]), index)
            }
        }
    }
})

test('a complete cylindrical wire registers its physical polygons once in the adjusted face basis', async (t) => {
    const stock = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const previousFace = process.env.TRACE_CAD_CYLINDER_MULTIWIRE
    const previousResult = Object.getOwnPropertyDescriptor(globalThis, '__cylinderMultiwireDebugResult')
    t.after(() => {
        if (previousFace === undefined) {
            delete process.env.TRACE_CAD_CYLINDER_MULTIWIRE
        } else {
            process.env.TRACE_CAD_CYLINDER_MULTIWIRE = previousFace
        }
        if (previousResult) {
            Object.defineProperty(globalThis, '__cylinderMultiwireDebugResult', previousResult)
        } else {
            delete globalThis.__cylinderMultiwireDebugResult
        }
    })
    process.env.TRACE_CAD_CYLINDER_MULTIWIRE = '*'
    for (const rotated of [false, true]) {
        const bytes = buildSeparateCircularCylinderFixture({
            radius: 3.7,
            height: 6.9,
            faceSameSense: !rotated,
            rotated,
            includeCircularBounds: false,
            holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4, splineRails: rotated }]
        })
        for (const [linearUnit, scale] of [
            ['millimeter', 1],
            ['inch', 1 / 25.4],
            ['meter', 0.001]
        ]) {
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.006 * scale,
                angularDeflection: 0.7
            }
            const expected = stock.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            const { trace } = reference.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [12],
                recordOriginalMeshingPass: true,
                traceFullShape: true,
                traceOnly: true,
                recordPcurvePolygons: true
            })
            assert.equal(trace.faces.length, 1)
            const computedFace = trace.faces[0]
            delete globalThis.__cylinderMultiwireDebugResult
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
            const source = globalThis.__cylinderMultiwireDebugResult
            assert.equal(source.wires.length, 1)
            assert.deepStrictEqual(
                source.wires[0].replay.edgePolygons,
                computedFace.edgePolygons.map((polygon) => polygon.nodes)
            )
            assertCylinderClassifierWire({ source, computedFace })
            assertCylinderUvTriangles({ source, computedFace })
        }
    }
})
