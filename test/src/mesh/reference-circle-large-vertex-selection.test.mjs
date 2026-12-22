import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('reference circle selection indexes large point sets without argument expansion', () => {
    const points = Array.from({ length: 200000 }, (_unused, index) => [index % 997, Math.floor(index / 997)])
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    assert.ok(selector)
    selector.bindTriangleNodes(1, [0, 1, 997])
    assert.deepEqual(selector.selectTriangleIds([0.2, 0.2]), [1])
    assert.deepEqual(selector.selectTriangleIds([900, 190]), [])
})
