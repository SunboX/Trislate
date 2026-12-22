import test from 'node:test'
import assert from 'node:assert/strict'
import { CircleCellMap } from '../../../src/mesh/sampler/bspline/polygons/circle-cell-map.mjs'

test('integer cell lookup retains canonical Map mutations, ordering and shared lists', () => {
    const first = [3, 7]
    const cells = new CircleCellMap(-3, 4, -7, 5, [['0,0', first]])
    assert.equal(cells.getAt(-0, 0), first)
    assert.equal(cells.get('0,0'), first)
    assert.equal(cells.setAt(-3, -7, [9]), cells)
    cells.set('4,5', [11])
    assert.deepEqual(cells.getAt(4, 5), [11])
    cells.set('04,5', [12])
    assert.deepEqual(cells.getAt(4, 5), [11])
    assert.deepEqual([...cells.keys()], ['0,0', '-3,-7', '4,5', '04,5'])
    const fork = new CircleCellMap(-3, 4, -7, 5, cells)
    assert.equal(fork.getAt(0, 0), first)
    fork.setAt(0, 0, [13])
    assert.equal(cells.getAt(0, 0), first)
    assert.equal(cells.delete('0,0'), true)
    assert.equal(cells.getAt(0, 0), undefined)
    cells.clear()
    assert.equal(cells.size, 0)
    assert.equal(cells.getAt(4, 5), undefined)
})

test('unsafe frames and out-of-frame coordinates retain the ordinary key path', () => {
    for (const frame of [
        [-2, 3, -4, 5],
        [-1e20, 1e20, -1e20, 1e20],
        [0, 2 ** 30, 0, 2 ** 30],
        [0, Infinity, 0, 1]
    ]) {
        const cells = new CircleCellMap(...frame)
        for (const [index, uv] of [
            [0, 0],
            [-2, -4],
            [3, 5],
            [4, 6],
            [0.5, 0],
            [-1e20, 1e20],
            [Infinity, Infinity],
            [NaN, 0]
        ].entries()) {
            cells.setAt(...uv, [index])
            assert.deepEqual(cells.getAt(...uv), [index])
            assert.equal(cells.getAt(...uv), cells.get(`${uv[0]},${uv[1]}`))
            assert.equal(cells.delete(`${uv[0]},${uv[1]}`), true)
            assert.equal(cells.getAt(...uv), undefined)
        }
    }
})

test('sparse exact cell addresses beyond the maximum array index retain independent lists', () => {
    const cells = new CircleCellMap(0, 2 ** 25 - 1, 0, 2 ** 20 - 1)
    const low = [3]
    const high = [9]
    cells.setAt(7, 0, low)
    cells.setAt(7, 2 ** 17, high)
    assert.equal(cells.getAt(7, 0), low)
    assert.equal(cells.getAt(7, 2 ** 17), high)
    assert.equal(cells.delete(cells.keyAt(7, 2 ** 17)), true)
    assert.equal(cells.getAt(7, 2 ** 17), undefined)
    assert.equal(cells.getAt(7, 0), low)
})
