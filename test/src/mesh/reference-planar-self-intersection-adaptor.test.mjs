import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { findPlanarSelfIntersectionParameters } from '../../../src/brep/planar/healing/wire-intersection-cuts.mjs'
const oracle = JSON.parse(readFileSync(new URL('../fixtures/reference-planar-self-intersections.json', import.meta.url), 'utf8'))
for (const { curve, range, expected } of oracle.cases) {
    test(`single-curve intersection retains reference position and tangent adaptor history for degree ${curve.degree}`, () => {
        assert.deepStrictEqual(findPlanarSelfIntersectionParameters(curve, range), expected)
    })
}
