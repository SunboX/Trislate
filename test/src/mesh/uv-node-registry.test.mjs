import assert from 'node:assert/strict'
import test from 'node:test'
import { computedCellIndex } from '../../../src/mesh/sampler/triangulation/cell-index.mjs'
import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/uv-node-registry.mjs'

/**
 * Deterministic 32-bit linear congruential generator.
 * @param {number} seed Initial state.
 * @returns {function(): number} Next value in [0, 1) per call.
 */
function generator(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * String-keyed spatial grid model: every node is listed in each cell its tolerance box touches, and a
 * query scans its own cell newest first for the strictly nearest node inside the tolerance test.
 * @param {number} toleranceU U tolerance.
 * @param {number} toleranceV V tolerance.
 * @param {number} cellSizeU U cell size.
 * @param {number} cellSizeV V cell size.
 * @returns {{find: function(number[]): number, register: function(number[]): number}} Reference registry.
 */
function referenceRegistry(toleranceU, toleranceV, cellSizeU, cellSizeV) {
    const points = []
    const cells = new Map()
    const squareU = toleranceU * toleranceU
    const squareV = toleranceV * toleranceV
    /**
     * Finds the registered node matching a UV point.
     * @param {number[]} uv Query point.
     * @returns {number} Node index or -1.
     */
    const find = (uv) => {
        const candidates = cells.get(`${computedCellIndex(uv[0], cellSizeU)},${computedCellIndex(uv[1], cellSizeV)}`) ?? []
        let found = -1
        let minimum = Number.MAX_VALUE
        for (let index = candidates.length - 1; index >= 0; index--) {
            const point = points[candidates[index]]
            const du = uv[0] - point[0]
            const dv = uv[1] - point[1]
            const distance = du * du + dv * dv
            const within = squareV < 1e-7 ? distance < squareU : du * du < squareU && dv * dv < squareV
            if (within && distance < minimum) {
                minimum = distance
                found = candidates[index]
            }
        }
        return found
    }
    /**
     * Registers a UV point unless a matching node exists.
     * @param {number[]} uv Point to register.
     * @returns {number} Existing or new node index.
     */
    const register = (uv) => {
        const found = find(uv)
        if (found >= 0) {
            return found
        }
        points.push([uv[0], uv[1]])
        for (let v = computedCellIndex(uv[1] - toleranceV, cellSizeV); v <= computedCellIndex(uv[1] + toleranceV, cellSizeV); v++) {
            for (let u = computedCellIndex(uv[0] - toleranceU, cellSizeU); u <= computedCellIndex(uv[0] + toleranceU, cellSizeU); u++) {
                const key = `${u},${v}`
                cells.set(key, [...(cells.get(key) ?? []), points.length - 1])
            }
        }
        return points.length - 1
    }
    return { find, register }
}

test('numeric cell storage registers and finds nodes exactly like string-keyed cells', () => {
    const random = generator(5)
    for (const [toleranceU, toleranceV, options] of [
        [1e-3, 2e-3, {}],
        [1e-5, 1e-5, {}],
        [0.05, 0.02, { cellSizeU: 0.07, cellSizeV: 0.3 }]
    ]) {
        const registry = createUvNodeRegistry(toleranceU, toleranceV, options)
        const reference = referenceRegistry(
            toleranceU,
            toleranceV,
            options.cellSizeU ?? 14 * toleranceU,
            options.cellSizeV ?? 14 * toleranceV
        )
        const registered = []
        for (let step = 0; step < 6000; step++) {
            const near = registered.length > 0 && random() < 0.4 ? registered[Math.floor(random() * registered.length)] : null
            const uv = near
                ? [near[0] + (random() - 0.5) * 3 * toleranceU, near[1] + (random() - 0.5) * 3 * toleranceV]
                : [(random() - 0.5) * 200 * toleranceU, random() < 0.05 ? -0 : (random() - 0.5) * 200 * toleranceV]
            if (random() < 0.3) {
                assert.equal(registry.find(uv), reference.find(uv))
                continue
            }
            const node = registry.register(uv)
            assert.equal(node, reference.register(uv))
            if (node === registered.length) {
                registered.push(uv)
            }
            assert.equal(registry.size, registered.length)
        }
    }
})
