import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { resolveAnalyticExtrusionPcurveBounds } from '../../../src/mesh/sampler/geometry/bounds/toroidal-and-extrusion-bounds.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const reference = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })

/** Generates one conic extrusion whose period-open rails acquire physical seam edges during transfer. */
function makeExtrusion(shape, placement) {
    const bytes = buildPeriodicNotchedExtrusionFixture({ closedCompanion: true, major: 4.1, minor: 2.51, seam: 0.43, ...shape })
    if (!placement) return bytes
    const source = new TextDecoder().decode(bytes)
    const faceId = Number(source.match(/#(\d+)\s*=\s*ADVANCED_FACE/)[1])
    return buildStepFaceSubsetFixture(source, faceId, placement)
}

test('periodic extrusion bounds use the composed wire and the reference conic grid before meshing', async () => {
    const controls = [
        [makeExtrusion({}), { linearUnit: 'inch', linearDeflection: 0.00179, angularDeflection: 0.419 }],
        [makeExtrusion({ faceSameSense: false }, { permutation: [1, 2, 0], translation: [0.5, -0.625, 0.37] }), { linearUnit: 'millimeter' }],
        [makeExtrusion({ seam: 0.93, major: 8.2, minor: 5.02, height: 7.4 }), { linearUnit: 'inch' }],
        [makeExtrusion({ axis: [1, 2, 3] }), { linearUnit: 'centimeter', angularDeflection: 0.31 }],
        [makeExtrusion({ circle: true, axis: [-2, 3, 1], seam: 0.63 }), { linearUnit: 'inch' }],
        [buildPeriodicNotchedExtrusionFixture({ curvedTrim: true, axis: [0.3, 0.53, 0.79], seam: 1.7 }), { linearUnit: 'inch' }]
    ]
    for (const [bytes, parameters] of controls) {
        const expected = (await reference).ReadStepFile(bytes, parameters)
        let face, settings
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Observes the public importer's actual job and leaves the meshing algorithms in control of its output. */
                async runMeshJobs(jobs, run) {
                    const job = structuredClone(jobs[0])
                    face = job.faces[0]
                    settings = job.options.meshingSettings
                    return Promise.all(jobs.map(run))
                }
            }
        })
        const trace = (await diagnostic).ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [face.id],
            traceFullShape: true,
            traceOnly: true,
            recordOutputFaces: true,
            recordOriginalMeshingPass: true
        })
        assert.equal(trace.success, true)
        const record = trace.trace.faces.find((entry) => entry.faceId === face.id)
        const scale = settings.lengthUnitScale
        const options = { ...settings, workingLengthScale: scale, workingUvOutput: true }
        const range = resolveAnalyticExtrusionPcurveBounds(face, AnalyticGeometry.describeSurface(face.surface.entity), options)
        assert.deepEqual([range.uMin, range.vMin], record.boundingBoxSurfaceRangeMin)
        assert.deepEqual([range.uMax, range.vMax], record.boundingBoxSurfaceRangeMax)
        const box = WorkingSurfaceBounds.resolveBounds([face], scale, AffineTransform.identity(), options)
        assert.deepEqual(box.min.map((value) => value - record.boundingBoxGap), record.boundingBoxMin)
        assert.deepEqual(box.max.map((value) => value + record.boundingBoxGap), record.boundingBoxMax)
        assert.equal(settings.workingLinearDeflection, trace.trace.meshingSettings.linearDeflection)
        assert.deepEqual(actual, expected)
    }
})
