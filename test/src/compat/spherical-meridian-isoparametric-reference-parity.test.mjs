import { PlacedTopologyBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import { SphericalFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/spherical-face-bounds.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a spherical lune from two independently oriented meridians with optional equatorial splits. */
function buildMeridianFixture(radius, gap, permutation, { azimuth = 0, split = 0, sameSense = true, translation = [1.3, -2.7, 4.1] } = {}) {
    const records = []
    /** Adds one STEP entity to the model. */
    function add(body) {
        const ref = `#${records.length + 1}`
        records.push(`${ref}=${body};`)
        return ref
    }
    /** Appends a 3D point or direction. */
    const coordinates = (type, values) => add(`${type}('',(${values.join(',')}))`)
    const origin = coordinates('CARTESIAN_POINT', [0, 0, 0])
    /** Places a spherical support or circle at the common center. */
    const frame = (normal, xAxis) =>
        add(`AXIS2_PLACEMENT_3D('',${origin},${coordinates('DIRECTION', normal)},${coordinates('DIRECTION', xAxis)})`)
    const sphere = add(`SPHERICAL_SURFACE('',${frame([0, 0, 1], [1, 0, 0])},${radius})`)
    /** Creates one shared topological point. */
    const vertex = (point) => add(`VERTEX_POINT('',${coordinates('CARTESIAN_POINT', point)})`)
    const south = vertex([0, 0, -radius])
    const north = vertex([0, 0, radius])
    /** Emits edges in wire traversal order while keeping the circle's increasing range. */
    function meridian(longitude, forward, subdivide) {
        const radial = [Math.cos(longitude), Math.sin(longitude), 0]
        const normal = [Math.sin(longitude), -Math.cos(longitude), 0]
        const circle = add(`CIRCLE('',${frame(normal, radial)},${radius})`)
        const points = [south, ...(subdivide ? [vertex(radial.map((coordinate) => coordinate * radius))] : []), north]
        const edges = points.slice(1).map((end, index) => {
            const edge = add(`EDGE_CURVE('',${points[index]},${end},${circle},.T.)`)
            return add(`ORIENTED_EDGE('',*,*,${edge},.${forward ? 'T' : 'F'}.)`)
        })
        return forward ? edges : edges.reverse()
    }
    const edges = [...meridian(azimuth - gap, true, split > 0), ...meridian(azimuth, false, split > 1)]
    const wire = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_BOUND('',${wire},.T.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${sphere},.${sameSense ? 'T' : 'F'}.)`)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;
${records.join('\n')}
ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, Number(face.slice(1)), { translation, permutation })
}

for (const radius of [0.7, 3.1]) {
    for (const gap of [0.07, 0.31]) {
        for (const permutation of [[0, 1, 2], [1, 2, 0]]) {
            test(`spherical meridians retain reference isoparametric projection: ${radius}, ${gap}, ${permutation}`, async () => {
                const bytes = buildMeridianFixture(radius, gap, permutation)
                for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: radius * 0.01 * scale,
                        angularDeflection: 0.37
                    }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                }
            })
        }
    }
}

/** Captures transferred topology and the original job settings before sampling. */
async function captureJob(bytes, parameters) {
    let job
    await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Retains the ordinary importer's mesh job. */
            async runMeshJobs(jobs) {
                job = jobs[0]
                return jobs.map((entry) => ({ ...entry, mesh: null }))
            }
        }
    })
    return job
}

test('rotating and splitting a lune preserves the reference trimmed sphere box and registered nodes', async () => {
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const diagnostic = await createRequire(import.meta.url)(modulePath)({ print() {}, printErr() {} })
    const dist = await referencePromise
    const parameters = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.01, angularDeflection: 0.72 }
    for (const variant of [
        { azimuth: 0 },
        { azimuth: 0.35 },
        { azimuth: 0.35, split: 1 },
        { azimuth: 0.35, split: 2 },
        { azimuth: 0.35, sameSense: false },
        { azimuth: 1.87, permutation: [2, 0, 1] }
    ]) {
        const permutation = variant.permutation ?? [0, 1, 2]
        const localBytes = buildMeridianFixture(2, 0.7, [0, 1, 2], { ...variant, translation: [0, 0, 0] })
        const local = await captureJob(localBytes, parameters)
        const bytes = buildMeridianFixture(2, 0.7, permutation, { ...variant, translation: [0, 0, 0] })
        const job = await captureJob(bytes, parameters)
        const face = job.faces[0]
        const reference = diagnostic.ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [face.id],
            outputFaceIds: [1],
            traceOnly: true,
            traceFullShape: true,
            recordOriginalMeshingPass: true,
            recordOutputFaces: true,
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        })
        assert.equal(reference.success, true)
        const computedFace = reference.trace.faces[0]
        const range = SphericalFaceBounds.resolveFacePcurveRange(face, AnalyticGeometry.describeSurface(face.surface.entity))
        assert.deepEqual([range.uMin, range.vMin], computedFace.boundingBoxSurfaceRangeMin)
        assert.deepEqual([range.uMax, range.vMax], computedFace.boundingBoxSurfaceRangeMax)
        const matrix = permutation.map((sourceAxis) => [0, 1, 2].map((axis) => Number(axis === sourceAxis)).concat(0))
        matrix.push([0, 0, 0, 1])
        const placed = PlacedTopologyBounds.resolvePlacedTopologyBounds({ faces: local.faces }, matrix)
        for (const box of [MeshingBounds.resolveFaceBox(face), placed]) {
            assert.deepEqual(box.min.map((value) => value - computedFace.boundingBoxGap), computedFace.boundingBoxMin)
            assert.deepEqual(box.max.map((value) => value + computedFace.boundingBoxGap), computedFace.boundingBoxMax)
        }
        const stored = reference.trace.outputFaces[0]
        const sample = SurfaceSampler.sample(face, job.options.meshingSettings)
        assert.deepEqual(sample.workingUnitPositions, stored.points)
        assert.deepEqual(sample.indices, stored.triangles.flat())
        assert.deepEqual(await ReadStepFile(bytes, parameters), dist.ReadStepFile(bytes, parameters))
    }
})
