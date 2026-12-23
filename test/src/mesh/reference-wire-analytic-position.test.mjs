import { WirePcurveSupport } from '../../../src/mesh/sampler/pcurves/wire-pcurves.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Reference surface positions, including signed zeros.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-analytic-projection-states.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('wire repair evaluates surface positions at the reference parameters', () => {
    let count = 0
    for (const { surface, samples } of fixtures.states) {
        if (!['plane', 'cylinder', 'sphere', 'torus'].includes(surface.type)) continue
        for (const sample of samples) {
            assert.deepStrictEqual(WirePcurveSupport.evaluatePcurvePoint(surface, sample.uv), sample.d0Point)
            count += 1
        }
    }
    assert.ok(count > 0)
})
