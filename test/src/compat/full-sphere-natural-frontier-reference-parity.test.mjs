import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Creates a sphere with an isolated vertex loop and varied source placement.
 * @param {number} radius Sphere radius in millimetres.
 * @param {boolean} sameSense Orientation of the face relative to its support.
 * @param {number[]} permutation Proper permutation of the three coordinate axes.
 * @returns {Uint8Array} Input with one isolated vertex on the surface.
 */
function sphereFixture(radius, sameSense, permutation) {
    return buildStepFaceSubsetFixture(
        `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=SPHERICAL_SURFACE('',#4,${radius});
#6=CARTESIAN_POINT('',(0.,0.,${radius}));
#7=VERTEX_POINT('',#6);
#8=VERTEX_LOOP('',#7);
#9=FACE_BOUND('',#8,.T.);
#10=ADVANCED_FACE('',(#9),#5,.${sameSense ? 'T' : 'F'}.);
ENDSEC;END-ISO-10303-21;`,
        10,
        { permutation, translation: [7.1, -4.3, 13.7] }
    )
}

for (const [radius, sameSense, permutation] of [
    [0.63, true, [0, 1, 2]],
    [3.71, false, [1, 2, 0]],
    [12.9, true, [2, 0, 1]]
]) {
    test(`full sphere natural frontier retains reference graph: ${radius}/${sameSense}/${permutation}`, async () => {
        const bytes = sphereFixture(radius, sameSense, permutation)
        const reference = await referencePromise
        for (const parameters of [
            null,
            { linearUnit: 'inch' },
            { linearUnit: 'foot' },
            { linearDeflectionType: 'absolute_value', linearDeflection: radius * 0.007, angularDeflection: 0.37 }
        ]) {
            const actual = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Retains working meridian points across both worker boundaries.
                     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs with the transferred topology.
                     * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes one meshing request.
                     * @returns {Promise<object[]>} Serialized meshing results.
                     */
                    async runMeshJobs(jobs, run) {
                        return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                    }
                }
            })
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            const result = compareReferenceMesh(actual.meshes[0], expected.meshes[0], { strictRender: true })
            assert.equal(result.equal, true, `${JSON.stringify(parameters)}: ${JSON.stringify(result)}`)
        }
    })
}

test('two placed full sphere occurrences retain natural seams and oriented normals in every output unit', async () => {
    const bytes = buildRepeatedStepInstanceFixture(sphereFixture(2.6, false, [1, 2, 0]), [
        { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
        { origin: [1.7, -3.3, 4.2], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
    ])
    const reference = await referencePromise
    for (const linearUnit of ['millimeter', 'centimeter', 'meter', 'inch', 'foot']) {
        const expected = reference.ReadStepFile(bytes, { linearUnit })
        assert.equal(expected.success, true)
        assert.equal(expected.meshes.length, 2)
        assert.ok(expected.meshes.every((mesh) => mesh.index.array.length > 0 && mesh.brep_faces.length === 1))
        assert.deepEqual(await ReadStepFile(bytes, { linearUnit }), expected)
    }
})
