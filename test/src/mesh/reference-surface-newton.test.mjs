import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Expected acceptance and UV values come from compiled Newton surface projection,
// using synthetic supports. Direct and derivative-based positions differ at several exact knot boundaries.
const fixtures = JSON.parse(readFileSync(new URL('../helpers/reference-surface-newton-states.json', import.meta.url), 'utf8'), (key, value) =>
    value === '__negative_zero__' ? -0 : value
)

test('Newton surface projection preserves residuals, second derivatives, parameter bounds and singularity guards', () => {
    for (const { surface, samples } of fixtures) {
        const before = structuredClone({ surface, samples })
        for (const sample of samples) {
            const { point, seedUv, precision, expected } = sample
            let actual
            if (surface.type === 'linear_extrusion') {
                actual = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, point, seedUv, { precision })
            } else {
                const domain = surface.basisCurve?.domain
                const resolution = domain ? BsplineSurfaceExtrema.resolveBsplineCurveResolution(surface.basisCurve, precision) : null
                const bounds = sample.bounds ?? [
                    [-precision * 0.01, 2 * Math.PI + precision * 0.01],
                    [domain[0] - resolution, domain[1] + resolution]
                ]
                actual = BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, seedUv, bounds)
            }
            assert.deepEqual(actual, expected, JSON.stringify({ type: surface.type, seedUv, precision }))
            actual?.fill(999)
        }
        assert.deepEqual({ surface, samples }, before)
    }
})
