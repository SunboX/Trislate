import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateLogarithm } from '../../../src/brep/surfaces/analytic/numeric/logarithm.mjs'
import { scaledLogarithm } from '../../../tools/math/logarithm.mjs'
import { SCALE, multiply, toNumber } from '../../../tools/math/precision.mjs'

test('logarithm preserves 0.0.89 rounding within one step of the high-precision value', () => {
    // Decimal.from_float(x).ln() rounded to binary64 after 85 decimal digits supplies the
    // mathematical column. The third column records the 0.0.89 projection kernel output.
    for (const [value, expected, historical] of [
        [3 * Number.MIN_VALUE, -743.3414596327132, -743.3414596327132],
        [81 / 128, -0.4575811092471784, -0.4575811092471784],
        [795 / 1024, -0.25312969094512117, -0.2531296909451212],
        // Both sides of the dedicated polynomial at unity can differ by one step too.
        [1 - 1665 / 65536, -0.025734185723175713, -0.02573418572317571],
        [1 + 571 / 16384, 0.03425752672050466, 0.03425752672050465],
        [1.5 - Number.EPSILON, 0.4054651081081642, 0.4054651081081642],
        [1.5, 0.4054651081081644, 0.4054651081081644],
        [1.5 + Number.EPSILON, 0.40546510810816455, 0.40546510810816455],
        [6633 / 4096, 0.4820463028062123, 0.48204630280621225],
        [13 / 8, 0.4855078157817008, 0.4855078157817008],
        [2 ** 1023, 709.0895657128241, 709.0895657128241]
    ]) {
        const actual = evaluateLogarithm(value)
        const rounded = toNumber(scaledLogarithm(value))
        assert.equal(rounded, expected, String(value))
        assert.equal(actual, historical, String(value))
        const [a, b] = new BigUint64Array(new Float64Array([actual, rounded]).buffer)
        assert.ok(a - b >= -1n && a - b <= 1n, String(value))
    }
})

test('logarithm retains the quadratic correction at the two binary64 neighbors of one', () => {
    for (const delta of [-Number.EPSILON / 2, Number.EPSILON]) {
        const linear = BigInt(delta * 2 ** 53) * (SCALE >> 53n)
        const quadratic = multiply(linear, linear) / 2n
        const highPrecision = scaledLogarithm(1 + delta)
        const residual = highPrecision - linear + quadratic
        // The remaining terms start at d³/3. Their ratio to d³ approaches 1/3 from opposite sides.
        const ratio = toNumber(residual) / delta ** 3
        assert.ok(ratio > 1 / 4 && ratio < 1 / 2)
        assert.equal(evaluateLogarithm(1 + delta), toNumber(highPrecision))
    }
})
