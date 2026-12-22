import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    computeControlTriangleNormal,
    squareControlChordDeflection
} from '../../../src/mesh/sampler/bspline/refinement/control-triangle-geometry.mjs'

/** Retains the pre-optimization vector arithmetic as an independent operation-order oracle. */
function vectorNormal(nodes, scale) {
    const links = nodes.map((node, index) => Vector3.subtract(nodes[(index + 1) % 3].position, node.position))
    if (links.some((link) => Vector3.dot(link, link) * scale * scale < 1e-12)) return null
    const a = Vector3.subtract(nodes[1].uv, nodes[0].uv)
    const b = Vector3.subtract(nodes[2].uv, nodes[1].uv)
    if (Math.abs(a[0] * b[1] - a[1] * b[0]) <= 1e-9) return null
    const normal = Vector3.cross(links[0], links[1])
    const square = Vector3.dot(normal, normal)
    return square <= 2.2250738585072014e-308 ? null : normal.map((value) => value / Math.sqrt(square))
}

/** Retains the original 3D line-style vector expression, including its degenerate branch. */
function vectorDeflection(point, first, last) {
    const direction = Vector3.subtract(last, first)
    const square = Vector3.dot(direction, direction)
    const offset = Vector3.subtract(point, first)
    if (square <= 1e-7 * 1e-7) return Vector3.dot(offset, offset)
    const perpendicular = Vector3.cross(
        offset,
        direction.map((value) => value / Math.sqrt(square))
    )
    return Vector3.dot(perpendicular, perpendicular)
}

test('scalar control geometry preserves raw IEEE results across scales, signed zeros and degeneracies', () => {
    let state = 473
    /** Produces varied repeatable finite coordinates without a fixture-specific geometry. */
    const coordinate = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return (state / 2 ** 32 - 0.5) * 19
    }
    const cases = [
        [
            [0, -0, 0],
            [1, 0, -0],
            [0, 1, 0]
        ],
        [
            [0, 0, 0],
            [1e-7, 0, 0],
            [0, 1, 0]
        ],
        [
            [0, 0, 0],
            [0, 0, 0],
            [0, 1, 0]
        ],
        [
            [0, 0, 0],
            [1, 1, 1],
            [2, 2, 2]
        ],
        ...Array.from({ length: 512 }, () => Array.from({ length: 3 }, () => [coordinate(), coordinate(), coordinate()]))
    ]
    for (const points of cases) {
        for (const scale of [1, 25.4, 304.8, 1 / 304.8]) {
            const nodes = points.map((position) => ({ position, uv: position.slice(0, 2) }))
            assert.deepEqual(computeControlTriangleNormal(...nodes, scale), vectorNormal(nodes, scale))
            const point = [coordinate(), coordinate(), coordinate()]
            assert.ok(Object.is(squareControlChordDeflection(point, points[0], points[1]), vectorDeflection(point, points[0], points[1])))
        }
    }
})

test('control geometry retains exact working-length and UV-area boundary decisions', () => {
    const first = { position: [0, 0, 0], uv: [0, 0] }
    const third = { position: [0, 1, 0], uv: [0, 1] }
    for (const length of [1e-6 * (1 - Number.EPSILON), 1e-6, 1e-6 * (1 + Number.EPSILON)]) {
        for (const area of [1e-9 * (1 - Number.EPSILON), 1e-9, 1e-9 * (1 + Number.EPSILON)]) {
            const second = { position: [length, 0, 0], uv: [area, 0] }
            assert.deepEqual(computeControlTriangleNormal(first, second, third, 1), vectorNormal([first, second, third], 1))
        }
    }
})
