import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(resolve(REFERENCE_DIAGNOSTIC_MODULE))({
    print() {},
    printErr() {}
})

test('face serialization uses sampler bindings for indexed nodes and welds unregistered raw vertices', async () => {
    const reference = await referencePromise
    const positions = [[0, 0, -0], [2, 0, 0], [0, 2, 0], [0, 0, -0], [11, 22, 33], [0, 0, -0], [0, 0, 3]]
    const indices = [0, 1, 2, 5, 6, 1]
    const face = {
        sameSense: true,
        computedNaturalBoundary: true,
        surface: { entity: { name: 'TOROIDAL_SURFACE', linkedArgs: ['', null, 3.7, 1.2] } },
        bounds: []
    }
    const stored = SurfaceSampler.sample({ ...face, storedTriangulation: { positions, indices } }, {})
    const raw = { positions, indices, normals: positions.map(() => [0, 0, 1]) }
    // Nodes 0, 3 and 5 share XYZ. Node 3 is a registered, unused frontier node,
    // while node 4 is an unbound interior candidate in the partial triangulation.
    const cases = [
        { name: 'stored triangulation', sample: stored, kept: [0, 1, 2, 3, 4, 5, 6], triangles: indices },
        {
            name: 'registered frontier and interior candidates',
            sample: { ...raw, retainedBoundaryVertexCount: 4, preserveVertices: true },
            kept: [0, 1, 2, 3, 5, 6],
            triangles: [0, 1, 2, 4, 5, 1]
        },
        { name: 'unregistered raw vertices', sample: raw, kept: [0, 1, 2, 6], triangles: [0, 1, 2, 0, 3, 1] }
    ]
    for (const angle of [0, 0.37]) {
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const matrix = [[cosine, -sine, 0, 1.125], [sine, cosine, 0, -2.25], [0, 0, 1, 0.75], [0, 0, 0, 1]]
        for (const { name, sample, kept, triangles } of cases) {
            const expected = reference.TraceTriangulationLocation({ matrix, points: kept.map((index) => positions[index]), indices: triangles })
            assert.equal(expected.success, true)
            const mesh = MeshGroupWriter.write([{ face, sample: structuredClone(sample) }], {
                matrix: expected.matrix,
                placementTransformForm: expected.transformForm,
                positionScale: 1
            })
            assert.deepEqual(mesh.attributes.position.array, expected.exportedPoints.flat(), name)
            assert.deepEqual(mesh.attributes.normal.array, expected.exportedNormals.flat(), name)
            assert.deepEqual(mesh.index.array, triangles, name)
        }
    }
})
