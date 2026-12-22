import { Hyperbola } from '../../../src/brep/surfaces/analytic/conics/hyperbola.mjs'
import { Exponential } from '../../../src/brep/surfaces/analytic/numeric/exponential.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })
const functions = {
    exp: Exponential.exp,
    expm1: Exponential.expm1,
    cosh: Exponential.cosh,
    sinh: Exponential.sinh
}

test('exponential and hyperbolic kernels match compiled libm over finite ranges and branch neighbors', async () => {
    const referenceBuild = await referencePromise
    const values = [0, -0, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE]
    const bits = new DataView(new ArrayBuffer(8))
    for (const value of [
        2 ** -54,
        2 ** -26,
        0.5 * Math.LN2,
        Math.LN2,
        1,
        1.5 * Math.LN2,
        56 * Math.LN2,
        512,
        709.782712893384,
        710.4758600739439,
        1024
    ]) {
        bits.setFloat64(0, value)
        const word = bits.getBigUint64(0)
        for (let delta = -4n; delta <= 4n; delta += 1n) {
            bits.setBigUint64(0, word + delta)
            const parameter = bits.getFloat64(0)
            values.push(parameter, -parameter)
        }
    }
    let state = 123456789
    for (let index = 0; index < 12000; index += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        values.push((state / 4294967296 - 0.5) * 1500)
    }
    const expected = referenceBuild.TraceHyperbolicEvaluation({ parameters: values })
    assert.equal(expected.success, true)
    for (const row of expected.values) {
        for (const [name, evaluate] of Object.entries(functions)) {
            assert.ok(
                Object.is(evaluate(row.parameter), row[name]),
                JSON.stringify({ name, parameter: row.parameter, referenceBuild: row[name], actual: evaluate(row.parameter) })
            )
        }
    }
})

test('hyperbolic kernels preserve IEEE infinities, NaN and signed zero', () => {
    for (const value of [Infinity, -Infinity, NaN, 0, -0]) {
        for (const [name, evaluate] of Object.entries(functions))
            assert.ok(Object.is(evaluate(value), Math[name](value)), `${name}(${value})`)
    }
})

test('hyperbola points and second derivatives match the reference math library across frames and length units', async () => {
    const referenceBuild = await referencePromise
    for (const scale of [1 / 304.8, 1, 25.4]) {
        for (const rotated of [false, true]) {
            const curve = {
                type: 'hyperbola',
                origin: [2.7 * scale, -4.1 * scale, 1.9 * scale],
                xAxis: rotated ? [0.6, 0.8, 0] : [1, 0, 0],
                zAxis: [0, 0, 1],
                majorRadius: 3.7 * scale,
                minorRadius: 1.3 * scale
            }
            const parameters = [-4.17, -2.31, -0.37, -0, 0.23, 0.83, 2.19, 5.71]
            const reference = referenceBuild.TraceNonperiodicConicProjection({ curve, point: curve.origin, evaluationParameters: parameters })
            assert.equal(reference.success, true)
            const retained = Object.fromEntries(['origin', 'xAxis', 'yAxis', 'zAxis'].map((key) => [key, reference[key]]))
            for (const evaluation of reference.evaluations) {
                const actual = Hyperbola.derivatives({ ...curve, ...retained }, evaluation.parameter)
                assert.deepEqual(actual.point, evaluation.d0Point)
                assert.deepEqual(actual.point, evaluation.point)
                assert.deepEqual(actual.tangent, evaluation.d1)
                assert.deepEqual(actual.secondDerivative, evaluation.d2)
            }
        }
    }
})
