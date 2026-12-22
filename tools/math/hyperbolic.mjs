import { SCALE, logTwo, toNumber } from './precision.mjs'

// Nonconstant terms of the binary64 correction used by the 0.0.89 geometry runtime.
// Coefficients from Emscripten musl math/expm1.c.
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.
const halfSquareTerms = [
    -0.03333333333333313,
    0.0015873015872548146,
    -0.00007936507578674879,
    0.000004008217827329362,
    -0.00000020109921818362437
]

/**
 * Selects an odd k so exp(x-k ln(2)) can be rescaled by two factors of 2^((k-1)/2).
 * For 1024 <= x/ln(2) <= 1025, k >= 513 keeps the subtraction exact by Sterbenz's
 * lemma and k <= 2045 keeps the intermediate exponential in the normal range.
 * @param {bigint} logarithm Natural logarithm of two in fixed-point units.
 * @returns {number} Shift minimizing the absolute rounding error in k * Math.LN2.
 */
function overflowShift(logarithm) {
    let best = 0
    let minimum = SCALE
    for (let k = 513; k <= 2045; k += 2) {
        // The smallest product exceeds 2^8, so its binary64 spacing is at least 2^-44.
        const rounded = (BigInt(k * Math.LN2 * 2 ** 44) * SCALE) >> 44n
        const residual = rounded - BigInt(k) * logarithm
        const error = residual < 0n ? -residual : residual
        if (error < minimum) {
            best = k
            minimum = error
        }
    }
    return best
}

/**
 * Derives the constants for expm1 and the overflow range of the hyperbolic functions.
 * @returns {{ coefficients: number[], high: number, low: number, shift: number }} Ascending powers of u², split ln(2) and overflow shift.
 */
export function hyperbolicData() {
    const logarithm = logTwo()
    // A 32-bit prefix gives exact products for all reduction indices. Retain
    // this split because it controls the rounding of the trailing correction.
    const high = (logarithm << 32n) / SCALE
    // Convert the historical r²/2 coefficients to powers of u², u = r/2.
    // These binary shifts are exact and preserve every Horner rounding step.
    const coefficients = [1, ...halfSquareTerms.map((term, i) => term * 2 ** (i + 1))]
    return {
        coefficients,
        high: Number(high) / 2 ** 32,
        low: toNumber(logarithm - ((high * SCALE) >> 32n)),
        shift: overflowShift(logarithm)
    }
}
