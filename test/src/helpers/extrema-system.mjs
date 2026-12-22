import { ExtremaFunctionSetRoot } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'

/**
 * Captures the surface orthogonality residual and Jacobian evaluator that a B-spline surface projection passes to its root solver.
 *
 * The projection runs normally; only the solver call is observed, so the returned function is the importer's own
 * evaluator for this surface and point.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} point Fixed 3D point in the surface's working length unit.
 * @returns {function(number[]): {residual: number[], jacobian: number[][], delta: number[]|null}} Evaluator of one UV.
 * Its result is owned by the projection and rewritten by the next call.
 */
export function captureExtremaSystem(surface, point) {
    const solve = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot
    let evaluate = null
    ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot = (seed, bounds, values, options) => {
        evaluate = values
        return solve.call(ExtremaFunctionSetRoot, seed, bounds, values, options)
    }
    try {
        BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point)
    } finally {
        ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot = solve
    }
    if (evaluate === null) {
        throw new Error('The projection found no extrema seed to solve')
    }
    return evaluate
}
