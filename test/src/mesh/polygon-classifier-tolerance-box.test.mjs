import assert from 'node:assert/strict'
import test from 'node:test'
import { createPolygonClassifier } from '../../../src/brep/topology/faces/polygon-classifier.mjs'

/**
 * Produces a repeatable pseudo-random sequence without fixture data.
 * @param {number} seed Initial state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function randomSource(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * Classifies points by horizontal ray crossings and checks for points directly on polygon edges.
 * @param {number[]} xs Normalized U of every vertex, closing vertex included.
 * @param {number[]} ys Normalized V of every vertex, closing vertex included.
 * @param {number} x Normalized query U.
 * @param {number} y Normalized query V.
 * @param {number} tu Normalized U tolerance.
 * @param {number} tv Normalized V tolerance.
 * @param {boolean} detectOn Whether vertices and edges within the tolerance report 0.
 * @returns {-1|0|1} Inside (1), outside (-1), or on the polygon (0).
 */
function walk(xs, ys, x, y, tu, tv, detectOn) {
    let crossings = 0
    for (let index = 1; index < xs.length; index += 1) {
        const previousX = xs[index - 1] - x
        const previousY = ys[index - 1] - y
        const currentX = xs[index] - x
        const currentY = ys[index] - y
        if (detectOn) {
            if (currentX < tu && currentX > -tu && currentY < tv && currentY > -tv) {
                return 0
            }
            const edgeX = xs[index] - xs[index - 1]
            if (previousX * currentX < 0 && Math.abs(edgeX) > 1e-9) {
                const deltaY = ys[index] - ((ys[index] - ys[index - 1]) / edgeX) * currentX - y
                if (deltaY >= -tv && deltaY <= tv) {
                    return 0
                }
            }
        }
        if (currentY < 0 !== previousY < 0) {
            if (previousX > 0 && currentX > 0) {
                crossings += 1
            } else if (previousX > 0 || currentX > 0) {
                crossings += previousX - (previousY * (currentX - previousX)) / (currentY - previousY) > 0 ? 1 : 0
            }
        }
    }
    return crossings % 2 === 1 ? 1 : -1
}

/**
 * Rejects points outside the bounds, then checks the query and all four corners of its tolerance box.
 * @param {number[][]} wire Polygon.
 * @param {number[]} tolerance U and V tolerances.
 * @param {number[]} rangeU U bounds.
 * @param {number[]} rangeV V bounds.
 * @returns {(point: number[]) => number} Classifier returning inside (1), outside (-1) or uncertain (0).
 */
function referenceClassifier(wire, tolerance, rangeU, rangeV) {
    const du = rangeU[1] - rangeU[0]
    const dv = rangeV[1] - rangeV[0]
    const closed = [...wire, wire[0]]
    const xs = closed.map((point) => (point[0] - rangeU[0]) / du)
    const ys = closed.map((point) => (point[1] - rangeV[0]) / dv)
    const tu = tolerance[0] / du
    const tv = tolerance[1] / dv
    return (point) => {
        if (
            point[0] < rangeU[0] - tu * du ||
            point[0] > rangeU[1] + tu * du ||
            point[1] < rangeV[0] - tv * dv ||
            point[1] > rangeV[1] + tv * dv
        ) {
            return -1
        }
        const x = (point[0] - rangeU[0]) / du
        const y = (point[1] - rangeV[0]) / dv
        const state = walk(xs, ys, x, y, tu, tv, true)
        if (state === 0 || !(tu > 0 || tv > 0)) {
            return state
        }
        for (const [cornerX, cornerY] of [
            [x - tu, y - tv],
            [x + tu, y - tv],
            [x - tu, y + tv],
            [x + tu, y + tv]
        ]) {
            if (walk(xs, ys, cornerX, cornerY, tu, tv, false) !== state) {
                return 0
            }
        }
        return state
    }
}

/**
 * Builds a polygon whose nodes may cross, repeat or share ordinates.
 * @param {number} count Node count.
 * @param {() => number} random Pseudo-random source.
 * @param {number} kind Star loop (0), unordered nodes (1) or nodes on a coarse lattice (2).
 * @returns {number[][]} Polygon inside the unit square.
 */
function polygon(count, random, kind) {
    return Array.from({ length: count }, (_, index) => {
        if (kind === 0) {
            const angle = (2 * Math.PI * index) / count
            const radius = 0.2 + 0.3 * random()
            return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)]
        }
        return kind === 1 ? [random(), random()] : [Math.floor(random() * 6) / 5, Math.floor(random() * 6) / 5]
    })
}

/**
 * Builds queries on, beside and away from the polygon, at distances around its tolerance.
 * @param {number[][]} wire Polygon.
 * @param {number[]} tolerance U and V tolerances.
 * @param {() => number} random Pseudo-random source.
 * @returns {number[][]} Query points.
 */
function queries(wire, tolerance, random) {
    const points = [
        [NaN, 0.5],
        [0.5, NaN],
        [Infinity, 0.5],
        [0.5, -Infinity],
        [-0, 0],
        [0, -0]
    ]
    for (let index = 0; index < wire.length; index += 1) {
        const start = wire[index]
        const end = wire[(index + 1) % wire.length]
        const t = random()
        for (const base of [start, [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t], [random(), start[1]]]) {
            points.push(base)
            for (const factor of [0.5, 1, 1.0000001, 3]) {
                const [offsetU, offsetV] = tolerance.map((value) => Math.abs(value) * factor)
                points.push([base[0] + offsetU, base[1]], [base[0] - offsetU, base[1] + offsetV], [base[0], base[1] - offsetV])
            }
        }
    }
    for (let index = 0; index < 60; index += 1) {
        points.push([random() * 1.2 - 0.1, random() * 1.2 - 0.1])
    }
    return points
}

test('one tolerance-box walk answers like five separate polygon walks', () => {
    const random = randomSource(31)
    const states = new Set()
    for (const kind of [0, 1, 2]) {
        for (const count of [3, 5, 16, 17, 33, 130]) {
            for (const tolerance of [
                [1e-7, 1e-7],
                [1e-3, 2e-5],
                [0.03, 0.08],
                [1e-4, 0],
                [0, 1e-4],
                [0, 0],
                [-1e-3, 1e-3],
                [1e-3, -1e-3]
            ]) {
                const wire = polygon(count, random, kind)
                for (const [rangeU, rangeV] of [
                    [
                        [0, 1],
                        [0, 1]
                    ],
                    [
                        [-3, 9],
                        [0.1, 0.7]
                    ]
                ]) {
                    const classify = createPolygonClassifier(wire, tolerance, rangeU, rangeV)
                    const reference = referenceClassifier(wire, tolerance, rangeU, rangeV)
                    for (const point of queries(wire, tolerance, random)) {
                        const expected = reference(point)
                        states.add(expected)
                        assert.equal(classify(point), expected, JSON.stringify({ kind, count, tolerance, rangeU, rangeV, point }))
                    }
                }
            }
        }
    }
    assert.deepEqual([...states].sort(), [-1, 0, 1])
})

test('polygons with non-finite nodes keep the state of the separate walks', () => {
    const random = randomSource(77)
    for (const bad of [NaN, Infinity, -Infinity]) {
        for (const count of [4, 40]) {
            const wire = polygon(count, random, 0)
            wire[count >> 1] = [wire[count >> 1][0], bad]
            wire[1] = [bad, wire[1][1]]
            const classify = createPolygonClassifier(wire, [1e-3, 1e-3], [0, 1], [0, 1])
            const reference = referenceClassifier(wire, [1e-3, 1e-3], [0, 1], [0, 1])
            for (const point of queries(polygon(count, random, 0), [1e-3, 1e-3], random)) {
                assert.equal(classify(point), reference(point), JSON.stringify({ bad, count, point }))
            }
        }
    }
})
