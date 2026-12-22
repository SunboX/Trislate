import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Steps to the next representable number toward either finite limit using 64-bit integer arithmetic. */
function reference(value) {
    const view = new DataView(new ArrayBuffer(8))
    const absolute = Math.abs(value)
    view.setFloat64(0, absolute)
    const direction = absolute < Number.MAX_VALUE ? 1n : absolute > Number.MAX_VALUE ? -1n : 0n
    view.setBigUint64(0, view.getBigUint64(0) + direction)
    return view.getFloat64(0) - absolute
}

test('reference knot spacing preserves IEEE carries, subnormals, powers of two and exceptional values', () => {
    const view = new DataView(new ArrayBuffer(8))
    // The reference reports zero spacing at each finite limit.
    // Both infinities return -Infinity, and NaN remains NaN.
    const values = [0, -0, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, NaN]
    for (let exponent = 0; exponent < 2047; exponent += 17) {
        for (const low of [0, 1, 0x7fffffff, 0xfffffffe, 0xffffffff]) {
            view.setUint32(0, (exponent << 20) | 0x54321)
            view.setUint32(4, low)
            values.push(view.getFloat64(0), -view.getFloat64(0), 2 ** (exponent - 1023))
        }
    }
    for (const value of values) assert.ok(Object.is(BsplineKnotInsertion.knotComparisonEpsilon(value), reference(value)), String(value))
})
