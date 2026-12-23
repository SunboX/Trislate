import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
const settings = [null, { linearUnit: 'inch' }, { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 }]

for (const [description, options] of [
    ['cone continuation', { radius: 2.4, height: 7.3, coneContinuation: true }],
    [
        'oppositely stored conical shoulder',
        { radius: 5.2, height: 4, coneContinuation: true, coneSharedEdgeSense: false, coneSameSense: true }
    ],
    ['conical apex before the cylinder', { radius: 1.8, height: 6.2, apexPredecessor: true, faceSameSense: true }],
    ['spherical cap after the cylinder', { radius: 2.2, height: 3.2, sphericalCap: { axis: [0, 0, 1] } }],
    [
        'cone adjoining a perforated cylinder',
        {
            radius: 3.6,
            height: 5.7,
            rotated: true,
            coneContinuation: true,
            holes: [
                { startAngle: 1.24, endAngle: 2.15, splineRails: true },
                { startAngle: 2.9, endAngle: 3.45 }
            ]
        }
    ],
    [
        'crossing cylinders sharing a tilted ellipse',
        {
            radius: 1.9,
            height: 4.5,
            secondRailTilt: 0.3,
            intersectingCylinder: { length: 5.1, meridian: 0.73, vertexAngle: 1.24 }
        }
    ],
    [
        'opposite owner order on a tilted ellipse',
        {
            radius: 2.1,
            height: 6.1,
            secondRailTilt: 0.53,
            rotated: true,
            intersectingCylinder: { length: 3.7, meridian: -0.5, vertexAngle: 2.36, first: true }
        }
    ]
]) {
    test(`shared cylinder rails preserve the complete mesh for ${description}`, async () => {
        const bytes = buildSeparateCircularCylinderFixture(options)
        const reference = await referencePromise
        for (const parameters of settings) {
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(actual.meshes.length, 1)
            assert.equal(actual.meshes[0].brep_faces.length, 2)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
        }
    })
}

const profiles = [
    [[3, 6]],
    [
        [4, 2],
        [2, 5]
    ],
    [
        [2.3, 1],
        [5, 1.3],
        [2.3, 4]
    ],
    [
        [2, 4.2],
        [3, 2],
        [1.6, 4],
        [4.4, 1.6],
        [3.1, 1.2]
    ]
]

for (const sections of profiles) {
    for (const placement of [
        {},
        { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] },
        { permutation: [2, 0, 1], translation: [-1.7, 4.3, 2.9] }
    ]) {
        const axis = placement.permutation?.indexOf(2) ?? 2
        test(`whole-shape deflection and shared shoulders of a ${sections.length}-section sleeve along axis ${axis}`, async () => {
            const bytes = buildSteppedSleeveFixture({ sections, bore: 1.1, phase: 0.19, placement })
            const reference = await referencePromise
            const diameter = 2 * Math.max(...sections.map(([radius]) => radius))
            const height = sections.reduce((total, [, length]) => total + length, 0)
            for (const parameters of settings) {
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                // Relative deflection uses the mean extent of the entire shell, including the tolerance
                // at both ends of each axis. A rigid permutation must leave that mean unchanged.
                const scale = parameters?.linearUnit === 'inch' ? 1 / 25.4 : 1
                const meanExtent = ((2 * diameter + height) / 3) * scale + 2 * 1e-7
                const deflection = parameters?.linearDeflection ?? meanExtent * 0.001
                let checked = false
                const actual = await ReadStepFile(bytes, parameters, {
                    parallelMesh: {
                        /**
                         * Checks the settings actually used by the mesh worker before running its normal job.
                         * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs for this one connected shell.
                         * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} runJob Default worker implementation.
                         * @returns {Promise<object[]>} Unmodified mesh results, in order.
                         */
                        async runMeshJobs(jobs, runJob) {
                            assert.equal(jobs.length, 1)
                            const mesh = jobs[0].options.meshingSettings
                            assert.ok(Math.abs(mesh.shapeBoundingBoxGap * scale - 1e-7) < 1e-15)
                            assert.ok(Math.abs(mesh.shapeAverageBoundingBoxSize * scale - meanExtent) < 1e-13)
                            assert.ok(Math.abs(mesh.workingLinearDeflection - deflection) < 1e-15)
                            checked = true
                            return [await runJob(jobs[0])]
                        }
                    }
                })
                assert.equal(checked, true)
                assert.equal(actual.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(actual.meshes[0].brep_faces.length, 2 * sections.length + 2)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
            }
        })
    }
}

for (const options of [
    { circle: true, major: 3.6, axis: [2, 1, -1], seam: 1.28, height: 5.1, curvedTrim: true },
    { circle: false, major: 4.7, minor: 2.4, axis: [1, -3, 2], seam: 0.31, height: 6, curvedTrim: true }
]) {
    const basis = options.circle ? 'circular' : 'elliptical'
    test(`periodic ${basis} extrusion with a spline connector retains reference geometry and shading`, async () => {
        const bytes = buildPeriodicNotchedExtrusionFixture(options)
        const reference = await referencePromise
        for (const parameters of settings) {
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(actual.meshes.length, 1)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
            for (const mesh of comparison.meshes) {
                assert.equal(mesh.attributes.position.float32DifferentScalars, 0)
                assert.equal(mesh.attributes.normal.float32DifferentScalars - mesh.attributes.normal.float32SignedZeroDifferences, 0)
            }
        }
    })
}
