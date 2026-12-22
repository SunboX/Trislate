import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { evaluateLogarithm } from '../../../src/brep/surfaces/analytic/numeric/logarithm.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('logarithm matches compiled libm across binary exponents and range-reduction boundaries', async () => {
    const reference = await referencePromise
    const parameters = [0, -0, -1, Number.MIN_VALUE, 2 ** -1022, Number.MAX_VALUE, 1]
    const bits = new DataView(new ArrayBuffer(8))
    for (const boundary of [0.9375, 1, 1.064697265625, 0.6875, 1.375, 2 ** -1022]) {
        bits.setFloat64(0, boundary)
        const word = bits.getBigUint64(0)
        for (let delta = -4n; delta <= 4n; delta++) {
            bits.setBigUint64(0, word + delta)
            parameters.push(bits.getFloat64(0))
        }
    }
    let state = 123456789
    for (let index = 0; index < 12000; index++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const exponent = (state % 2046) + 1
        bits.setUint32(0, (exponent << 20) | (state >>> 12))
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        bits.setUint32(4, state)
        parameters.push(bits.getFloat64(0))
    }
    const expected = reference.TraceHyperbolicEvaluation({ parameters })
    assert.equal(expected.success, true)
    for (const { parameter, log } of expected.values) {
        assert.ok(
            Object.is(evaluateLogarithm(parameter), log),
            JSON.stringify({ parameter, actual: evaluateLogarithm(parameter), reference: log })
        )
    }
})

test('logarithm preserves IEEE exceptional values', () => {
    for (const value of [Infinity, -Infinity, NaN, 0, -0, -1]) {
        assert.ok(Object.is(evaluateLogarithm(value), Math.log(value)))
    }
})
