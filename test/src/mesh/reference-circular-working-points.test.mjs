import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { retainTransferredCircularPolygon } from '../../../src/mesh/sampler/periodic/circular-working-polygon.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('circular polygon copies keep an independent parameter on substituted and re-registered vertices', () => {
    const circle = { type: 'circle', xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], origin: [0, 0, 0], radius: 2 }
    const samples = AnalyticCurveTessellation.sampleCircleWithCount(circle, [2, 0, 0], 8, false, [0, 2, 0], Math.PI / 2, 8, 0, Math.PI / 2, 1)
    const source = samples[3]
    const parameter = CircleSampleParameters.getRetainedParameter(source, circle)
    const first = CircleSampleParameters.copyRetainedParameter(source, source.slice())
    const second = CircleSampleParameters.copyRetainedParameter(first, first.slice())
    const vertex = CircleSampleParameters.copyRetainedParameter(source, [3, 4, 5])
    assert.equal(CircleSampleParameters.getRetainedParameter(vertex, circle), parameter)
    CircleSampleParameters.retainParameter(first, circle, 7)
    assert.equal(CircleSampleParameters.getRetainedParameter(source, circle), parameter)
    assert.equal(CircleSampleParameters.getRetainedParameter(second, circle), parameter)
    assert.equal(CircleSampleParameters.getRetainedParameter(first, circle), 7)
    second[1] += 1
    vertex[0] += 1
    assert.equal(CircleSampleParameters.getRetainedParameter(second, circle), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(vertex, circle), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(source, circle), parameter)
})

for (const frame of [
    { xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
    { xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0] }
]) {
    test(`circular polygons preserve the transferred positions in frame ${JSON.stringify(frame)}`, async () => {
        const reference = await referencePromise
        for (const radius of [0.55, 2.3]) {
            const circle = { type: 'circle', ...frame, origin: [1.37, -2.19, 0.71], radius }
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const settings = { linearDeflection: 0.003, angularDeflection: 0.5, minimumCurveLength: 0.0003, lengthUnitScale: scale }
                for (const [first, last] of [[0.23, 2.7], [Math.PI, 3 * Math.PI], [0, 2 * Math.PI]]) {
                    const expected = reference.TraceCircularCurveTessellation({
                        frame: { ...frame, origin: circle.origin.map((value) => value * scale) },
                        radius: radius * scale, first, last,
                        linearDeflection: settings.linearDeflection * scale,
                        angularDeflection: settings.angularDeflection,
                        minimumLength: settings.minimumCurveLength * scale
                    })
                    assert.equal(expected.success, true)
                    const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, last - first, settings)
                    const points = AnalyticCurveTessellation.sampleCircleWithCount(
                        circle, AnalyticGeometry.evaluateCirclePoint(circle, first), count, false,
                        AnalyticGeometry.evaluateCirclePoint(circle, last), last - first, count, first, last, scale
                    )
                    assert.deepEqual(points.map((point) => CircleSampleParameters.getRetainedParameter(point, circle)), expected.parameters)
                    for (let index = 1; index < points.length - 1; index += 1) {
                        assert.deepEqual(WorkingPoint.read(points[index], scale), expected.points[index],
                            JSON.stringify({ radius, scale, first, last, index }))
                    }
                }
            }
        }
    })
}


test('incident polygons reuse interior points of a circle only within the same private transfer scale', async (t) => {
    const reference = await referencePromise
    const entity = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(1.37,-2.19,0.71));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CIRCLE('',#4,2.3);ENDSEC;END-ISO-10303-21;`)).entities.get(5)

    withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const circle = AnalyticGeometry.describeCurve(entity)
        const evaluate = AnalyticGeometry.evaluateCirclePoint
        const calls = t.mock.method(AnalyticGeometry, 'evaluateCirclePoint')
        for (const scale of [1 / 25.4, 1, 1 / 25.4]) {
            const expected = reference.TraceCircularCurveTessellation({
                frame: { ...circle, origin: circle.origin.map((value) => value * scale) },
                radius: circle.radius * scale, first: 0.3, last: 2.7,
                linearDeflection: 0.003 * scale, angularDeflection: 0.5, minimumLength: 0.0003 * scale
            })
            assert.equal(expected.success, true)
            const values = expected.parameters.map((parameter) => evaluate(circle, parameter))
            const edge = { curve: entity, start: values[0], end: values.at(-1) }
            for (let occurrence = 0; occurrence < 2; occurrence += 1) {
                const points = values.map((point) => point.slice())
                const previous = calls.mock.callCount()
                retainTransferredCircularPolygon(edge, points, { lengthUnitScale: scale }, expected.parameters)
                assert.equal(calls.mock.callCount() - previous, occurrence === 0 ? points.length - 2 : 0)
                for (let i = 1; i < points.length - 1; i += 1) {
                    assert.deepEqual(WorkingPoint.read(points[i], scale), expected.points[i])
                }
            }
        }

        StepMeshingScope.exposeGeometry()
        circle.radius *= 2
        const points = [[1, 0, 0], [1, 2, 0], [2, 0, 0]]
        const edge = { curve: entity, start: points[0], end: points[2] }
        const previous = calls.mock.callCount()
        retainTransferredCircularPolygon(edge, points, { lengthUnitScale: 1 }, [0, 0.3, 1])
        assert.equal(calls.mock.callCount() - previous, 1)
        assert.deepEqual(WorkingPoint.read(points[1], 1), evaluate(circle, 0.3))
    }))
})

test('one private circular walk transfers the reference edge stations once in either orientation', async (t) => {
    const reference = await referencePromise
    const entity = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CIRCLE('',#4,2.3);ENDSEC;END-ISO-10303-21;`)).entities.get(5)
    withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const circle = AnalyticGeometry.describeCurve(entity)
        const surface = { ...circle, type: 'plane' }
        const calls = t.mock.method(AnalyticGeometry, 'evaluateCirclePoint')
        for (const scale of [1, 25.4]) {
            for (const reversed of [false, true]) {
                const settings = { linearDeflection: 0.003, angularDeflection: 0.5, minimumCurveLength: 0.0003, lengthUnitScale: scale }
                const edge = {
                    id: 1,
                    curveType: 'CIRCLE',
                    curve: entity,
                    curveMatchesEdgeOrientation: !reversed,
                    start: reversed ? [0, 2.3, 0] : [2.3, 0, 0],
                    end: reversed ? [2.3, 0, 0] : [0, 2.3, 0]
                }
                const expected = reference.TraceCircularCurveTessellation({
                    frame: circle,
                    radius: circle.radius * scale,
                    first: 0,
                    last: Math.PI / 2,
                    linearDeflection: settings.linearDeflection * scale,
                    angularDeflection: settings.angularDeflection,
                    minimumLength: settings.minimumCurveLength * scale
                })
                assert.equal(expected.success, true)
                // Resolve the geometric analysis projection before counting the edge tessellator evaluation.
                CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
                const before = calls.mock.callCount()
                const polygon = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
                // Mesh deflection checks both endpoints. Interior stations need a separate working point evaluation only when units differ.
                assert.equal(calls.mock.callCount() - before, 2 + (polygon.length - 2) * (scale === 1 ? 1 : 2))
                const ordered = reversed ? polygon.toReversed() : polygon
                assert.deepEqual(ordered.map((point) => CircleSampleParameters.getRetainedParameter(point, circle)), expected.parameters)
                assert.deepEqual(ordered.slice(1, -1).map((point) => WorkingPoint.read(point, scale)), expected.points.slice(1, -1))
                assert.deepEqual(WorkingPoint.read(polygon[0], scale), edge.start.map((value) => value * scale))
                assert.deepEqual(WorkingPoint.read(polygon.at(-1), scale), edge.end.map((value) => value * scale))
            }
        }
        // Diagnostic code can edit a frame or point after an earlier successful read.
        const first = CircleSampleParameters.retainParameter([2.3, 0, 0], circle, 0)
        assert.equal(CircleSampleParameters.getRetainedParameter(first, circle), 0)
        StepMeshingScope.exposeGeometry()
        circle.xAxis[1] = NaN
        assert.equal(CircleSampleParameters.getRetainedParameter(first, circle), null)
    }))
})
