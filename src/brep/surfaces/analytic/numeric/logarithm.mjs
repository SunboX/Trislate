import { CENTERS, LOG_TWO } from './logarithm-data.mjs'

// The correction coefficients and binary64 rounding sequence retain the Arm
// logarithm from musl log.c and log_data.c used in version 0.0.89.
// The centers are calculated separately by tools/math/logarithm.mjs.
//
// Copyright (c) 2018, Arm Limited.
// SPDX-License-Identifier: MIT
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
// of the Software, and to permit persons to whom the Software is furnished to do
// so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

const bits = new DataView(new ArrayBuffer(8))

// Coefficients in ascending powers starting at degree two for small offsets
// within one cell and degree three for the wider interval around one.
const cellCorrection = [-0.5000000000000001, 0.33333333331825593, -0.2499999999622955, 0.20000304511814496, -0.16667054827627667]
const unityCorrection = [
    0.3333333333333352, -0.24999999999998432, 0.19999999999320328,
    -0.16666666669929706, 0.14285715076560868, -0.12499997863982555,
    0.11110712032936046, -0.10000486757818193, 0.09181994006195467,
    -0.08328363062289341
]

/**
 * Computes the natural logarithm used to recover a hyperbola parameter from a positive root.
 *
 * @param {number} value Dimensionless ratio or exponential of a parameter.
 * @returns {number} Natural logarithm, negative infinity for either zero, positive infinity for
 * positive infinity, or NaN for negative and NaN inputs.
 */
export function evaluateLogarithm(value) {
    if (value === 0) {
        return -Infinity
    }
    if (!(value > 0)) {
        return NaN
    }
    if (value === Infinity) {
        return Infinity
    }

    // Within the fitted interval from 0.0.89, subtraction is exact and avoids
    // cancellation between the center's logarithm and the local correction.
    const delta = value - 1
    if (delta >= -1 / 16 && delta < 265 / 4096) {
        return nearUnity(delta)
    }

    // Raising a subnormal by 52 binary places restores the implicit leading bit exactly.
    const shift = value < 2 ** -1022 ? 52 : 0
    bits.setFloat64(0, value * 2 ** shift)
    const prefix = bits.getUint16(0)
    const exponent = (prefix >>> 4) - 1023 - shift
    bits.setUint16(0, (1023 << 4) | (prefix & 15))
    const significand = bits.getFloat64(0)

    // The top seven fraction bits index the cells. Folding at 11/8 keeps
    // the reduced argument in [11/16, 11/8) and the relative offset below 1/256.
    const index = Math.floor((significand - 1) * 128)
    const [inverse, logarithm, center, tail] = CENTERS[index]
    const fold = significand >= 11 / 8
    const scale = fold ? exponent + 1 : exponent
    const argument = fold ? significand / 2 : significand
    const offset = (argument - center - tail) * inverse

    // The 2^-43 grid makes the first sum exact. Include the rounding error
    // of the linear term in the correction before adding the leading value.
    const origin = scale * LOG_TWO[0] + logarithm
    const linear = origin + offset
    const residual = origin - linear + offset + scale * LOG_TWO[1]
    const square = offset * offset
    const c = cellCorrection
    const higher = c[1] + offset * c[2] + square * (c[3] + offset * c[4])
    return linear + (residual + square * c[0] + offset * square * higher)
}

/**
 * Evaluates log(1 + delta) with the linear and quadratic terms accumulated
 * separately. Grouping higher powers in threes preserves the rounding used
 * by the conic projection solver when comparing candidate roots.
 *
 * @param {number} delta Exact difference from one in [-1/16, 265/4096).
 * @returns {number} Natural logarithm of the input ratio.
 */
function nearUnity(delta) {
    const square = delta * delta
    const cube = delta * square
    const c = unityCorrection
    let series = c[9]
    for (let degree = 6; degree >= 0; degree -= 3) {
        series = c[degree] + delta * c[degree + 1] + square * c[degree + 2] + cube * series
    }

    // Round to 26 leading bits for an exact square. Factor delta² - head²
    // to recover the omitted part without subtracting nearly equal squares.
    const enlarged = delta * 2 ** 27
    const head = enlarged + delta - enlarged
    const quadratic = -0.5 * (head * head)
    const leading = delta + quadratic
    const residual = delta - leading + quadratic - 0.5 * (delta - head) * (delta + head)
    return leading + (residual + cube * series)
}
