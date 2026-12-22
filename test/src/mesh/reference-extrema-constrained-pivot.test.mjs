import { ExtremaFunctionSetRoot } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

test('constrained extrema retain the reference gradient direction for a singular normal matrix', () => {
    for (const slope of [1e-11, 1e-12]) {
        /** A bounded least-squares problem whose free-axis normal pivot is below 1e-20. */
        const values = ([u, v]) => ({
            residual: [slope * (u - 2), v + 1],
            jacobian: [
                [slope, 0],
                [0, 1]
            ]
        })
        const result = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot([1, 1], [[-10, 10], [0, 10]], values, {
            parameterTolerance: [1e-9, 1e-9],
            value: (uv) => values(uv).residual
        })
        assert.deepEqual(result, [1, 0])
    }
})
