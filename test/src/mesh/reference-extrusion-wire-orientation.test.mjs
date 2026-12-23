import { startsWithEvent } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const stock = require(path.resolve(REFERENCE_MODULE))()
const healingLog = []
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print: collectOrientation,
    printErr: collectOrientation
})

/** Collects face repair's original single-wire decision for each transferred face. */
function collectOrientation(message) {
    if (startsWithEvent(message, 'FACE_ORIENTATION|stage=single|outer=')) healingLog.push(message.endsWith('=0'))
}

test('extrusion wire orientation correction preserves projected edge state while reversing the physical wire', async () => {
    const original = await stock
    const traced = await diagnostic
    for (const reverseLoop of [false, true]) {
        for (const faceSense of [false, true]) {
            for (const boundSense of [false, true]) {
                const { bytes, faceId } = buildBsplineExtrusionWireFixture({
                    degree: reverseLoop ? 3 : 2,
                    rational: reverseLoop,
                    perturb: reverseLoop ? 0.013 : 0.00001,
                    faceSense,
                    boundSense,
                    reverseLoop
                })
                const params = reverseLoop ? { linearUnit: 'inch', linearDeflection: 0.001, angularDeflection: 1 } : null
                healingLog.length = 0
                traced.TraceStepTopology(bytes, {
                    ...params,
                    faceIds: [faceId],
                    traceHealing: true,
                    projectionPoints: [[0, 0, 0]],
                    projectionPointTolerance: 20
                })
                const expectedReversals = healingLog.slice()
                let bound
                const actual = await ReadStepFile(bytes, params, {
                    parallelMesh: {
                        async runMeshJobs(jobs, run) {
                            const transferred = structuredClone(jobs)
                            bound = transferred[0].faces[0].bounds[0]
                            return Promise.all(transferred.map(run))
                        }
                    }
                })
                assert.deepStrictEqual([bound.shellWireReversed], expectedReversals)
                const reference = traced.ReadStepFileWithTrace(bytes, params, {
                    faceIds: [faceId],
                    edgeIds: bound.edges.map((edge) => edge.id),
                    recordOriginalMeshingPass: true,
                    recordShapeHealing: true
                })
                for (const edge of bound.edges) {
                    const referenceBuild = reference.trace.edges.find(({ edgeId }) => edgeId === edge.id)
                    const projected = edge.transferredOwnerPcurve.pcurve
                    const working = projected.workingUnitPcurve ?? projected
                    assert.equal(working.type, referenceBuild.pcurveType)
                    if (working.type === 'bspline_curve') {
                        assert.equal(working.degree, referenceBuild.pcurveDegree)
                        assert.deepStrictEqual(working.controlPoints.map(([u, v]) => [u, v]), referenceBuild.pcurvePoles)
                        const knots = referenceBuild.pcurveKnots.flatMap((knot, i) => Array(referenceBuild.pcurveMultiplicities[i]).fill(knot))
                        assert.deepStrictEqual(working.knotVector, knots)
                    }
                }
                const expected = original.ReadStepFile(bytes, params)
                assert.ok(expected.meshes[0].index.array.length > 0)
                assert.deepStrictEqual(actual, expected)
            }
        }
    }
})

test('shell traversal uses the healed extrusion edge when orienting its planar neighbor', async () => {
    const original = await stock
    for (const first of [false, true]) {
        for (const sameSense of [false, true]) {
            const { bytes } = buildBsplineExtrusionWireFixture({
                degree: 2,
                perturb: 0.00001,
                faceSense: true,
                boundSense: false,
                cap: { first, sameSense }
            })
            const params = { linearUnit: 'foot', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0021, angularDeflection: 0.73 }
            const expected = original.ReadStepFile(bytes, params)
            assert.equal(expected.meshes[0].brep_faces.length, 2)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
        }
    }
})

test('extrusion pcurve validation retains physical edge tolerances and the shell bounding gap', async () => {
    const reference = await stock
    const traced = await diagnostic
    for (const linearUnit of ['millimeter', 'centimeter', 'foot']) {
        for (const boundSense of [false, true]) {
            const { bytes, faceId } = buildBsplineExtrusionWireFixture({
                degree: 3,
                rational: true,
                perturb: -0.043,
                boundSense,
                cap: { first: false, sameSense: true }
            })
            const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0021, angularDeflection: 0.73 }
            let job
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    async runMeshJobs(jobs, run) {
                        job = jobs[0]
                        return Promise.all(jobs.map(run))
                    }
                }
            })
            const edges = job.faces.find((face) => face.id === faceId).bounds[0].edges
            const referenceBuild = traced.ReadStepFileWithTrace(bytes, parameters, {
                faceIds: [faceId],
                edgeIds: edges.map((edge) => edge.id),
                recordOriginalMeshingPass: true,
                recordShapeHealing: true
            })
            const settings = job.options.meshingSettings
            for (const edge of edges) {
                const physical = referenceBuild.trace.edges.find((record) => record.edgeId === edge.id)
                assert.equal(settings.edgeToleranceById.get(edge.id), physical.edgeTolerance / settings.lengthUnitScale)
            }
            const budget = referenceBuild.trace.meshingSettings
            assert.equal(settings.boundingBoxGap, budget.boundingBoxGap / settings.lengthUnitScale)
            assert.equal(settings.workingLinearDeflection, budget.linearDeflection)
            assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, parameters))
        }
    }
})
