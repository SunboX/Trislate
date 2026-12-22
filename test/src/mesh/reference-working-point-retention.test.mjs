import { BsplineSampleParameters } from '../../../src/mesh/sampler/bspline/sample-parameters.mjs'
import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import { EllipseSampleParameters } from '../../../src/mesh/sampler/sampling/ellipse-sample-parameters.mjs'
import { cloneCurvePolygonPoint } from '../../../src/mesh/sampler/sampling/curve-polygon-point.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('copied curve evaluations keep physical vertices, independent working coordinates and signed zero', () => {
    const original = [-0, 0.125, 8]
    const scale = 1 / 25.4
    const working = [-0, 0.125 * scale, 8 * scale]
    const reference = working.slice()
    WorkingPoint.retainEvaluated(original, working, scale)
    const first = WorkingPoint.copy(original, original.slice())
    const second = WorkingPoint.copy(first, first.slice())
    working[0] = 4
    WorkingPoint.read(first, scale)[2] = 17
    assert.deepEqual(WorkingPoint.read(original, scale), reference)
    assert.deepEqual(WorkingPoint.read(second, scale), reference)
    WorkingPoint.markRetainedPhysicalVertex(first, scale)
    assert.equal(WorkingPoint.isRetainedPhysicalVertex(original, scale), false)
    assert.equal(WorkingPoint.isRetainedPhysicalVertex(second, scale), false)
    assert.equal(WorkingPoint.isRetainedPhysicalVertex(first, scale), true)
    const vertex = WorkingPoint.retain(original.slice(), [3, 4, 5], scale, null, null, true)
    WorkingPoint.copy(original, vertex)
    assert.deepEqual(WorkingPoint.read(vertex, scale), [3, 4, 5])
    assert.equal(WorkingPoint.isRetainedPhysicalVertex(vertex, scale), true)
    second[0] = 2
    assert.equal(WorkingPoint.read(second, scale), null)
    assert.deepEqual(WorkingPoint.read(first, scale), reference)
})

test('working XYZ provenance follows unchanged copies and rejects edits or another unit context', () => {
    const scale = 1 / 25.4
    const working = [0.0017, -0.0039, 0.063]
    const source = WorkingPoint.retain(working.map((value) => value / scale), working, scale)
    const copy = WorkingPoint.copy(source, source.slice())
    assert.deepEqual(WorkingPoint.read(copy, scale), working)
    assert.equal(WorkingPoint.read(copy, 1), null)
    const replacedVertex = source.map((value) => value + 0.001)
    WorkingPoint.copy(source, replacedVertex)
    assert.equal(WorkingPoint.read(replacedVertex, scale), null)
    copy[0] += 0.001
    assert.equal(WorkingPoint.read(copy, scale), null)
})

test('shared polygons restore transferred XYZ after structured cloning and reverse by occurrence', () => {
    const scale = 1 / 304.8
    const storedWorkingPoints = [[0.0017, 0.0023, -0.063], [0.0031, 0.0023, -0.063], [0.0047, 0.0023, -0.063]]
    const points = storedWorkingPoints.map((point) => point.map((value) => value / scale))
    const polygon = structuredClone({ start: points[0], end: points.at(-1), points, storedWorkingPoints, workingPointScale: scale })
    const settings = { lengthUnitScale: scale, edgePointOverrides: new Map([[1, polygon]]) }
    const edge = { id: 1, curveType: 'B_SPLINE_CURVE_WITH_KNOTS', start: polygon.start, end: polygon.end }
    const forward = EdgePointAccess.resolveEdgePointOverride(edge, settings)
    assert.deepEqual(forward.map((point) => WorkingPoint.read(point, scale)), storedWorkingPoints)
    const reverse = EdgePointAccess.resolveEdgePointOverride({ ...edge, start: polygon.end, end: polygon.start }, settings)
    assert.deepEqual(reverse.map((point) => WorkingPoint.read(point, scale)), storedWorkingPoints.toReversed())
})

test('cloned registrations retain independent locations and working coordinates through a physical edge replacement', () => {
    const location = [[1, 0, 0, 2], [0, 1, 0, -5], [0, 0, 1, 7], [0, 0, 0, 1]]
    const source = [0.25, -0, 3.5]
    const working = [0.125, -0, 1.75]
    const registered = [2.125, -5, 8.75]
    WorkingPoint.retain(source, working, 0.5, registered, location)
    const copy = WorkingPoint.copy(source, source.slice())
    const originalLocation = location.map((row) => row.slice())
    location[0][3] = 123
    registered[0] = 123
    working[0] = 123
    assert.deepEqual(WorkingPoint.readRegistered(copy, 0.5, originalLocation), [2.125, -5, 8.75])
    assert.equal(WorkingPoint.readRegistered(copy, 0.5, location), null)
    const repeated = WorkingPoint.copy(copy, copy.slice())
    WorkingPoint.markRetainedPhysicalVertex(copy, 0.5)
    WorkingPoint.retain(copy, [0.125, 0, 1.75], 0.5)
    assert.deepEqual(WorkingPoint.read(copy, 0.5), [0.125, -0, 1.75])
    assert.equal(WorkingPoint.readRegistered(copy, 0.5, originalLocation), null)
    assert.deepEqual(WorkingPoint.readRegistered(repeated, 0.5, originalLocation), [2.125, -5, 8.75])
    assert.equal(WorkingPoint.isRetainedPhysicalVertex(repeated, 0.5), false)
    WorkingPoint.retain(repeated, [0.125, 0, 1.75], 0.5)
    assert.deepEqual(WorkingPoint.read(repeated, 0.5), [0.125, 0, 1.75])
    assert.deepEqual(WorkingPoint.read(source, 0.5), [0.125, -0, 1.75])
})


test('an edge polygon clone retains each supporting curve parameter and its physical vertex independently', () => {
    const source = [0.25, -0, 0.75]
    const circle = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2 }
    const ellipse = { ...circle, majorRadius: 2, minorRadius: 1 }
    const spline = {}
    WorkingPoint.retain(source, [0.5, -0, 1.5], 2, null, null, true)
    BsplineSampleParameters.retainParameter(source, spline, 0.3, 5)
    CircleSampleParameters.retainEvaluatedParameter(source, circle, 0.7)
    EllipseSampleParameters.retainParameter(source, ellipse, 1.2)

    const copy = cloneCurvePolygonPoint(source)
    // Records of a private construction end with it, so both copies are compared before it returns.
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const copies = [copy, cloneCurvePolygonPoint(source)]
        source[0] = 4
        for (const point of copies) {
            assert.deepEqual(point, [0.25, -0, 0.75])
            assert.deepEqual(WorkingPoint.read(point, 2), [0.5, -0, 1.5])
            assert.equal(WorkingPoint.isRetainedPhysicalVertex(point, 2), true)
            assert.equal(BsplineSampleParameters.getRetainedParameter(point, spline), 0.3)
            assert.equal(BsplineSampleParameters.getRetainedInitialNodeCount(point, spline), 5)
            assert.equal(CircleSampleParameters.getRetainedParameter(point, circle), 0.7)
            assert.equal(EllipseSampleParameters.getRetainedParameter(point, ellipse), 1.2)
            point[1] = 0.2
            assert.equal(WorkingPoint.read(point, 2), null)
            assert.equal(CircleSampleParameters.getRetainedParameter(point, circle), null)
        }
    })
})
