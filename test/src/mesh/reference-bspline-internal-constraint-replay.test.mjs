import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Returns the signed double area of a polygon. */
function polygonArea2(points) {
    return points.reduce((sum, point, index) => {
        const next = points[(index + 1) % points.length]
        return sum + point[0] * next[1] - point[1] * next[0]
    }, 0)
}

/** Returns twice the total unsigned area of the emitted triangles. */
function triangleArea2(positions, indices) {
    let result = 0
    for (let index = 0; index < indices.length; index += 3) {
        const [a, b, c] = indices.slice(index, index + 3).map((value) => positions[value])
        result += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    }
    return result
}

/** Checks coverage and the actual constrained links without prescribing triangle order. */
function assertFixedLinks(points, boundary, fixed) {
    const result = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(points, [], null, 'bowyer_watson', 'replay', {
        constraintEdges: [...boundary, ...fixed],
        constraintBoundaryEdges: boundary,
        applyReplayFrontierAdjust: true,
        preserveReplayTriangleOrder: true,
        boundaryInsertionOrder: 'source'
    })
    const links = new Set()
    for (let index = 0; index < result.indices.length; index += 3) {
        const triangle = result.indices.slice(index, index + 3)
        for (let side = 0; side < 3; side += 1) {
            links.add([triangle[side], triangle[(side + 1) % 3]].sort((a, b) => a - b).join(','))
        }
    }
    for (const edge of fixed) {
        assert.ok(links.has(edge.toSorted((a, b) => a - b).join(',')), 'The reference fixed edge remains in the mesh')
    }
    const area = Math.abs(polygonArea2(points))
    assert.ok(Math.abs(triangleArea2(result.positions, result.indices) - area) < 1e-8 * area + 1e-10)
}

test('reference replay inserts either fixed diagonal and preserves polygon area', () => {
    const polygon = [[0, 0], [4, 0], [5, 3], [0, 4]]
    for (const angle of [0, 0.37, 1.13]) {
        for (const scale of [0.1, 1, 23]) {
            const cos = Math.cos(angle)
            const sin = Math.sin(angle)
            const points = polygon.map(([x, y]) => [scale * (x * cos - y * sin) + 3, scale * (x * sin + y * cos) - 2])
            for (let shift = 0; shift < 4; shift += 1) {
                const boundary = points.slice(shift).concat(points.slice(0, shift))
                for (const diagonal of [[0, 2], [1, 3]]) {
                    assertFixedLinks(boundary, [[0, 1], [1, 2], [2, 3], [3, 0]], [diagonal])
                }
            }
        }
    }
})

test('reference replay inserts multiple fixed spokes without losing coverage', () => {
    for (const count of [5, 6, 8]) {
        for (const angle of [0.1, 0.83]) {
            const points = Array.from({ length: count }, (_, index) => {
                const theta = angle + (2 * Math.PI * index) / count
                return [3 * Math.cos(theta), 2 * Math.sin(theta)]
            })
            const boundary = points.map((_, index) => [index, (index + 1) % count])
            for (let anchor = 0; anchor < count; anchor += 1) {
                const spokes = Array.from({ length: count - 3 }, (_, index) => [anchor, (anchor + index + 2) % count])
                assertFixedLinks(points, boundary, spokes)
            }
        }
    }
})
