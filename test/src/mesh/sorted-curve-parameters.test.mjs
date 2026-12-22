import { RailCurveDerivatives } from '../../../src/mesh/sampler/bspline/rails/curve-derivative-state.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('shared curve parameter union preserves existing representatives and endpoint tolerance', () => {
    const values = [-2, -1, -0, 1, 2]
    for (const duplicate of [-2, -1 + 0.5e-9, 0, 1 - 0.5e-9, 2 + 0.5e-9]) RailCurveDerivatives.insertSortedNumericParameter(values, duplicate)
    assert.deepEqual(values, [-2, -1, -0, 1, 2])
    for (const addition of [-3, -1.5, 0.5, 1 + 2e-9, 3]) RailCurveDerivatives.insertSortedNumericParameter(values, addition)
    assert.deepEqual(values, [-3, -2, -1.5, -1, -0, 0.5, 1, 1 + 2e-9, 2, 3])
    const empty = []
    RailCurveDerivatives.insertSortedNumericParameter(empty, 0)
    assert.deepEqual(empty, [0])
})

test('dense shared polygons locate existing parameters with logarithmic reads', () => {
    const values = Array.from({ length: 100000 }, (_, index) => index / 1000)
    let reads = 0
    const observed = new Proxy(values, {
        /** Counts numeric element probes without counting length or method access. */
        get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1
            return Reflect.get(target, key, receiver)
        }
    })
    RailCurveDerivatives.insertSortedNumericParameter(observed, 50)
    assert.equal(values.length, 100000)
    assert.ok(reads <= Math.ceil(Math.log2(values.length)) + 4, `parameter lookup read ${reads} entries`)
})

test('non-finite parameter inputs retain their previous append and ordering behavior', () => {
    const values = [-Infinity, 0, Infinity]
    RailCurveDerivatives.insertSortedNumericParameter(values, Infinity)
    RailCurveDerivatives.insertSortedNumericParameter(values, -Infinity)
    RailCurveDerivatives.insertSortedNumericParameter(values, NaN)
    assert.deepEqual(values, [-Infinity, -Infinity, 0, Infinity, Infinity, NaN])
})

/** Retains a separate linear traversal for mixed non-finite histories. */
function insertByLinearTraversal(values, parameter) {
    for (let index = 0; index < values.length; index += 1) {
        if (Math.abs(values[index] - parameter) <= 1e-9) return
        if (values[index] > parameter) {
            values.splice(index, 0, parameter)
            return
        }
    }
    values.push(parameter)
}

test('finite insertions after unordered NaNs retain the linear parameter traversal', () => {
    let seed = 16783
    for (let run = 0; run < 40; run += 1) {
        const actual = [-Infinity, -3, 0, 3, Infinity]
        const expected = actual.slice()
        for (let index = 0; index < 200; index += 1) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            const parameter = index % 11 === 0 ? NaN : index % 19 === 0 ? Infinity : (seed / 2 ** 32 - 0.5) * 20
            RailCurveDerivatives.insertSortedNumericParameter(actual, parameter)
            insertByLinearTraversal(expected, parameter)
            assert.deepEqual(actual, expected)
        }
    }
})

test('shared curve sampling preserves the order of parameter insertions', () => {
    const capture = JSON.parse(
        readFileSync(new URL('../helpers/reference-curve-parameter-insertion.json', import.meta.url), 'utf8'),
        (key, value) => (value === '__negative_zero__' ? -0 : value)
    )
    for (const { initial, additions, expectedDigest, expectedCount } of capture.rows) {
        const values = []
        for (const parameter of initial) RailCurveDerivatives.insertSortedNumericParameter(values, parameter)
        const histories = []
        for (const parameter of additions) {
            RailCurveDerivatives.insertSortedNumericParameter(values, parameter)
            histories.push(values.slice())
        }
        const digest = createHash('sha256')
            .update(JSON.stringify(histories, (key, value) => (Object.is(value, -0) ? '__negative_zero__' : value)))
            .digest('hex')
        assert.equal(values.length, expectedCount)
        assert.equal(digest, expectedDigest)
    }
})
