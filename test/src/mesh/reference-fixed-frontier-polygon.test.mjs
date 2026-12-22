import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('reference polygon walk checks a frontier edge against a fixed internal link', () => {
    const positions = [[0, 0], [0, 1], [0, -1], [1, -1]]
    const mesh = {
        links: new Map([
            ['0,1', { id: 1, firstNode: 0, lastNode: 1, frontier: true, fixed: false }],
            ['0,2', { id: 2, firstNode: 2, lastNode: 0, frontier: true, fixed: true }],
            ['2,3', { id: 3, firstNode: 2, lastNode: 3, frontier: true, fixed: false }]
        ]),
        edgesByNode: new Map([[0, ['0,1']]]),
        trianglesByEdge: new Map([['0,1', [1]]])
    }
    const next = ReplayLinks.findNextPolygonEdge(
        positions,
        mesh,
        new Set(['0,1', '0,2', '2,3']),
        [{ first: 2, last: 0, key: '0,2' }, { first: 2, last: 3, key: '2,3' }],
        [{ min: [-1e-9, -1.000000001], max: [1e-9, 1e-9] }, { min: [0, -1], max: [1, -1] }],
        9,
        0,
        [1, 0],
        new Set(),
        new Set(),
        true
    )
    assert.equal(next, null)
})

test('reference polygon walk does not give a fixed link the frontier reversal rule', () => {
    const positions = [[0, 0], [-1, 0], [0, 1]]
    const mesh = {
        links: new Map([
            ['0,1', { id: 1, firstNode: 0, lastNode: 1, frontier: true, fixed: true }],
            ['0,2', { id: 2, firstNode: 0, lastNode: 2, frontier: true, fixed: false }]
        ]),
        edgesByNode: new Map([[0, ['0,1', '0,2']]]),
        trianglesByEdge: new Map([['0,1', [1]], ['0,2', [2]]])
    }
    const next = ReplayLinks.findNextPolygonEdge(
        positions,
        mesh,
        new Set(['0,1', '0,2']),
        [{ first: 0, last: 1, key: '0,1' }],
        [{ min: [-1, 0], max: [0, 0] }],
        9,
        0,
        [1, 0],
        new Set(),
        new Set(),
        true
    )
    assert.equal(next?.key, '0,2')
})

test('reference polygon walk retains an unattached fixed link', () => {
    const positions = [[0, 0], [0, 1]]
    const mesh = {
        links: new Map([['0,1', { id: 1, firstNode: 0, lastNode: 1, frontier: true, fixed: true }]]),
        edgesByNode: new Map([[0, ['0,1']]]),
        trianglesByEdge: new Map()
    }
    const next = ReplayLinks.findNextPolygonEdge(
        positions,
        mesh,
        new Set(['0,1']),
        [{ first: 0, last: 1, key: '0,1' }],
        [{ min: [0, 0], max: [0, 1] }],
        9,
        0,
        [1, 0],
        new Set(),
        new Set(),
        true
    )
    assert.equal(next?.key, '0,1')
})
