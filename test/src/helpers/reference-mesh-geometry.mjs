import assert from 'node:assert/strict'

/** Compares complete reference point, normal and oriented triangle geometry after independent vertex matching. */
export function assertReferenceMesh(source, reference) {
    assert.equal(source.attributes.position.array.length, reference.attributes.position.array.length, 'Reference vertex count')
    assert.equal(source.index.array.length, reference.index.array.length, 'Reference triangle count')
    const points = Array.from({ length: reference.attributes.position.array.length / 3 }, (_, index) =>
        reference.attributes.position.array.slice(index * 3, index * 3 + 3)
    )
    const remap = Array.from({ length: source.attributes.position.array.length / 3 }, (_, index) => {
        const point = source.attributes.position.array.slice(index * 3, index * 3 + 3)
        const distances = points.map((candidate) => Math.hypot(...point.map((value, axis) => value - candidate[axis])))
        const nearest = distances.indexOf(Math.min(...distances))
        assert.ok(distances[nearest] < 1e-5, 'Reference vertex coordinates')
        const normal = source.attributes.normal.array.slice(index * 3, index * 3 + 3)
        const expectedNormal = reference.attributes.normal.array.slice(nearest * 3, nearest * 3 + 3)
        assert.ok(Math.hypot(...normal.map((value, axis) => value - expectedNormal[axis])) < 1e-5, `Reference normal at ${point}: ${normal} versus ${expectedNormal}`)
        return nearest
    })
    assert.equal(new Set(remap).size, points.length, 'Reference vertex coverage')
    /** Canonicalizes triangle cyclic rotations while preserving winding. */
    const triangles = (indices, mapping = null) => Array.from({ length: indices.length / 3 }, (_, index) => {
        const triangle = indices.slice(index * 3, index * 3 + 3).map((node) => mapping ? mapping[node] : node)
        const start = triangle.indexOf(Math.min(...triangle))
        return [...triangle.slice(start), ...triangle.slice(0, start)].join(',')
    }).sort()
    assert.deepEqual(triangles(source.index.array, remap), triangles(reference.index.array), 'Reference oriented triangle graph')
}
