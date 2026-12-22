import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('serializeMeshFaceEntries preserves face ranges and deduplicates face-local vertices', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')

    const mesh = MeshGroupWriter.write(
        [
            {
                face: {},
                sample: {
                    positions: [
                        [0, 0, 0],
                        [1, 0, 0],
                        [1, 0, 0],
                        [0, 1, 0]
                    ],
                    normals: [
                        [0, 0, 1],
                        [0, 0, 1],
                        [0, 0, 1],
                        [0, 0, 1]
                    ],
                    indices: [0, 1, 3, 0, 2, 3]
                }
            }
        ],
        {
            name: 'synthetic',
            color: [0.25, 0.5, 0.75],
            matrix: AffineTransform.identity(),
            positionScale: 2
        }
    )

    assert.deepEqual(mesh, {
        name: 'synthetic',
        attributes: {
            position: {
                array: [0, 0, 0, 2, 0, 0, 0, 2, 0]
            },
            normal: {
                array: [0, 0, 1, 0, 0, 1, 0, 0, 1]
            }
        },
        index: {
            array: [0, 1, 2, 0, 1, 2]
        },
        color: [0.25, 0.5, 0.75],
        brep_faces: [
            {
                first: 0,
                last: 1,
                color: null
            }
        ]
    })
})

test('serializeMeshFaceEntries retains the reference face record when tessellation is empty', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')

    assert.deepEqual(
        MeshGroupWriter.write(
            [
                {
                    face: {},
                    sample: {
                        positions: [],
                        normals: [],
                        indices: []
                    }
                }
            ],
            {
                name: 'empty',
                color: null,
                matrix: AffineTransform.identity(),
                positionScale: 1
            }
        ),
        {
            name: 'empty',
            attributes: { position: { array: [] }, normal: { array: [] } },
            index: { array: [] },
            brep_faces: [{ first: 0, last: -1, color: null }]
        }
    )
})

test('serializeMeshFaceEntries omits isolated sample nodes that no triangle references', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')

    const mesh = MeshGroupWriter.write(
        [
            {
                face: {},
                sample: {
                    positions: [
                        [0, 0, 0],
                        [99, 99, 99],
                        [1, 0, 0],
                        [0, 1, 0]
                    ],
                    normals: [
                        [0, 0, 1],
                        [0, 0, 1],
                        [0, 0, 1],
                        [0, 0, 1]
                    ],
                    indices: [0, 2, 3]
                }
            }
        ],
        {
            name: 'isolated-node',
            color: null,
            matrix: AffineTransform.identity(),
            positionScale: 1
        }
    )

    assert.deepEqual(mesh.attributes.position.array, [0, 0, 0, 1, 0, 0, 0, 1, 0])
    assert.deepEqual(mesh.index.array, [0, 1, 2])
})

test('serializeMeshFaceEntries computes area-weighted normals from the retained triangle graph', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')
    const mesh = MeshGroupWriter.write(
        [
            {
                face: {},
                sample: {
                    positions: [
                        [0, 0, 0],
                        [2, 0, 0],
                        [0, 1, 0],
                        [0, 0, 0],
                        [0, 0, 3]
                    ],
                    normals: Array.from({ length: 5 }, () => [0, 0, 1]),
                    indices: [0, 1, 2, 3, 4, 1]
                }
            }
        ],
        { name: 'joined-facets', color: null, matrix: AffineTransform.identity(), positionScale: 1 }
    )

    assert.equal(mesh.attributes.position.array.length, 12, 'Coincident source nodes remain merged before normal accumulation')
    const actual = mesh.attributes.normal.array
    for (const offset of [0, 3]) {
        assert.ok(Math.abs(actual[offset]) < 1e-7)
        assert.ok(Math.abs(actual[offset + 1] - 3 / Math.sqrt(10)) < 1e-7)
        assert.ok(Math.abs(actual[offset + 2] - 1 / Math.sqrt(10)) < 1e-7)
    }
    assert.deepEqual(actual.slice(6, 9), [0, 0, 1])
    assert.deepEqual(actual.slice(9, 12), [0, 1, 0])
})

test('serializeMeshFaceEntries transforms oriented graph normals and reference unused-node fallback', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')
    const mesh = MeshGroupWriter.write(
        [
            {
                face: { sameSense: false },
                sample: {
                    positions: [
                        [0, 0, 0],
                        [1, 0, 0],
                        [0, 1, 0],
                        [2, 2, 2]
                    ],
                    normals: Array.from({ length: 4 }, () => [0, 0, -1]),
                    indices: [0, 2, 1],
                    preserveUnusedVertices: true
                }
            }
        ],
        {
            name: 'placed-reversed-face',
            color: null,
            matrix: [
                [1, 0, 0, 3],
                [0, 0, -1, 5],
                [0, 1, 0, 7],
                [0, 0, 0, 1]
            ],
            positionScale: 10
        }
    )
    // Face serializer reverses every component after transforming the stored normal.
    assert.deepEqual(mesh.attributes.normal.array, [-0, 1, -0, -0, 1, -0, -0, 1, -0, -0, 1, -0])
})

test('serializeMeshFaceEntries retains registered boundary slots and drops unused control candidates', async () => {
    const { MeshGroupWriter } = await import('../../../src/mesh/serialization/group.mjs')
    const mesh = MeshGroupWriter.write(
        [
            {
                face: { sameSense: false },
                sample: {
                    positions: [
                        [0, 0, 0],
                        [2, 0, 0],
                        [0, 2, 0],
                        [0, 0, 0],
                        [7, 7, 7],
                        [2, 2, 0]
                    ],
                    normals: Array.from({ length: 6 }, () => [0, 0, -1]),
                    indices: [0, 2, 1, 1, 2, 5],
                    retainedBoundaryVertexCount: 4
                }
            }
        ],
        { name: 'registered-frontier', color: null, matrix: AffineTransform.identity(), positionScale: 1 }
    )
    assert.deepEqual(mesh.attributes.position.array, [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0, 2, 2, 0])
    assert.deepEqual(mesh.index.array, [0, 2, 1, 1, 2, 4])
    assert.deepEqual(
        mesh.attributes.normal.array.slice(9, 12),
        [-0, -0, -1],
        'An isolated reference boundary node uses the face normal fallback'
    )
    assert.equal(new Set(mesh.index.array).has(3), false, 'Coincident registered boundary node retains its independent unused slot')
})
