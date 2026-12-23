import assert from 'node:assert/strict'
import test from 'node:test'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/elementary-functions.mjs'

// Binary64 results from importer 0.0.89. A one-step difference at a shared
// angular parameter can change geometric predicates in the tessellator.
test('tangent retains the previous rounding for direct, reflected and reciprocal evaluations', () => {
    for (const [angle, tangent] of [
        [0.49860393612386017, 0.5444911559940862],
        [0.674335479736328, 0.799335257107169],
        [0.6743354797363281, 0.7993352571071692],
        [0.6743354854583741, 0.7993352664852413],
        [0.6744, 0.799441007199113],
        [0.8964073759938763, 1.2509023750928725],
        [1.314, 3.808159225898079],
        [8.154926767332421, -3.221938826740407],
        [27.27585519659155, -1.5522087479038866]
    ]) {
        assert.equal(Trigonometry.tan(angle), tangent)
        assert.equal(Trigonometry.tan(-angle), -tangent)
    }
})

test('angles near the diagonal bins retain the previous unit-circle coordinates', () => {
    const target = new Float64Array(2)
    for (const [angle, sine, cosine] of [
        [0.783764252953697, 0.70595048867767, 0.7082611859587951],
        [5.497787475585939, -0.7071065465657908, 0.7071070158072263],
        [5.497787475585942, -0.707106546565789, 0.7071070158072283],
        [7.068584442138674, 0.707107468184037, 0.7071060941883907],
        [7.068584442138683, 0.7071074681840439, 0.7071060941883838]
    ]) {
        for (const sign of [-1, 1]) {
            const x = sign * angle
            assert.equal(Trigonometry.sin(x), sign * sine)
            assert.equal(Trigonometry.cos(x), cosine)
            assert.deepEqual(Trigonometry.sinCos(x), [sign * sine, cosine])
            Trigonometry.sinCosInto(x, target)
            assert.deepEqual([...target], [sign * sine, cosine])
        }
    }
})

test('the direct and reduced kernels retain binary64 rounding on both sides of each first-revolution octant boundary', () => {
    // At each bin transition use the previous representable angle and the boundary itself.
    // These are the coordinates and slopes returned by 0.0.93 before reusing reduction storage.
    for (const [angle, sine, cosine, tangent] of [
        [0.7853984832763671, 0.707107007375064, 0.7071065549979587, 1.000000639758042],
        [0.7853984832763672, 0.707107007375064, 0.7071065549979587, 1.0000006397580423],
        [2.356195449829101, 0.7071061026205642, -0.7071074597518797, -0.9999980807283294],
        [2.3561954498291016, 0.7071061026205638, -0.70710745975188, -0.9999980807283285],
        [3.9269924163818355, -0.7071079121284063, -0.70710565024288, 1.000003198794304],
        [3.926992416381836, -0.7071079121284066, -0.7071056502428796, 1.000003198794305],
        [5.497791290283202, -0.7071038491614481, 0.7071097131994893, -0.9999917070322586],
        [5.497791290283203, -0.7071038491614475, 0.7071097131994899, -0.9999917070322568],
        [7.068588256835937, 0.7071101655745742, 0.7071033967823223, 1.0000095725636204],
        [7.0685882568359375, 0.7071101655745748, 0.7071033967823216, 1.0000095725636222]
    ]) {
        for (const sign of [-1, 1]) {
            const x = sign * angle
            assert.equal(Trigonometry.sin(x), sign * sine)
            assert.equal(Trigonometry.cos(x), cosine)
            assert.equal(Trigonometry.tan(x), sign * tangent)
            assert.deepEqual(Trigonometry.sinCos(x), [sign * sine, cosine])
        }
    }
})

test('writing the sine to a caller-owned array can trigger another reduction without changing the pending cosine', () => {
    const target = [0, 0, 0]
    Object.defineProperty(target, 1, {
        /**
         * Performs an unrelated reduction between the two writes and retains the original sine.
         * @param {number} sine First component of the outer pair.
         * @returns {void}
         */
        set(sine) {
            Trigonometry.sinCos(1e22)
            target[0] = sine
        }
    })
    for (const x of [-0, 0.375, -2.5, 3 * Math.PI, 1e100]) {
        const [sine, cosine] = Trigonometry.sinCos(x)
        Trigonometry.sinCosInto(x, target, 1)
        assert.equal(target[0], sine)
        assert.equal(target[2], cosine)
    }
})

test('reducing near a quarter turn retains the previous cancellation rounding', () => {
    // The first three examples lie just outside a first-revolution axis bin.
    // The last three lose 16 exponent bits, just short of the next reduction step.
    for (const [angle, sine, cosine] of [
        [1.5707889042530616, 0.9999999999724529, 0.000007422541834938027],
        [4.712384452662119, -0.9999999999897499, -0.000004527722571258692],
        [6.283206897109385, 0.00002158992979669332, 0.9999999997669374],
        [19204.822472702064, -0.2634350482195843, -0.9646771352994458],
        [22962.239176604267, -0.33204571816500295, -0.9432632935974385],
        [34192.03457740259, -0.8722891190749861, 0.4889904832850889]
    ]) {
        assert.deepEqual(Trigonometry.sinCos(angle), [sine, cosine])
        assert.deepEqual(Trigonometry.sinCos(-angle), [-sine, cosine])
    }
})
