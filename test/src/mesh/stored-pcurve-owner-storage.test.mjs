import assert from 'node:assert/strict'
import test from 'node:test'
import { createStorageCheck } from '../helpers/storage-check.mjs'
import { StoredPcurveOwner } from '../../../src/mesh/sampler/bspline/rails/stored-pcurve-owner.mjs'

/**
 * Builds an independent B-spline support with its poles as nested rows.
 * @param {number} [offset=0] Translation of every pole along the first axis.
 * @returns {object} Surface descriptor.
 */
function createSplineSurface(offset = 0) {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0.25, 1.25],
        vDomain: [0.5, 1.5],
        uKnotVector: [0.25, 0.25, 1.25, 1.25],
        vKnotVector: [0.5, 0.5, 1.5, 1.5],
        weights: null,
        controlPoints: [0.5, 1.5].map((u) => [0.5, 1.5].map((v) => [u + offset, v, 0.125]))
    }
}

/**
 * Builds an independent cylinder support.
 * @returns {object} Surface descriptor.
 */
function createCylinder() {
    return { type: 'cylinder', radius: 2.5, origin: [0.5, 1.5, 2.5], xAxis: [0.6, 0.8, 0], yAxis: [-0.8, 0.6, 0], zAxis: [0, 0, 1] }
}

/**
 * Compares two supports that differ only in one value of their first row.
 * @param {unknown} left Value in the first support.
 * @param {unknown} right Value in the second support.
 * @returns {boolean} Result of the owner comparison.
 */
function matchesWith(left, right) {
    return StoredPcurveOwner.surfacesMatchExactly({ type: 'plane', uDomain: left }, { type: 'plane', uDomain: right })
}

test('supports match through rows and nested poles without a tolerance', () => {
    assert.equal(StoredPcurveOwner.surfacesMatchExactly(createSplineSurface(), createSplineSurface()), true)
    assert.equal(StoredPcurveOwner.surfacesMatchExactly(createSplineSurface(), createSplineSurface(Number.EPSILON)), false)
    assert.equal(StoredPcurveOwner.surfacesMatchExactly(createCylinder(), createCylinder()), true)
    assert.equal(StoredPcurveOwner.surfacesMatchExactly(createCylinder(), { ...createCylinder(), zAxis: [0, 0, -1] }), false)
})

test('rows and other lists keep the result of the element-wise comparison', () => {
    for (const [left, right, expected] of [
        [[], [], true],
        [[0], [-0], true],
        [[NaN], [NaN], false],
        [[1, 2], [1], false],
        [[1], [[1]], false],
        [[[1]], [1], false],
        [[[1], 2], [[1], 2], true],
        [[[1], 2], [[1], 3], false],
        [['a', null], ['a', null], true],
        [[undefined], [1], false],
        [[1], 1, false],
        [null, undefined, false],
        [null, null, true]
    ]) {
        assert.equal(matchesWith(left, right), expected, JSON.stringify([left, right]))
        assert.equal(matchesWith(right, left), expected, JSON.stringify([right, left]))
    }
})

test('comparing nested poles leaves axes and knots in unboxed storage', () => {
    const isUnboxed = createStorageCheck('double')
    const cylinder = createCylinder()
    const spline = createSplineSurface()
    for (let index = 0; index < 20000; index += 1) {
        assert.equal(StoredPcurveOwner.surfacesMatchExactly(createSplineSurface(), spline), true)
        assert.equal(StoredPcurveOwner.surfacesMatchExactly(createCylinder(), cylinder), true)
    }
    for (const row of [cylinder.origin, cylinder.xAxis, cylinder.yAxis, spline.uKnotVector, spline.vDomain, spline.controlPoints[1][1]]) {
        assert.equal(isUnboxed(row), true)
    }
})
