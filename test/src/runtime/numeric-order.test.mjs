import assert from 'node:assert/strict'
import test from 'node:test'
import { createRandom } from '../helpers/repeatable-random.mjs'
import { createStorageCheck } from '../helpers/storage-check.mjs'
import { NumericOrder, PeriodicOrder } from '../../../src/runtime/data-utils.mjs'

test('numbers are ordered in a new array', () => {
    const values = Object.freeze([3.5, -1.25, 2, -1.25, 0.5])
    const ordered = NumericOrder.ascending(values)

    assert.deepEqual(ordered, [-1.25, -1.25, 0.5, 2, 3.5])
    assert.deepEqual(values, [3.5, -1.25, 2, -1.25, 0.5])
    assert.notEqual(ordered, values)
    assert.deepEqual(NumericOrder.ascending([]), [])
})

test('the order repeats toSorted for signed zeros, infinities and incomparable numbers', () => {
    const inputs = [
        [0, -0, 1.5, -0, 0],
        [Infinity, 2.5, -Infinity, -0, 0],
        [2.5, NaN, 1.5, -1.5, NaN, 0.5],
        Array.from({ length: 200 }, (_, index) => Math.sin(index * 7) * 10)
    ]
    for (const values of inputs) {
        const ordered = NumericOrder.ascending(values)
        const expected = values.toSorted((first, second) => first - second)
        assert.equal(ordered.length, expected.length)
        assert.ok(ordered.every((value, index) => Object.is(value, expected[index])))
    }
})

test('an ordered range keeps the unboxed storage of its source', () => {
    const isUnboxed = createStorageCheck('double')
    const range = [1.5, 0.5]

    assert.equal(isUnboxed(range), true)
    assert.equal(isUnboxed(NumericOrder.ascending(range)), true)
    // The reason for this helper: the built-in copy of the same numbers is a generic array.
    assert.equal(isUnboxed(range.toSorted((first, second) => first - second)), false)
})

test('the values of a periodic scale come from the closest to the farthest', () => {
    const angles = new PeriodicOrder([350, 370, 95, -90], 360)

    assert.deepEqual(
        [...angles.listClosest(5)],
        [
            { index: 1, distance: 5 },
            { index: 0, distance: 15 },
            { index: 2, distance: 90 },
            { index: 3, distance: 95 }
        ]
    )
    // The shorter way can lead across the start of the period.
    assert.deepEqual(angles.listClosest(-8).next().value, { index: 0, distance: 2 })
    assert.deepEqual(angles.listClosest(359).next().value, { index: 0, distance: 9 })
    assert.deepEqual([...new PeriodicOrder([], 360).listClosest(5)], [])
    assert.deepEqual([...new PeriodicOrder([0.75], 1).listClosest(0)], [{ index: 0, distance: 0.25 }])
})

test('the order around a period agrees with a comparison of all distances', () => {
    const random = createRandom(7)
    for (const count of [1, 2, 3, 10, 57]) {
        const period = 1 + 9 * random()
        const values = Array.from({ length: count }, () => (random() - 0.5) * 4 * period)
        // Repeated values and values one period apart belong to the same place.
        values.push(values[0], values[0] + period)
        const order = new PeriodicOrder(values, period)
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const value = attempt === 0 ? values[0] : (random() - 0.5) * 6 * period
            const distances = values.map((other) => Math.abs(other - value - period * Math.round((other - value) / period)))
            const listed = [...order.listClosest(value)]
            assert.deepEqual(
                listed.map(({ index }) => index).sort((first, second) => first - second),
                values.map((unused, index) => index)
            )
            listed.forEach(({ index, distance }, rank) => {
                assert.ok(Math.abs(distance - distances[index]) < 1e-12 * period)
                assert.ok(rank === 0 || distance >= listed[rank - 1].distance)
            })
        }
    }
})
