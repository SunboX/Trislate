import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

// Exercise both sides of shared edges and both curve directions. The spline rails
// deviate slightly from the extrusion, so projection must reconcile the endpoints.
for (const [description, bytes] of [
    ['offset spline rails and a planar cap', buildBsplineExtrusionWireFixture({ perturb: 1e-8, cap: { first: true } }).bytes],
    ['oppositely directed circle and rational arc', buildMixedSphericalTrimStep(true, { radius: 3.4 })],
    ['oblique circular trims on a revolution', buildCircularRevolutionTrimFixture({ phase: 0.19, rotated: true })],
    ['split arcs shared by a sphere and cylinders', buildSharedSphereCylinderFixture({ radius: 3.2, firstAngle: 0.26, splitArc: true })],
    ['a notch across a periodic torus band', buildPeriodicNotchedTorusFixture({ seam: 0.31, lower: -0.62, upper: 0.59 })]
]) {
    test(`curved wire projection preserves the complete rendering of ${description}`, async () => {
        const reference = await referencePromise
        for (const settings of [
            null,
            { angularDeflection: 0.37 },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
            { linearUnit: 'inch' },
            { linearUnit: 'foot' },
            { linearUnit: 'centimeter' },
            { linearUnit: 'meter' },
            { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 1 }
        ]) {
            const expected = reference.ReadStepFile(bytes, settings)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            const actual = await ReadStepFile(bytes, settings)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ settings, comparison }))
        }
    })
}
