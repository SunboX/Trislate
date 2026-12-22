import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { PlacedTopologyBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import { SphericalFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/spherical-face-bounds.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})
const shipping = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

/** Builds a shared rail whose owning cylinder and sphere each introduce their own seam. */
function buildCap(axis, shape = {}) {
    return buildSeparateCircularCylinderFixture({
        faceSameSense: true,
        holes: [{ startAngle: 0.8, endAngle: 1.3, splineRails: true }],
        sphericalCap: { axis },
        ...shape
    })
}

test('shape bounds use each transferred circular pcurve interval before setting relative deflection', async () => {
    const axis = [0.36, -0.42, 0.79]
    const geometry = { radius: 3.68, rotated: true, firstAngle: 0.22, secondAngle: 1.85 }
    const oblique = buildCap(axis, geometry)
    const shorter = buildCap([0.57, 0.13, 0.81], { radius: 3.15, height: 4.1, scale: 1.15 })
    const controls = [
        [oblique, 'millimeter', 0.003, 0.84],
        [oblique, 'centimeter', 0.002, 0.53],
        [shorter, 'inch', 0.0018, 0.71]
    ]
    for (const [bytes, linearUnit, linearDeflection, angularDeflection] of controls) {
        const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection, angularDeflection }
        let face, faces, settings
        const result = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Reads the same transferred face ordering and working units used by a real mesh job. */
                async runMeshJobs(jobs, run) {
                    const job = structuredClone(jobs[0])
                    settings = job.options.meshingSettings
                    faces = job.faces
                    face = faces.find((candidate) => AnalyticGeometry.describeSurface(candidate.surface.entity)?.type === 'sphere')
                    return [await run(job)]
                }
            }
        })
        const traceOptions = {
            faceIds: [face.id],
            recordOriginalMeshingPass: true,
            traceOnly: true,
            traceFullShape: true,
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordControlNodeDecisions: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        }
        const traceResult = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, traceOptions)
        assert.equal(traceResult.success, true)
        const record = traceResult.trace.faces.find((entry) => entry.faceId === face.id)
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const scale = settings.lengthUnitScale
        const range = SphericalFaceBounds.resolveFacePcurveRange(face, surface, { ...settings, workingLengthScale: scale })
        assert.deepEqual([range.uMin, range.vMin], record.boundingBoxSurfaceRangeMin)
        assert.deepEqual([range.uMax, range.vMax], record.boundingBoxSurfaceRangeMax)
        const working = { ...surface, radius: surface.radius * scale, origin: surface.origin.map((value) => value * scale) }
        const box = SphericalFaceBounds.resolveSphericalRangeBoundingBox(working, range)
        assert.deepEqual(box.min.map((value) => value - record.boundingBoxGap), record.boundingBoxMin)
        assert.deepEqual(box.max.map((value) => value + record.boundingBoxGap), record.boundingBoxMax)
        const shape = traceResult.trace.meshingSettings
        if (linearUnit === 'millimeter') {
            const standalone = MeshingBounds.resolveFaceBox(face)
            const shared = MeshingBounds.resolveFaceBox(face, { pcurveBoundingFaces: faces })
            const isolatedBytes = buildCap(axis, { ...geometry, includeCylinder: false })
            const isolatedTrace = (await diagnostic).ReadStepFileWithTrace(isolatedBytes, parameters, traceOptions)
            assert.equal(isolatedTrace.success, true)
            const isolatedFace = isolatedTrace.trace.faces.find((entry) => entry.faceId === face.id)
            assert.deepEqual(standalone.min.map((value) => value - isolatedFace.boundingBoxGap), isolatedFace.boundingBoxMin)
            assert.deepEqual(standalone.max.map((value) => value + isolatedFace.boundingBoxGap), isolatedFace.boundingBoxMax)
            assert.notDeepEqual(standalone.max, shared.max)
            assert.deepEqual(shared.max, box.max)
            assert.deepEqual(MeshingBounds.resolveFaceBox(face), standalone)
            for (const raw of [
                MeshingBounds.resolveFacesBox(faces),
                PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces }, AffineTransform.identity()),
                WorkingSurfaceBounds.resolveBounds(faces, scale)
            ]) {
                assert.deepEqual(raw.min.map((value) => value - shape.boundingBoxGap), shape.boundingBoxMin)
                assert.deepEqual(raw.max.map((value) => value + shape.boundingBoxGap), shape.boundingBoxMax)
            }
        }
        const budget = shape.linearDeflection
        assert.equal(settings.workingLinearDeflection, budget)
        const expected = (await shipping).ReadStepFile(bytes, parameters)
        assert.deepEqual(result, expected)
        const absolute = await ReadStepFile(bytes, { ...parameters, linearDeflectionType: 'absolute_value', linearDeflection: budget })
        assert.deepEqual(absolute, expected)
    }
})
