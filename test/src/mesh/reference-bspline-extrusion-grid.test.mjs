import { BsplineCurveGrid } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
    evaluateBsplineExtrusionAdaptorPoint,
    evaluateBsplineExtrusionAdaptorDerivativeState
} from '../../../src/brep/surfaces/bspline/adaptors/surface-adaptor.mjs'

// Captured by sampling the same points with grid and single-point evaluators in the
// reference kernel. The source inputs are independent synthetic curves.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-bspline-extrusion-grid-states.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('reference extrusion grids retain consecutive span blocks, raw-parameter epsilon and independent results', () => {
    for (const { surface, us, vs, grid } of fixtures) {
        const before = structuredClone({ surface, us, vs })
        const actual = BsplineCurveGrid.evaluateBsplineExtrusionGrid(surface, us, vs)
        assert.deepEqual(actual, grid)
        actual.forEach((row) => row.forEach((point) => point.fill(999)))
        assert.deepEqual(BsplineCurveGrid.evaluateBsplineExtrusionGrid(surface, us, vs), grid)
        assert.deepEqual({ surface, us, vs }, before)
    }
})

test('extrusion points and their first two derivatives retain distinct curve arithmetic and trim sides', () => {
    for (const { surface, evaluations = [] } of fixtures) {
        const before = structuredClone(surface)
        for (const expected of evaluations) {
            const point = evaluateBsplineExtrusionAdaptorPoint(surface, expected.uv)
            assert.deepEqual(point, expected.position)
            point.fill(999)
            assert.deepEqual(evaluateBsplineExtrusionAdaptorPoint(surface, expected.uv), expected.position)
            for (const order of [1, 2]) {
                const actual = evaluateBsplineExtrusionAdaptorDerivativeState(surface, expected.uv, order)
                const prefix = `order${order}`
                assert.deepEqual(actual.point, expected[prefix + 'Point'])
                assert.deepEqual(actual.tangentU, expected[prefix + 'U'])
                assert.deepEqual(actual.tangentV, expected[prefix + 'V'])
                if (order === 2) {
                    assert.deepEqual(actual.secondU, expected.secondU)
                    assert.deepEqual(actual.secondV, expected.secondV)
                    assert.deepEqual(actual.crossDerivative, expected.crossDerivative)
                }
                Object.values(actual).forEach((vector) => vector?.fill(999))
            }
        }
        assert.deepEqual(surface, before)
    }
})
