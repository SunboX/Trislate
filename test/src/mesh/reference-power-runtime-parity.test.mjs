import { RealPower } from '../../../src/brep/surfaces/analytic/numeric/power.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const exponent of [1 / 3, -1 / 3, 0.27, 1.73, -2.41, 0.5, 2, 3]) {
    test(`reference binary64 power retains libm reduction and rounding: ${exponent}`, async () => {
        const bases = [Number.MIN_VALUE, 2 ** -1022, 1, Number.MAX_VALUE]
        // Vary the significand across several binary scales in addition to the subnormal boundary.
        for (const scaleExponent of [-900, -170, -3, 0, 7, 145, 900]) {
            for (let index = 0; index < 128; index += 1) {
                bases.push((0.71 + index / 128) * 2 ** scaleExponent)
            }
        }
        const expected = (await referencePromise).TracePowerEvaluation({ bases, exponents: bases.map(() => exponent) })
        assert.equal(expected.success, true)
        for (let index = 0; index < bases.length; index += 1) {
            assert.equal(
                RealPower.evaluate(bases[index], exponent),
                expected.values[index],
                JSON.stringify({ base: bases[index], exponent })
            )
        }
    })
}

test('reference binary64 power retains signed zeros, integer signs and exceptional finite ranges', async () => {
    const pairs = []
    for (const base of [-2.3, -1, -0, 0, 0.7, 1, 2.3]) {
        for (const exponent of [-1e25, -3, -2, -1 / 3, -1e-30, 0, 1e-30, 1 / 3, 2, 3, 1e25]) {
            pairs.push([base, exponent])
        }
    }
    const expected = (await referencePromise).TracePowerEvaluation({
        bases: pairs.map(([base]) => base),
        exponents: pairs.map(([, exponent]) => exponent)
    })
    assert.equal(expected.success, true)
    for (const [index, [base, exponent]] of pairs.entries()) {
        assert.equal(RealPower.evaluate(base, exponent), expected.values[index])
    }
})

test('real power preserves exponent bits near one and at both range limits', () => {
    const below = 1 - Number.EPSILON / 2
    const above = 1 + Number.EPSILON

    // Evaluate the exact binary fractions at 150 decimal digits, then round to binary64.
    assert.equal(RealPower.evaluate(below, 2 ** 53), 0.3678794411714423)
    assert.equal(RealPower.evaluate(above, -(2 ** 52)), 0.3678794411714424)
    assert.equal(RealPower.evaluate(below, 2 ** 64), 0)
    assert.equal(RealPower.evaluate(above, 2 ** 64), Infinity)
    assert.equal(RealPower.evaluate(Number.MIN_VALUE, 2 ** -64), 1)
    assert.equal(RealPower.evaluate(Number.MIN_VALUE, 2 ** -63), below)

    // One half of the smallest subnormal is a tie that rounds to signed zero.
    assert.equal(RealPower.evaluate(-2, -1075), -0)
    assert.equal(RealPower.evaluate(-2, -1074), Number.MIN_VALUE)
    assert.equal(RealPower.evaluate(-2, 1023), -(2 ** 1023))
    assert.equal(RealPower.evaluate(-2, 1024), Infinity)
})

test('real power handles nonfinite bases and exponents before logarithm reduction', () => {
    assert.equal(RealPower.evaluate(NaN, -0), 1)
    assert.equal(RealPower.evaluate(1, NaN), 1)
    assert.equal(RealPower.evaluate(-1, Infinity), 1)
    assert.equal(RealPower.evaluate(-1, -Infinity), 1)
    assert.equal(RealPower.evaluate(-Infinity, 0.5), Infinity)
    assert.equal(RealPower.evaluate(-Infinity, -3), -0)
    assert.equal(RealPower.evaluate(-Infinity, 3), -Infinity)
    assert.equal(RealPower.evaluate(-0, -Infinity), Infinity)
    assert.equal(RealPower.evaluate(-0.5, Infinity), 0)
    assert.equal(RealPower.evaluate(-2, NaN), NaN)
    assert.equal(RealPower.evaluate(NaN, -1), NaN)
})

test('reference powers retain last-bit rounding on both sides of each binary octave', async () => {
    const bases = []
    for (let scale = -1074; scale <= 1023; scale++) {
        const base = 2 ** scale
        // The spacing halves below a power of two until it reaches the subnormal grid.
        const above = Math.max(Number.MIN_VALUE, base * Number.EPSILON)
        const below = Math.max(Number.MIN_VALUE, above / 2)
        bases.push(base - below, base, base + above)
    }

    const reference = await referencePromise
    for (const exponent of [0.5, 1 / 3, -1 / 3, 1, -1, 2, -2, 3, -3]) {
        const expected = reference.TracePowerEvaluation({ bases, exponents: bases.map(() => exponent) })
        assert.equal(expected.success, true)
        for (const [index, base] of bases.entries()) {
            assert.equal(RealPower.evaluate(base, exponent), expected.values[index], JSON.stringify({ base, exponent }))
        }
    }
})
