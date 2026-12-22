import assert from 'node:assert/strict'
import test from 'node:test'
import { reduceLargeAngle } from '../../../src/brep/surfaces/analytic/numeric/large-angle-reduction.mjs'

test('large-angle reduction retains both parts when one or two leading fractional digits cancel', () => {
    // These binary64 angles lie within 10^-15 radians of 1,081,409 and 1,109,998 quarter-turns.
    // The decomposition, including the final rounding of the correction, is the existing numerical contract.
    assert.deepEqual(reduceLargeAngle(1698673.2849629424), {
        quadrant: 1,
        leading: 5.038136613397025e-17,
        trailing: 5.931929942515202e-34
    })
    assert.deepEqual(reduceLargeAngle(-1743580.7811496817), {
        quadrant: -6,
        leading: 8.094988658033212e-16,
        trailing: 6.032975033485547e-32
    })
})

test('doubling the argument preserves the quarter-turn count and residual through the largest finite exponent', () => {
    let previous = reduceLargeAngle(2 ** 21)
    for (let exponent = 22; exponent <= 1023; exponent++) {
        const doubled = reduceLargeAngle(2 ** exponent)
        const carry = Math.round((2 * previous.leading) / (Math.PI / 2))
        const expected = 2 * previous.leading - carry * (Math.PI / 2)
        // The reconstructed value includes rounding in the previous leading part and Math.PI.
        assert.equal(doubled.quadrant, (2 * previous.quadrant + carry + 8) % 8)
        assert.ok(Math.abs(doubled.leading - expected) <= 2 * Number.EPSILON)
        assert.ok(Math.abs(doubled.trailing) <= Math.abs(doubled.leading) * Number.EPSILON)
        previous = doubled
    }
})
