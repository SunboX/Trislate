import assert from 'node:assert/strict'

/** Returns a triangle multiset that preserves winding while ignoring cyclic vertex rotation. */
function orientedTriangleKeys(indices) {
    return Array.from({ length: indices.length / 3 }, (_, index) => {
        const [a, b, c] = indices.slice(index * 3, index * 3 + 3)
        return [`${a},${b},${c}`, `${b},${c},${a}`, `${c},${a},${b}`].sort()[0]
    }).sort()
}

/** Extracts the referenced vertex IDs and triangle indices of one public face. */
function faceGraph(mesh, faceIndex) {
    const face = mesh.brep_faces[faceIndex]
    const indices = mesh.index.array.slice(face.first * 3, (face.last + 1) * 3)
    return { indices, vertexIds: [...new Set(indices)] }
}

/** Compares all retained points and oriented geometric triangles, including duplicate apex nodes. */
export function assertReferenceFaceGraph(actual, expected, faceIndex) {
    const source = faceGraph(actual, faceIndex)
    const reference = faceGraph(expected, faceIndex)
    assert.equal(source.vertexIds.length, reference.vertexIds.length, 'Reference retained vertex count')
    const referencePoints = reference.vertexIds.map((index) => expected.attributes.position.array.slice(index * 3, index * 3 + 3))
    const referenceGroups = referencePoints.map((point) => referencePoints.findIndex((candidate) =>
        Math.hypot(...point.map((value, axis) => value - candidate[axis])) < 1e-9))
    const sourceGroups = source.vertexIds.map((index) => {
        const point = actual.attributes.position.array.slice(index * 3, index * 3 + 3)
        const distances = referencePoints.map((candidate) => Math.hypot(...point.map((value, axis) => value - candidate[axis])))
        const nearestDistance = Math.min(...distances)
        assert.ok(nearestDistance < 1e-9, `Reference retained point differs by ${nearestDistance}`)
        return referenceGroups[distances.indexOf(nearestDistance)]
    })
    // Reference keeps two parameter-space nodes at a collapsed boundary even though their
    // 3D coordinates coincide. Preserve their multiplicity while comparing rendered edges.
    assert.deepEqual(sourceGroups.toSorted((a, b) => a - b), referenceGroups.toSorted((a, b) => a - b), 'Reference point multiplicity')
    const sourceMapping = new Map(source.vertexIds.map((index, offset) => [index, sourceGroups[offset]]))
    const referenceMapping = new Map(reference.vertexIds.map((index, offset) => [index, referenceGroups[offset]]))
    assert.deepEqual(
        orientedTriangleKeys(source.indices.map((index) => sourceMapping.get(index))),
        orientedTriangleKeys(reference.indices.map((index) => referenceMapping.get(index))),
        'Reference complete oriented geometric triangle graph'
    )
}
