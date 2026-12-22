import { ProjectionCurveSamples } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-curve-samples.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The compiled original pcurve construction helper supplies parameters and direct point evaluation.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-projection-curve-lattice.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('projection lattices preserve principal knots, exact positions and endpoint parameters', () => {
    for (const { curve, first, last, samples } of fixtures) {
        const original = structuredClone(curve)
        assert.deepEqual(ProjectionCurveSamples.sampleBoundary(curve, first, last), samples)
        const flatOnly = { ...curve }
        delete flatOnly.knots
        delete flatOnly.multiplicities
        assert.deepEqual(ProjectionCurveSamples.sampleBoundary(flatOnly, first, last), samples)
        assert.deepEqual(curve, original)
    }
})

test('nonperiodic trimmed metadata does not clamp the reference source-curve sampling lattice', () => {
    for (const { curve, first, last, samples } of fixtures.filter(({ curve }) => !curve.periodic)) {
        assert.deepEqual(ProjectionCurveSamples.sampleBoundary({ ...curve, domain: [0.27, 0.71] }, first, last), samples)
    }
})
