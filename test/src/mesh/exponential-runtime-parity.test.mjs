import assert from 'node:assert/strict'
import test from 'node:test'
import { naturalExponential, scaledExponential } from '../../../src/brep/surfaces/analytic/numeric/binary-exponential.mjs'
import { Exponential } from '../../../src/brep/surfaces/analytic/numeric/exponential.mjs'

// Binary64 outputs from 0.0.89. The mathematical accuracy tests run separately.
// These cases distinguish different reduction and polynomial rounding choices.
test('exponential and hyperbolic rounding stays compatible with the 0.0.89 geometry runtime', () => {
    assert.equal(Exponential.exp(-0.8473464623093605), 0.4285505996823846)
    assert.equal(Exponential.cosh(615.2844533789903), 8.196206801110248e266)
    for (const [argument, expected] of [
        [-0.23095619249297306, -0.20622576145587843],
        [0.9783507677348446, 1.6600655563515032],
        [17.138429537415504, 27741207.507344328],
        [563.679939461872, 6.354586091252889e244]
    ]) {
        assert.equal(Exponential.expm1(argument), expected)
    }
    for (const [argument, expected] of [
        [-0.34504836215637624, -0.3519360524818508],
        [-59.89701964426786, -5.1512795434609815e25],
        [16.362256694119424, 6382749.467834527]
    ]) {
        assert.equal(Exponential.sinh(argument), expected)
        assert.equal(Exponential.sinh(-argument), -expected)
    }
})

test('halfway reduction indices select the even cell for normal and subnormal results', () => {
    for (const [argument, index, expected] of [
        [-708.696962817585, -130872, 1.647478314407527e-308],
        [11.103892919829436, 2050, 66429.26124738078]
    ]) {
        assert.equal(argument * (128 / Math.LN2), index + 0.5)
        assert.equal(Exponential.exp(argument), expected)
    }
})

test('scaled exponentials preserve the reduction residual and the low part of a power exponent', () => {
    assert.equal(scaledExponential(-156, -0.0025733360019271584), 0.4285505996823846)
    assert.equal(scaledExponential(113621, 0.002611172728214414), 1.6392413602220496e267)
    assert.equal(scaledExponential(-130872, 0.0027076061740647504), 1.647478314407527e-308)

    // The correction disappears when added to 1 in binary64, but its contribution
    // to exp(1 + correction) crosses the midpoint between two representable results.
    assert.equal(1 + 2 ** -53, 1)
    assert.equal(naturalExponential(1, 2 ** -53), 2.7182818284590455)
})
