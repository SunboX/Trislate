import { WorkingExtrusionGeometry } from '../../../src/mesh/sampler/extrusion/working-geometry.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { DenseExtrusionStrips } from '../../../src/mesh/sampler/extrusion/dense-strips.mjs'
import { ExtrusionPolygonBoundary } from '../../../src/mesh/sampler/extrusion/boundaries/complex-polygon/complex-polygon-boundary.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { resolvePeriodicBsplineExtrusionPcurveBounds } from '../../../src/mesh/sampler/geometry/bounds/analytic-extrusion-pcurve-bounds.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const stock = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const wall = 30
const cap = 34
const unseamedWall = 39

/**
 * Builds a periodic cubic extrusion with either an explicit shared seam or two separate closed rails.
 * @param {{permutation?: number[], translation?: number[]}} placement Rigid transformation applied to the authored geometry.
 * @param {boolean} [separateRails=false] Use two rail bounds and let the transfer construct the missing seam.
 * @returns {Uint8Array} STEP surface model containing the selected wall topology.
 */
function closedSplineExtrusion(placement, separateRails = false) {
    const geometry = `
#1=DIRECTION('',(0.,0.,1.));
#2=VECTOR('',#1,1.);
#3=CARTESIAN_POINT('',(0.,0.,0.));
#4=DIRECTION('',(1.,0.,0.));
#5=AXIS2_PLACEMENT_3D('',#3,#1,#4);
#6=PLANE('',#5);
#7=CARTESIAN_POINT('',(-2.,0.,0.));
#8=CARTESIAN_POINT('',(3.,-3.,0.));
#9=CARTESIAN_POINT('',(3.,3.,0.));
#10=B_SPLINE_CURVE_WITH_KNOTS('',3,(#7,#8,#9,#7),.UNSPECIFIED.,.T.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
#11=CARTESIAN_POINT('',(-2.,0.,2.));
#12=CARTESIAN_POINT('',(3.,-3.,2.));
#13=CARTESIAN_POINT('',(3.,3.,2.));
#14=B_SPLINE_CURVE_WITH_KNOTS('',3,(#11,#12,#13,#11),.UNSPECIFIED.,.T.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
#15=VERTEX_POINT('',#7);
#16=VERTEX_POINT('',#11);
#17=EDGE_CURVE('',#15,#15,#10,.T.);
#18=EDGE_CURVE('',#16,#16,#14,.T.);
#19=LINE('',#7,#2);
#20=EDGE_CURVE('',#15,#16,#19,.T.);
#21=SURFACE_OF_LINEAR_EXTRUSION('',#10,#2);
#22=ORIENTED_EDGE('',*,*,#17,.T.);
#23=ORIENTED_EDGE('',*,*,#20,.T.);
#24=ORIENTED_EDGE('',*,*,#18,.F.);
#25=ORIENTED_EDGE('',*,*,#20,.F.);
#28=EDGE_LOOP('',(#22,#23,#24,#25));
#29=FACE_BOUND('',#28,.T.);
#${wall}=ADVANCED_FACE('',(#29),#21,.T.);
#31=ORIENTED_EDGE('',*,*,#17,.T.);
#32=EDGE_LOOP('',(#31));
#33=FACE_BOUND('',#32,.T.);
#${cap}=ADVANCED_FACE('',(#33),#6,.T.);
#35=EDGE_LOOP('',(#22));
#36=EDGE_LOOP('',(#24));
#37=FACE_BOUND('',#35,.T.);
#38=FACE_BOUND('',#36,.T.);
#${unseamedWall}=ADVANCED_FACE('',(#37,#38),#21,.T.);`
    return buildStepFaceSubsetFixture(geometry, separateRails ? unseamedWall : [cap, wall], placement, { lengthPrecision: 3.214567891e-4 })
}

test('closed extrusion rails retain both UV seam endpoints under coarse deflection', async () => {
    const referenceBuild = await stock
    const traced = await diagnostic
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 15, angularDeflection: 3 }
    for (const placement of [{}, { permutation: [2, 0, 1] }]) {
        const bytes = closedSplineExtrusion(placement, true)
        const { trace } = traced.ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [unseamedWall],
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            traceOnly: true
        })
        const face = trace.faces.find((entry) => entry.faceId === unseamedWall)
        for (const edgeId of [17, 18]) {
            const { nodes } = face.edgePolygons.find((edge) => edge.edgeId === edgeId)
            assert.equal(nodes.length, 2)
            assert.deepStrictEqual(face.points[nodes[0]], face.points[nodes[1]])
            assert.notDeepStrictEqual(face.uvNodes[nodes[0]], face.uvNodes[nodes[1]])
        }
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), referenceBuild.ReadStepFile(bytes, parameters))
    }
})

test('a periodic cubic extrusion retains both seam pcurves and its physical single-span splitter grid', async () => {
    const referenceBuild = await stock
    const traced = await diagnostic
    for (const placement of [{}, { permutation: [2, 0, 1] }]) {
        const bytes = closedSplineExtrusion(placement)
        for (const parameters of [
            null,
            { linearUnit: 'foot', linearDeflection: 0.0021, angularDeflection: 0.73 },
            { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.00279, angularDeflection: 0.61 }
        ]) {
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            const { trace } = traced.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [wall],
                recordOriginalMeshingPass: true,
                traceFullShape: true,
                traceOnly: true
            })
            const reference = trace.faces.find((face) => face.faceId === wall)
            assert.ok(reference.classifierWires.at(-1).length > 0 && reference.surfaceUParams.length > 0)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
            let checked = false
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Compares the transferred wire and range before running the ordinary structured-cloned mesh job. */
                    async runMeshJobs(jobs, run) {
                        const transferred = structuredClone(jobs)
                        for (const job of transferred) {
                            const face = job.faces.find((entry) => entry.id === wall)
                            if (!face) continue
                            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                            const settings = resolveFaceRepairSettings(face, job.options.meshingSettings)
                            const { uMin, vMin, uMax, vMax } = resolvePeriodicBsplineExtrusionPcurveBounds(face, surface, {
                                ...settings,
                                workingUvOutput: true
                            })
                            assert.deepStrictEqual([uMin, vMin], reference.boundingBoxSurfaceRangeMin)
                            assert.deepStrictEqual([uMax, vMax], reference.boundingBoxSurfaceRangeMax)
                            assert.equal(settings.workingLinearDeflection, trace.meshingSettings.linearDeflection)
                            const boundary = DenseExtrusionStrips.buildLinearExtrusionBoundaryLoop(face, surface, settings)
                            const working = WorkingExtrusionGeometry.buildExtrusion(surface, boundary, settings)
                            const { workingSurface, workingBoundary, workingSettings } = working
                            assert.deepStrictEqual(workingBoundary.map((sample) => sample.uv), reference.classifierWires.at(-1))
                            const { uParams, vParams } = ExtrusionPolygonBoundary.resolveParamSets(
                                workingSurface,
                                face,
                                workingSettings,
                                workingBoundary
                            )
                            assert.deepStrictEqual(uParams, reference.surfaceUParams)
                            assert.deepStrictEqual(vParams, reference.surfaceVParams)
                            checked = true
                        }
                        return Promise.all(transferred.map(async (job) => structuredClone(await run(job))))
                    }
                }
            })
            assert.equal(checked, true)
            assert.deepStrictEqual(actual, expected)
        }
    }
})
