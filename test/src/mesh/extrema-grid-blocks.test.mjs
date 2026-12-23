import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { ExtremaGridBlocks } from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { SurfaceExtremaGrid } from '../../../src/brep/surfaces/bspline/extrema/extrema-grid.mjs'

/**
 * Creates a reproducible sequence of numbers in [0, 1).
 * @param {number} seed Integer seed.
 * @returns {() => number} Generator of the next number.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Analytic test surfaces with flat, curved, closed, folded and strongly stretched parameterizations.
 * @type {Record<string, (uv: number[]) => number[]>}
 */
const SURFACES = {
    plane: ([u, v]) => [u * 3, v * 2, 0],
    skewed: ([u, v]) => [u * 3 + v, v * 2 - 0.4 * u, 0.3 * u * v],
    saddle: ([u, v]) => [u * 4, v * 4, 3 * (u - 0.5) * (v - 0.5)],
    cylinder: ([u, v]) => [Math.cos(u * 2 * Math.PI), Math.sin(u * 2 * Math.PI), v * 5],
    sphere: ([u, v]) => [Math.cos(u * 6.2) * Math.cos(v * 3 - 1.5), Math.sin(u * 6.2) * Math.cos(v * 3 - 1.5), Math.sin(v * 3 - 1.5)],
    wave: ([u, v]) => [u * 10, v * 7, Math.sin(u * 12) * Math.cos(v * 9)],
    folded: ([u, v]) => [Math.abs(u - 0.5) * 6, v * 5, 0],
    stretched: ([u, v]) => [u * u * u * 1000 + 1e6, v * 0.5 - 1e6, u * v]
}

/**
 * Builds an irregular ascending axis over [0, 1].
 * @param {number} count Number of parameters.
 * @param {() => number} random Number generator.
 * @returns {number[]} Ordered parameters.
 */
function axis(count, random) {
    return Array.from({ length: count }, (_, index) => (index + 0.3 * random()) / (count - 0.5))
}

/**
 * Runs one grid scan and records every probe in evaluation order.
 * @param {(uv: number[]) => number[]} surface Analytic surface.
 * @param {number[]} target Projection target.
 * @param {number[][]} axes U and V lattice parameters.
 * @param {object|null} context Lattice cache, or null to scan a fresh grid completely.
 * @param {boolean} includeMaxima Whether to request maxima.
 * @returns {{seeds: object[], probes: number[][]}} Ordered seeds and probe parameters.
 */
function scan(surface, target, axes, context, includeMaxima = false) {
    const probes = []
    const seeds = SurfaceExtremaGrid.collectSeeds(
        {},
        target,
        axes[0],
        axes[1],
        context,
        surface,
        (uv) => {
            probes.push(uv.slice())
            return surface(uv)
        },
        includeMaxima,
        false
    )
    return { seeds, probes }
}

/**
 * Draws targets on, near and far from a surface, at its nodes and halfway between nodes.
 * @param {(uv: number[]) => number[]} surface Analytic surface.
 * @param {number[][]} axes U and V lattice parameters.
 * @param {() => number} random Number generator.
 * @returns {number[][]} Projection targets.
 */
function targets(surface, axes, random) {
    const [u, v] = axes
    const result = []
    for (let index = 0; index < 30; index += 1) {
        const i = Math.floor(random() * (u.length - 1))
        const j = Math.floor(random() * (v.length - 1))
        const node = surface([u[i], v[j]])
        const next = surface([u[i + 1], v[j]])
        const inside = surface([random(), random()])
        const offset = 10 ** (4 * random() - 3)
        result.push(
            node,
            inside,
            node.map((value, k) => 0.5 * (value + next[k]))
        )
        result.push(inside.map((value) => value + offset * (random() - 0.5)))
    }
    result.push(surface([u[0], v[0]]), surface([u.at(-1), v.at(-1)]), surface([u[0], v.at(-1)]), surface([u.at(-1), v[0]]))
    result.push([0, 0, 0], [-0, -0, -0], [1e9, -1e9, 1e9], [1e200, 0, 0], [NaN, 0, 0], [Infinity, 0, 0])
    return result
}

test('a reused extrema grid yields the seeds and the probe order of a complete scan', () => {
    const random = createRandom(7)
    for (const [name, surface] of Object.entries(SURFACES)) {
        for (const [nu, nv] of [
            [2, 2],
            [5, 5],
            [6, 9],
            [13, 4],
            [44, 44],
            [33, 62]
        ]) {
            const axes = [axis(nu, random), axis(nv, random)]
            const context = new BsplineSurfaceEvaluationContext().resolveSurface({})
            for (const [index, target] of targets(surface, axes, random).entries()) {
                const label = `${name} ${nu}x${nv} target ${index}`
                assert.deepStrictEqual(scan(surface, target, axes, context), scan(surface, target, axes, null), label)
            }
        }
    }
})

test('active rows beside uniform corner blocks see the current target’s neighboring face owners', () => {
    const size = ExtremaGridBlocks.SIZE
    const u = Array.from({ length: 3 * size + 2 }, (_, index) => index)
    const v = Array.from({ length: 3 * size + 3 }, (_, index) => index)
    const context = new BsplineSurfaceEvaluationContext().resolveSurface({})
    const surface = SURFACES.plane
    // An interior target on a plane leaves a cross of active blocks around its two axes.
    // Move the cross over both block boundaries and into the final partial row and column.
    for (const a of [size - 0.25, size, size + 0.25, 2 * size, u.at(-1), -1, u.at(-1) + 1]) {
        for (const b of [size + 0.5, size, size - 0.5, 2 * size, v.at(-1), -1, v.at(-1) + 1]) {
            const target = surface([a, b])
            const fresh = scan(surface, target, [u, v], null)
            assert.deepStrictEqual(scan(surface, target, [u, v], context), fresh, String(target))
        }
    }
})

test('maxima requests and grids with coincident nodes are still scanned completely after reuse', () => {
    const random = createRandom(11)
    const axes = [axis(17, random), axis(14, random)]
    /**
     * Collapses the lower V border into one point.
     * @param {number[]} uv Surface parameters.
     * @returns {number[]} Point on a cone with its apex at V zero.
     */
    const cone = ([u, v]) => [v * Math.cos(6 * u), v * Math.sin(6 * u), v]
    axes[1][0] = 0
    for (const [surface, includeMaxima] of [
        [SURFACES.wave, true],
        [cone, false],
        [cone, true]
    ]) {
        const context = new BsplineSurfaceEvaluationContext().resolveSurface({})
        for (const target of targets(surface, axes, random)) {
            assert.deepStrictEqual(scan(surface, target, axes, context, includeMaxima), scan(surface, target, axes, null, includeMaxima))
        }
    }
})

test('a proven block corner is the endpoint that every edge of the block selects by rounded distances', () => {
    const random = createRandom(3)
    let proven = 0
    let open = 0
    for (const surface of Object.values(SURFACES)) {
        const nu = 22
        const nv = 15
        const [u, v] = [axis(nu, random), axis(nv, random)]
        const points = new Float64Array(nu * nv * 5)
        for (let node = 0; node < nu * nv; node += 1) {
            points.set(surface([u[Math.floor(node / nv)], v[node % nv]]), node * 5 + 2)
        }
        /**
         * Accumulates squared coordinate differences in X, Y, Z order.
         * @param {ArrayLike<number>} a First XYZ.
         * @param {ArrayLike<number>} b Second XYZ.
         * @returns {number} Squared distance.
         */
        const squared = (a, b) => (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2])
        /**
         * Reads one node.
         * @param {number} node Row-major node index.
         * @returns {Float64Array} XYZ view.
         */
        const at = (node) => points.subarray(node * 5 + 2, node * 5 + 5)
        const blocks = ExtremaGridBlocks.create(points, nu, nv)
        assert.equal(blocks.rows, Math.ceil((nu - 1) / ExtremaGridBlocks.SIZE))
        assert.equal(blocks.columns, Math.ceil((nv - 1) / ExtremaGridBlocks.SIZE))
        const corners = new Int32Array(blocks.rows * blocks.columns)
        for (const target of targets(surface, [u, v], random)) {
            ExtremaGridBlocks.classify(blocks, target, nv, corners)
            for (let face = 0; face < (nu - 1) * (nv - 1); face += 1) {
                const i = Math.floor(face / (nv - 1))
                const j = face % (nv - 1)
                const corner = corners[Math.floor(i / ExtremaGridBlocks.SIZE) * blocks.columns + Math.floor(j / ExtremaGridBlocks.SIZE)]
                if (corner === ExtremaGridBlocks.ACTIVE) {
                    open += 1
                    continue
                }
                proven += 1
                const node = i * nv + j
                const keepsU = corner < nv
                const keepsV = corner % nv === 0
                for (const [first, second, keepsFirst] of [
                    [node, node + nv, keepsU],
                    [node + 1, node + nv + 1, keepsU],
                    [node, node + 1, keepsV],
                    [node + nv, node + nv + 1, keepsV]
                ]) {
                    const difference = squared(target, at(first)) - squared(target, at(second))
                    const threshold = squared(at(first), at(second)) - 2e-9
                    assert.equal(difference <= -threshold, keepsFirst)
                    assert.equal(difference >= threshold, !keepsFirst)
                }
            }
        }
    }
    assert.ok(proven > 0 && open > 0, `${proven} proven and ${open} open faces`)
})
