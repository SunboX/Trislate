import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

// The same unsplit rails pass through two independent placement frames.
const assembly = buildRepeatedStepInstanceFixture(buildPeriodicLatitudeBandFixture({ seam: 0.41, lowerSeam: 0.41 }), [
    { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
    { origin: [9, -4, 3], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
])

// Keep adjoining faces together so the first owner projects the edge and later
// owners must carry the same vertex coordinates through unit conversions.
for (const [description, bytes, parameters] of [
    ['equal-phase cylinder rails', buildSeparateCircularCylinderFixture({ firstAngle: 0, secondAngle: 0 }), { linearUnit: 'meter' }],
    ['shared cylindrical projection bounds', buildSharedCirclePlanarCylinderFixture(1.7), { linearUnit: 'foot' }],
    ['working toroidal meridian poles', buildSplitMeridianTorusFixture({ rotated: true, splitAngle: 0.83 }), { linearUnit: 'inch' }],
    ['direct conical seam amplification', buildExplicitConicalSeamFixture({ tilt: [0.23, -0.37], angle: 0.16 }), null],
    ['uncut shell assembly range copies', assembly, null],
    [
        'period-normalized physical latitude vertices',
        buildPeriodicLatitudeBandFixture({ seam: 0.31, lowerSeam: 0.31, lower: -0.76, upper: 0.35, laterSharedFacePhase: 1.53 }),
        { linearUnit: 'centimeter' }
    ],
    [
        'spherical pole coordinates before pcurve range copies',
        buildClosedSphericalCircleFixture({
            radius: 1.7,
            latitude: -0.47,
            permutation: [2, 0, 1],
            translation: [-4.7, 2.1, 0],
            phase: 0.23
        }),
        { linearUnit: 'foot', angularDeflection: 0.5 }
    ]
]) {
    test(`raw coordinates preserve reference ${description}`, { timeout: 180000 }, async () => {
        const expected = (await referencePromise).ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
        let transferred = 0
        const parallelMesh = {
            /**
             * Checks vertex provenance after the structured clone used in worker transfers.
             * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs in assembly order.
             * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Mesh one cloned input.
             * @returns {Promise<object[]>} Mesh results in the same order.
             */
            async runMeshJobs(jobs, run) {
                transferred += jobs.length
                return Promise.all(jobs.map((job) => run(structuredClone(job))))
            }
        }
        for (const cloneJobs of [false, true]) {
            const actual = await ReadStepFile(bytes, parameters, cloneJobs ? { parallelMesh } : null)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify({ cloneJobs, parameters, comparison }))
        }
        assert.ok(transferred > 0, 'At least one mesh job must cross the worker boundary')
    })
}
