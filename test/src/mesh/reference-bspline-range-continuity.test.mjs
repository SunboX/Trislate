import assert from 'node:assert/strict'
import test from 'node:test'

import { hasSingleBsplineContinuityInterval } from '../../../src/mesh/sampler/bspline/grids/trimmed-grid-controls.mjs'

test('reference interval continuity distinguishes C3, CN, periodic curves and trims within one span', () => {
    const knots = [0, 0, 0, 0, 0, 0, 0.25, 0.75, 1, 1, 1, 1, 1, 1]
    assert.equal(hasSingleBsplineContinuityInterval(5, knots, 0, 1, false), true)
    assert.equal(hasSingleBsplineContinuityInterval(4, knots, 0, 1, false), false)
    assert.equal(hasSingleBsplineContinuityInterval(5, knots, 0, 1, true), false)
    assert.equal(hasSingleBsplineContinuityInterval(3, knots, 0.3, 0.7, false), true)
    assert.equal(hasSingleBsplineContinuityInterval(5, [...knots, 0.25], 0, 1, false), false)
    // The expanded knot vector includes neighboring periods. The adaptor uses the stored knots.
    assert.equal(hasSingleBsplineContinuityInterval(3, [-1, -1, -1, 0, 0, 0, 1, 1, 1, 2, 2, 2], 0, 1, true), true)
})
