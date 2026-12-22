import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { enumerateUnlabelledCompoundMeshes } from '../../../src/serialize/unlabelled-compound-meshes.mjs'
import { cloneStoredTriangulation } from '../../../src/serialize/triangulation-export.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'

/** The fixture is a bicubic Bézier patch with X=6u and Y=4.5v. Differentiate its control net directly. */
function patchDirection(x, y) {
    const u = x / 6
    const v = y / 4.5
    const dzdu = 2.1 * (1 - 2 * u) * (-0.25 + 3.75 * v * (1 - v) ** 2)
    const dzdv = 2.1 * u * (1 - u) * 3.75 * (1 - v) * (1 - 3 * v)
    const direction = [-dzdu / 6, -dzdv / 4.5, 1]
    return direction.map((value) => value / Math.hypot(...direction))
}

for (const moved of [false, true]) {
    test(`optional surface normals follow the bicubic support in serial and worker jobs (moved=${moved})`, async () => {
        const scale = moved ? 0.7 : 1
        const bytes = buildNaturalBsplineSurfaceFixture(scale, moved)
        const baseline = await ReadStepFile(bytes, null)
        const enriched = await ReadStepFile(bytes, null, { includeSurfaceNormals: true })
        const parallel = await ReadStepFile(bytes, null, {
            includeSurfaceNormals: true,
            parallelMesh: {
                /** Cross the structured-clone boundary used by browser mesh workers. */
                async runMeshJobs(jobs, runJob) {
                    return Promise.all(jobs.map((job) => runJob(structuredClone(job))))
                }
            }
        })
        assert.equal(enriched.success, true)
        assert.equal(enriched.meshes.length, 1)
        assert.deepEqual(enriched, parallel)
        const mesh = enriched.meshes[0]
        const points = mesh.attributes.position.array
        const analytic = mesh.attributes.surfaceNormal.array
        assert.equal(analytic.length, points.length)
        assert.ok(points.length > 12)
        let greatestNormalDifference = 0
        for (let offset = 0; offset < points.length; offset += 3) {
            const normal = moved
                ? patchDirection((points[offset + 1] + 8) / scale, (13 - points[offset]) / scale)
                : patchDirection(points[offset], points[offset + 1])
            const expected = moved ? [-normal[1], normal[0], normal[2]] : normal
            const direction = analytic.slice(offset, offset + 3)
            assert.ok(Math.hypot(...direction.map((value, axis) => value - expected[axis])) < 1e-6)
            greatestNormalDifference = Math.max(greatestNormalDifference,
                Math.hypot(...direction.map((value, axis) => value - mesh.attributes.normal.array[offset + axis])))
        }
        assert.ok(greatestNormalDifference > 1e-3)
        delete mesh.attributes.surfaceNormal
        assert.deepEqual(enriched, baseline)
    })
}

test('surface normals follow node compaction, face reversal and nested occurrence rotation with a faceted fallback', () => {
    const matrix = AffineTransform.identity()
    const surface = [-1 / Math.sqrt(2), 0, -1 / Math.sqrt(2)]
    const entries = [{
        face: { sameSense: false, computedShellReversed: false },
        sample: {
            positions: [[0, 0, 0], [7, 7, 7], [1, 0, 0], [0, 1, 0]],
            indices: [0, 3, 2],
            normals: [surface, [1, 0, 0], [0, 0, 0], surface],
            preserveVertices: true
        }
    }]
    const mesh = MeshGroupWriter.write(entries, {
        positionScale: 1, matrix, retainTriangulation: true, deferOccurrenceAttributes: true,
        meshingSettings: { includeSurfaceNormals: true }
    })
    const rotation = [[0, -1, 0, 3], [1, 0, 0, 4], [0, 0, 1, 5], [0, 0, 0, 1]]
    const stored = mesh.sourceTriangulation
    const once = cloneStoredTriangulation(mesh, stored, { matrix: rotation, form: null })
    const twice = cloneStoredTriangulation(once, once.sourceTriangulation, { matrix: rotation, form: null })
    const expected = [0, surface[0], surface[2]]
    assert.ok(Math.hypot(...once.attributes.surfaceNormal.array.slice(0, 3).map((v, i) => v - expected[i])) < 1e-12)
    assert.deepEqual(once.attributes.surfaceNormal.array.slice(3, 6), once.attributes.normal.array.slice(3, 6))
    assert.equal(once.attributes.surfaceNormal.array[5], -1)
    assert.ok(Math.hypot(...twice.attributes.surfaceNormal.array.slice(0, 3).map((v, i) => v - [-surface[0], 0, surface[2]][i])) < 1e-12)
    assert.equal(twice.attributes.surfaceNormal.array.length, twice.attributes.position.array.length)
})

test('standalone faces retain aligned optional normals when a compound also contains faceted geometry', () => {
    const direction = [0, Math.SQRT1_2, Math.SQRT1_2]
    const indexed = {
        attributes: { position: { array: [0, 0, 0] }, normal: { array: [0, 0, 1] } },
        index: { array: [] },
        brep_faces: []
    }
    const curved = { ...indexed, attributes: { ...indexed.attributes, surfaceNormal: { array: direction } } }
    const [compound] = enumerateUnlabelledCompoundMeshes([indexed, curved, indexed])
    assert.deepEqual(compound.attributes.surfaceNormal.array, [0, 0, 1, ...direction, 0, 0, 1])
    assert.equal(enumerateUnlabelledCompoundMeshes([indexed])[0].attributes.surfaceNormal, undefined)
})
