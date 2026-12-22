import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The reference surface evaluator generated these test positions.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-analytic-projection-states.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('position-only analytic surface queries match the reference positions', () => {
    let cases = 0
    for (const { surface, samples } of fixtures.states) {
        if (!['plane', 'cylinder', 'sphere', 'torus'].includes(surface.type)) continue
        for (const sample of samples) {
            const position = AnalyticGeometry.evaluateSurfacePosition(surface, sample.uv)
            assert.deepStrictEqual(position, sample.d0Point)
            assert.deepStrictEqual(position, AnalyticGeometry.evaluateSurface(surface, sample.uv).position)
            const original = position.slice()
            position.fill(999)
            assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, sample.uv), original)
            cases += 1
        }
    }
    assert.ok(cases > 0)
})

test('position-only evaluation preserves the existing path for conical coordinates', () => {
    for (const { surface, samples } of fixtures.states.filter((entry) => entry.surface.type === 'cone')) {
        for (const sample of samples) {
            assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, sample.uv), AnalyticGeometry.evaluateSurface(surface, sample.uv).position)
        }
    }
})
