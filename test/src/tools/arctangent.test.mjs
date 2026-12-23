import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { atan, atan2 } from '../../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { arctangentData } from '../../../tools/math/arctangent.mjs'
import { SCALE, divide, multiply, squareRoot, toNumber } from '../../../tools/math/precision.mjs'

test('the arctangent rotations and residuals are reproducible', async () => {
    const file = new URL('../../../src/brep/surfaces/analytic/numeric/arctangent-data.mjs', import.meta.url)
    const source = await readFile(file, 'utf8')
    assert.equal(source.replace(/\r\n/g, '\n'), arctangentData())
})

/**
 * Computes a reference angle by halving it twice and summing the alternating
 * series directly at high precision, independently of the rotation intervals.
 * @param {bigint} slope Nonnegative tangent in fixed-point units.
 * @returns {bigint} Principal angle in fixed-point radians.
 */
function referenceAngle(slope) {
    for (let i = 0; i < 2; i++) {
        slope = divide(slope, SCALE + squareRoot(SCALE + multiply(slope, slope)))
    }
    const ratio = -multiply(slope, slope)
    let sum = 0n
    let power = slope
    for (let odd = 1n; power !== 0n; odd += 2n) {
        sum += power / odd
        power = multiply(power, ratio)
    }
    return 4n * sum
}

/**
 * Checks the representable distance to a rounded angle in the same quadrant.
 * @param {number} actual Computed angle in radians.
 * @param {number} expected Nearest binary64 value of the reference angle.
 * @returns {void} Throws if the sign differs or more than one ULP separates the angles.
 */
function checkAngle(actual, expected) {
    const values = new Float64Array([actual, expected])
    const [a, b] = new BigUint64Array(values.buffer)
    assert.ok(a - b >= -1n && a - b <= 1n, `${actual} vs ${expected}`)
}

test('arctangents stay within one representable step of high precision across rotations and quadrants', () => {
    const pi = 4n * referenceAngle(SCALE)
    const slopes = Array.from({ length: 256 }, (_, index) => (index + 1) / 64)
    for (const boundary of [7 / 16, 11 / 16, 19 / 16, 39 / 16]) {
        const spacing = 2 ** (Math.floor(Math.log2(boundary)) - 52)
        slopes.push(boundary - spacing, boundary + spacing)
    }
    for (const slope of slopes) {
        // Every sampled slope is a multiple of 2^-54, including both neighbors of 7/16.
        const acute = referenceAngle((BigInt(slope * 2 ** 54) * SCALE) >> 54n)
        for (const sign of [-1, 1]) {
            checkAngle(atan(sign * slope), sign * toNumber(acute))
            checkAngle(atan2(sign * slope, 1), sign * toNumber(acute))
            checkAngle(atan2(sign * slope, -1), sign * toNumber(pi - acute))
        }
    }
})

test('polar angles retain the signs of both axes and handle unbounded directions', () => {
    for (const sign of [-1, 1]) {
        const zero = sign * 0
        assert.equal(atan(zero), zero)
        assert.equal(atan(sign * Number.MIN_VALUE), sign * Number.MIN_VALUE)
        assert.equal(atan(sign * Infinity), sign * (Math.PI / 2))
        assert.equal(atan2(zero, 0), zero)
        assert.equal(atan2(zero, -0), sign * Math.PI)
        assert.equal(atan2(sign, -0), sign * (Math.PI / 2))
        assert.equal(atan2(sign, Infinity), zero)
        assert.equal(atan2(sign, -Infinity), sign * Math.PI)
        assert.equal(atan2(sign * Infinity, -1), sign * (Math.PI / 2))
        assert.equal(atan2(sign * Infinity, Infinity), sign * (Math.PI / 4))
        assert.equal(atan2(sign * Infinity, -Infinity), sign * ((3 * Math.PI) / 4))
        assert.equal(atan2(sign * Number.MIN_VALUE, Number.MAX_VALUE), zero)
    }
    assert.ok(Number.isNaN(atan(NaN)))
    assert.ok(Number.isNaN(atan2(0, NaN)))
    assert.ok(Number.isNaN(atan2(NaN, Infinity)))
})
