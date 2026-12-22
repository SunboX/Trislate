import { linkGeneratedStep, buildSplineNeighbors } from './generated-trim-geometry.mjs'
import { ExtremaFunctionSetRoot } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { captureExtremaSystem } from '../helpers/extrema-system.mjs'

for (const width of [0, 1e-8, 1e-11]) {
    test(`projection onto a collapsed spline end preserves the unconstrained direction at width ${width}`, () => {
        const { linked } = linkGeneratedStep(buildSplineNeighbors().bytes)
        const source = AnalyticGeometry.describeSurface([...linked.entities.values()].find((item) => item.name === 'B_SPLINE_SURFACE_WITH_KNOTS'))
        const surface = {
            ...source,
            controlPoints: source.controlPoints.map((row, i) => row.map((_, j) => [(i - 2) * 5, (i - 2) * (j - 1) * width, 0]))
        }
        const point = [0, 0, 0]
        const evaluate = captureExtremaSystem(surface, point)
        for (const v of [0.31, 0.87]) {
            const seed = [0.99999, v]
            const { jacobian } = evaluate(seed)
            assert.ok(jacobian[0][0] > 99)
            assert.ok(Math.abs(jacobian[1][1]) < 1e-20)
            const root = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot(seed, [[0, 1], [0, 1]], evaluate)
            assert.deepEqual(root, [1, v])
        }
        // Every point at u = 1 is a minimum. Global projection must keep the first one it encounters.
        const first = BsplineSurfaceProjection.projectPointToSurface(surface, point, null, { precision: 1e-5, snapToBounds: false })
        assert.deepEqual(first, [1, 1 / 8800])
    })
}
