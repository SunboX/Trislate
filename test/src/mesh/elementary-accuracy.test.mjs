import assert from 'node:assert/strict'
import test from 'node:test'
import { Exponential } from '../../../src/brep/surfaces/analytic/numeric/exponential.mjs'
import { InverseTrigonometry } from '../../../src/brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/trigonometry.mjs'

// Independent values generated with Python Decimal.from_float at 420 and 610 digits.
// Use pi = 4 * (atan(1/2) + atan(1/3)). Sum Taylor series until the sum stops changing,
// reducing sine and cosine by the nearest multiple of pi/2. Divide them for tangent.
// For atan, halve the angle via x / (1 + sqrt(1 + x²)) until |x| <= 1/16, then restore
// the scale. Use atan(y/x) with quadrant correction for atan2. Pair x and sqrt(1 - x²)
// in opposite orders for asin and acos. Convert only the final results to float.
const bits = new DataView(new ArrayBuffer(8))

/**
 * Checks the rounded result across binade boundaries and subnormal values. A single
 * binary64 step is allowed for finite, nonzero results whose signs agree.
 *
 * @param {number} actual Computed function value.
 * @param {number} expected Independently rounded value.
 * @param {string} label Function and arguments for the failure message.
 * @returns {void}
 */
function checkRounding(actual, expected, label) {
    if (expected === 0 || actual === 0) {
        assert.equal(actual, expected, label)
        return
    }
    assert.ok(Number.isFinite(actual), label)
    bits.setFloat64(0, actual)
    const word = bits.getBigUint64(0)
    bits.setFloat64(0, expected)
    const difference = word - bits.getBigUint64(0)
    assert.ok(difference >= -1n && difference <= 1n, `${label} returned ${actual}, expected ${expected} within one ULP`)
}

test('sine, cosine and tangent stay within one ULP near poles, zeros and at large angles', () => {
    for (const [x, sine, cosine, tangent] of [
        [7 * Number.MIN_VALUE, 7 * Number.MIN_VALUE, 1, 7 * Number.MIN_VALUE],
        [-1.125 * 2 ** -25, -3.352761268615722e-8, 0.9999999999999994, -3.352761268615724e-8],
        [0.9375, 0.806081108260693, 0.5918050750924775, 1.3620719763762281],
        [-2.375, -0.6936850319532718, -0.7202784714566918, 0.9630789471610371],
        // Three consecutive doubles around 1000003 * pi/2. The remainder controls both sign and magnitude.
        [1570801.0391838767, -1, -2.9390862426322935e-10, 3402418021.9508758],
        [1570801.039183877, -1, -6.10779806093597e-11, 16372512483.602938],
        [1570801.0391838772, -1, 1.717526630445099e-10, -5822326025.54086],
        // Nearest binary64 value to (2^29 + 3) * pi.
        [1686629722.4900303, 4.189796348399995e-8, -0.9999999999999991, -4.1897963483999987e-8],
        [-1.3125 * 2 ** 500, -0.8277111397634104, 0.5611544075488993, -1.475014948878011],
        [1.25 * 2 ** 1023, 0.9992897865099648, -0.037681860050545295, -26.519120477851892]
    ]) {
        checkRounding(Trigonometry.sin(x), sine, `sin(${x})`)
        checkRounding(Trigonometry.cos(x), cosine, `cos(${x})`)
        checkRounding(Trigonometry.tan(x), tangent, `tan(${x})`)
    }
})

test('inverse angles stay within one ULP near zero and the ends of the unit interval', () => {
    for (const [x, asin, acos, atan] of [
        [-9 * Number.MIN_VALUE, -9 * Number.MIN_VALUE, 1.5707963267948966, -9 * Number.MIN_VALUE],
        [1.125 * 2 ** -25, 3.352761268615723e-8, 1.5707962932672839, 3.3527612686157213e-8],
        [-0.765625, -0.8720123418271585, 2.442808668622055, -0.6534263411807619],
        [0.375, 0.3843967744956391, 1.1863995522992576, 0.35877067027057225],
        [-1 + 2 ** -53, -1.5707963118937354, 3.141592638688632, -0.7853981633974483],
        [1 - 3 * Number.EPSILON, 1.570796290294655, 3.6500241499888574e-8, 0.785398163397448],
        [1 - 2 ** -53, 1.5707963118937354, 1.4901161193847656e-8, 0.7853981633974483]
    ]) {
        checkRounding(InverseTrigonometry.asin(x), asin, `asin(${x})`)
        checkRounding(InverseTrigonometry.acos(x), acos, `acos(${x})`)
        checkRounding(Trigonometry.atan(x), atan, `atan(${x})`)
    }
})

test('atan and atan2 stay within one ULP across quadrants and extreme input scales', () => {
    const tiny = Number.MIN_VALUE
    const large = 2 ** 1023
    for (const [x, angle] of [
        [1 + Number.EPSILON, 0.7853981633974484],
        [-13.75, -1.498196873064402],
        [2 ** 54, 1.5707963267948966],
        [-1.75 * large, -1.5707963267948966]
    ]) {
        checkRounding(Trigonometry.atan(x), angle, `atan(${x})`)
    }
    for (const [y, x, angle] of [
        [7 * tiny, 11 * tiny, 0.5667292175235064],
        [-13 * tiny, 7 * tiny, -1.0768549578753155],
        [-1.75 * large, -1.5 * large, -2.279422598922567],
        [1.5 * large, -1.75 * large, 2.432966381462123],
        [1 + Number.EPSILON, 1, 0.7853981633974484],
        [-1.125 * 2 ** -25, 1.875, -1.7881393432617187e-8],
        [1.5 * 2 ** -500, -1.125 * 2 ** -499, 2.5535900500422257],
        [1.25 * 2 ** -500, 1.125 * 2 ** 520, 9.889217148920895e-308],
        [-1.125 * 2 ** 520, 1.25 * 2 ** -500, -1.5707963267948966]
    ]) {
        checkRounding(Trigonometry.atan2(y, x), angle, `atan2(${y}, ${x})`)
    }
})

test('odd functions preserve signed zero and atan2 distinguishes both sides of the negative axis', () => {
    for (const zero of [0, -0]) {
        assert.equal(Trigonometry.sin(zero), zero)
        assert.equal(Trigonometry.tan(zero), zero)
        assert.equal(InverseTrigonometry.asin(zero), zero)
        assert.equal(Trigonometry.atan(zero), zero)
        assert.equal(Trigonometry.atan2(zero, 0), zero)
        assert.equal(Trigonometry.atan2(zero, -0), Object.is(zero, -0) ? -Math.PI : Math.PI)
    }
})

test('exponentials round through zero, the subnormal transition and the overflow threshold', () => {
    // Decimal.from_float(x).exp() at 90 decimal digits, rounded once to binary64.
    for (const [x, expected] of [
        [-745.1332191019412, 0],
        [-745.1332191019411, Number.MIN_VALUE],
        [-708.3964185322642, 2.2250738585070097e-308],
        [-708.3964185322641, 2.2250738585072626e-308],
        [709.782712893384, 1.7976931348622732e308],
        [709.7827128933841, Infinity]
    ]) {
        assert.equal(Exponential.exp(x), expected)
    }
})

test('exponentials stay within one binary64 step across an octave', () => {
    // For -1/2 <= x <= 1/2 the Taylor series has small terms and limited
    // cancellation. Sum it in integer units of 2^-192, rounding only at the end.
    const unit = 1n << 192n
    for (let numerator = -512n; numerator <= 512n; numerator++) {
        let term = unit
        let sum = unit
        for (let degree = 1n; term !== 0n; degree++) {
            term = (term * numerator) / (1024n * degree)
            sum += term
        }
        const x = Number(numerator) / 1024
        checkRounding(Exponential.exp(x), Number(sum) / Number(unit), `exp(${x})`)
        checkRounding(Exponential.expm1(x), Number(sum - unit) / Number(unit), `expm1(${x})`)
    }
})
