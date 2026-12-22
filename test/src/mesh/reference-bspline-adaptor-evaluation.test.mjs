import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/** Restores exact signed-zero samples captured from compiled reference curve adaptors. */
function readReferenceSamples(name) {
    return JSON.parse(readFileSync(new URL('../helpers/' + name, import.meta.url), 'utf8'), (key, value) =>
        value === '__negative_zero__' ? -0 : value
    )
}

// Evaluate positions on the original trim and derivatives on the extended trim separately.
// Each evaluator selects the local polynomial on its own side of a trim endpoint.
const pointFixtures = readReferenceSamples('reference-bspline-adaptor-points.json')
const derivativeFixtures = readReferenceSamples('reference-bspline-adaptor-derivatives.json')

test('point-only curve evaluation preserves reference adaptor endpoints, periods, tiny weights and independent results', () => {
    for (const { curve, adaptorBounds, samples } of pointFixtures) {
        const original = structuredClone(curve)
        for (const { parameter, point } of samples) {
            const actual = BsplineCurve.evaluateAdaptorPoint(curve, parameter, adaptorBounds)
            assert.deepEqual(actual, point)
            actual.fill(999)
            assert.deepEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, adaptorBounds), point)
        }
        assert.deepEqual(curve, original)
    }
})

test('reusing an adaptor identity after replacing the representation rebuilds every cached span', () => {
    const identity = {}
    for (const fixture of pointFixtures) {
        const curve = structuredClone(fixture.curve)
        for (const { parameter, point } of [...fixture.samples, ...fixture.samples.toReversed()]) {
            assert.deepEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, fixture.adaptorBounds, identity), point)
        }
    }
})

test('first and second curve derivatives retain extended trim sides and independent mutable outputs', () => {
    for (const { curve, adaptorBounds, samples } of derivativeFixtures) {
        const original = structuredClone(curve)
        for (const { parameter, order, derivatives } of samples) {
            const options = { clampParameter: false, adaptorBounds }
            const actual = BsplineCurve.evaluateDerivatives(curve, parameter, order, options)
            assert.deepEqual(actual, derivatives)
            actual.forEach((vector) => vector.fill(999))
            assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, parameter, order, options), derivatives)
        }
        assert.deepEqual(curve, original)
    }
})

const boundaryFixtures = readReferenceSamples('reference-bspline-local-boundary-states.json')

test('reference local endpoints preserve compact-knot priority, tiny spans and exact period normalization with flat-only storage', () => {
    for (const { curve, adaptorBounds, samples } of boundaryFixtures) {
        const flatOnly = { ...curve }
        delete flatOnly.knots
        delete flatOnly.multiplicities
        const original = structuredClone(curve)
        const originalFlat = structuredClone(flatOnly)
        for (const { parameter, point } of samples) {
            assert.deepEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, adaptorBounds), point)
            assert.deepEqual(BsplineCurve.evaluateAdaptorPoint(flatOnly, parameter, adaptorBounds), point)
        }
        assert.deepEqual(curve, original)
        assert.deepEqual(flatOnly, originalFlat)
    }
})

const directFixtures = readReferenceSamples('reference-bspline-direct-periodic-points.json')

test('periodic curve evaluation normalizes direct and cached queries independently', () => {
    for (const { curve, samples } of directFixtures) {
        const original = structuredClone(curve)
        for (const { parameter, point } of samples) {
            const actual = BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
            assert.deepEqual(actual, point)
            actual.fill(999)
            assert.deepEqual(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), point)
        }
        assert.deepEqual(curve, original)
    }
})
