import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Captured by directly invoking B-spline curve parameter resolution in the compiled
// reference kernel, including the cached reciprocal and smallest normal double fallback.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-bspline-curve-resolution.json', import.meta.url), 'utf8'),
    (key, value) =>
        value === '__positive_infinity__'
            ? Infinity
            : value === '__negative_infinity__'
              ? -Infinity
              : value === '__negative_zero__'
                ? -0
                : value
)

test('reference curve resolution preserves reciprocal rounding, rational and periodic bounds, and constant curves', () => {
    for (const { curve, tolerances, expected } of fixtures) {
        const before = structuredClone(curve)
        assert.deepEqual(
            tolerances.map((tolerance) => BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, tolerance)),
            expected
        )
        assert.deepEqual(curve, before)
    }
})
