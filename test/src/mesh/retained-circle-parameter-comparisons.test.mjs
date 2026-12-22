import { CircleSampleParameters } from '../../../src/mesh/sampler/sampling/circular-sample-parameters.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Builds a circle descriptor with a complete frame for provenance comparisons.
 * @param {number} radius Circle radius.
 * @returns {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} Circle descriptor.
 */
function createCircle(radius) {
    return { radius, origin: [0.5, -0, 2.25], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
}

test('retained circular parameters require the same radius and frame components', () => {
    const circle = createCircle(1.5)
    const point = [2, 0.125, 2.25]
    CircleSampleParameters.retainEvaluatedParameter(point, circle, 0.75)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, circle), 0.75)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, createCircle(1.5)), 0.75)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, createCircle(1.25)), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...createCircle(1.5), yAxis: [0, 1, 1e-9] }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...createCircle(1.5), zAxis: [0, 0] }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { ...createCircle(1.5), xAxis: null }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, { radius: 1.5 }), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, null), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(point, undefined), null)
    assert.equal(CircleSampleParameters.getRetainedParameter([2, 0.125, 2.25], circle), null)
    point[1] = 0.25
    assert.equal(CircleSampleParameters.getRetainedParameter(point, circle), null)
})

test('copied circular samples keep their parameter for identical, signed-zero and NaN coordinate clones', () => {
    const circle = createCircle(3)
    const source = [-0, 0.125, 8]
    CircleSampleParameters.retainEvaluatedParameter(source, circle, 1.25)
    const identical = CircleSampleParameters.copyRetainedParameter(source, source.slice())
    const positiveZero = CircleSampleParameters.copyRetainedParameter(source, [0, 0.125, 8])
    const changed = CircleSampleParameters.copyRetainedParameter(source, [0, 0.5, 8])
    assert.equal(CircleSampleParameters.getRetainedParameter(identical, circle), 1.25)
    assert.equal(CircleSampleParameters.getRetainedParameter(positiveZero, circle), 1.25)
    assert.equal(CircleSampleParameters.getRetainedParameter(changed, circle), 1.25)
    assert.ok(Object.is(identical[0], -0))
    assert.ok(Object.is(positiveZero[0], 0))
    // A later edit of one clone invalidates only that clone's own snapshot.
    positiveZero[2] = 9
    assert.equal(CircleSampleParameters.getRetainedParameter(positiveZero, circle), null)
    assert.equal(CircleSampleParameters.getRetainedParameter(identical, circle), 1.25)
    assert.equal(CircleSampleParameters.getRetainedParameter(source, circle), 1.25)

    // NaN never equals its snapshot, so the stale provenance is not copied.
    const invalid = [NaN, 1, 2]
    CircleSampleParameters.retainEvaluatedParameter(invalid, circle, 2)
    const invalidCopy = CircleSampleParameters.copyRetainedParameter(invalid, [NaN, 1, 2])
    assert.equal(CircleSampleParameters.getRetainedParameter(invalidCopy, circle), null)
})
