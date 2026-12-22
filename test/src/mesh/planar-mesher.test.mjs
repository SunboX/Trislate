import { PlanarMesher } from '../../../src/mesh/sampler/planar-mesher.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('triangulates a convex planar quad into two triangles', () => {
    const result = PlanarMesher.triangulate([
        [-5, 0, 5],
        [-5, 0, -5],
        [-5, 10, -5],
        [-5, 10, 5]
    ])

    assert.equal(result.indices.length, 6)
    assert.deepEqual(
        [...new Set(result.indices)].sort((a, b) => a - b),
        [0, 1, 2, 3]
    )
})

test('triangulates a concave planar polygon without covering exterior area', () => {
    const vertices = [
        [0, 0, 0],
        [3, 0, 0],
        [3, 1, 0],
        [1.5, 0.5, 0],
        [0, 1, 0]
    ]
    const result = PlanarMesher.triangulate(vertices, [0, 0, 1])

    assert.equal(result.indices.length, 9)
    assert.deepEqual(
        [...new Set(result.indices)].sort((a, b) => a - b),
        [0, 1, 2, 3, 4]
    )
    assert.equal(triangleAreaSum(vertices, result.indices), polygonArea(vertices))
})

function polygonArea(vertices) {
    let area = 0
    for (let vertexIndex = 0; vertexIndex < vertices.length; vertexIndex += 1) {
        const current = vertices[vertexIndex]
        const next = vertices[(vertexIndex + 1) % vertices.length]
        area += current[0] * next[1] - next[0] * current[1]
    }
    return Math.abs(area / 2)
}

function triangleAreaSum(vertices, indices) {
    let area = 0
    for (let indexOffset = 0; indexOffset < indices.length; indexOffset += 3) {
        const a = vertices[indices[indexOffset]]
        const b = vertices[indices[indexOffset + 1]]
        const c = vertices[indices[indexOffset + 2]]
        area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
    }
    return area
}
