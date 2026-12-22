import { BsplineSampleParameters } from '../../../src/mesh/sampler/bspline/sample-parameters.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveBsplineEdgeParameterOverride } from '../../../src/mesh/sampler/sampling/overrides/bspline-parameter.mjs'

test('one shared topological vertex retains distinct parameters on both incident B-spline curves', () => {
    const firstCurve = {}
    const secondCurve = {}
    const vertex = [1, 2, 3]
    BsplineSampleParameters.retainParameter(vertex, firstCurve, 0)
    BsplineSampleParameters.retainParameter(vertex, secondCurve, 2)
    const cloned = BsplineSampleParameters.copyRetainedParameter(vertex, vertex.slice())
    assert.equal(BsplineSampleParameters.getRetainedParameter(cloned, firstCurve), 0)
    assert.equal(BsplineSampleParameters.getRetainedParameter(cloned, secondCurve), 2)
    cloned[0] += 1
    assert.equal(BsplineSampleParameters.getRetainedParameter(cloned, firstCurve), null)
    assert.equal(BsplineSampleParameters.getRetainedParameter(vertex, firstCurve), 0)
})

test('serialized shared B-spline parameters follow reversed topological edge orientation', () => {
    const settings = structuredClone({ edgePointOverrides: new Map([[1, {
        start: [0, 0, 0], end: [1, 0, 0], points: [[0, 0, 0], [1, 0, 0]], parameters: [3, 4]
    }]]) })
    const edge = { id: 1, curveType: 'B_SPLINE_CURVE_WITH_KNOTS', start: [1, 0, 0], end: [0, 0, 0] }
    assert.deepEqual(resolveBsplineEdgeParameterOverride(edge, settings, [[1, 0, 0], [0, 0, 0]]), [4, 3])
})
