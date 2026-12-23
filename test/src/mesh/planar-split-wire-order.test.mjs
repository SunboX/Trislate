import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

for (const { points, loop, scale, reversed } of [
    { points: [[-4, 2], [-0.2, 3.7], [5.04, 1.1], [3.7, -3.2], [-2.6, -2.4]], loop: [0, 2, 4, 1, 3], scale: 1, reversed: false },
    { points: [[0, 1.7], [4.4, 0.6], [3.5, 3.9], [1.2, -0.7], [6.3, 2.2]], loop: [2, 1, 0, 4, 3], scale: 25.4, reversed: true }
]) {
    test(`independently split planar loops retain reference vertex and index order at scale ${scale}`, async () => {
        const coordinates = points.map(([x, y]) => [(0.87 * x - 0.32 * y - 1.46) / scale, (0.32 * x + 0.87 * y + 3.15) / scale, 0])
        const fixture = createPlanarWireFixture(coordinates, [loop], {
            millimetersPerUnit: scale,
            faceSameSense: !reversed,
            reverseLineCurves: reversed
        })
        const parameters = reversed
            ? { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.75 }
            : null
        const expected = (await reference).ReadStepFile(fixture.bytes, parameters)
        assert.deepEqual(expected.meshes.map((mesh) => mesh.index.array.length), [3, 3, 3, 3, 3])
        assert.deepEqual(await ReadStepFile(fixture.bytes, parameters), expected)
        const parallelMesh = { runMeshJobs: (jobs, run) => Promise.all(structuredClone(jobs).map(run)) }
        assert.deepEqual(await ReadStepFile(fixture.bytes, parameters, { parallelMesh }), expected)
    })
}
