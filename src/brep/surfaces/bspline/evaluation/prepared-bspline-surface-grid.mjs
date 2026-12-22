import { BsplineSurface } from './surface-evaluation.mjs'
import { resolveBsplineSurfaceEvaluationContext } from './surface-evaluation-context.mjs'

/**
 * Evaluates one ordered Cartesian grid of B-spline surface parameters.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} uParameters Ordered U parameters.
 * @param {number[]} vParameters Ordered V parameters.
 * @param {{clampUv?: boolean}} [options] Evaluation options.
 * @returns {number[][]} Flat U-outer/V-inner surface points.
 */
export function evaluatePreparedBsplineSurfaceGridPoints(surface, uParameters, vParameters, options = {}) {
    const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
    const preparedOptions = {
        ...options,
        surfaceContext
    }
    const uStates = uParameters.map((parameter) => BsplineSurface.preparePointAxisState(surface, 'u', parameter, preparedOptions))
    const vStates = vParameters.map((parameter) => BsplineSurface.preparePointAxisState(surface, 'v', parameter, preparedOptions))
    const points = new Array(uStates.length * vStates.length)
    let pointIndex = 0
    for (const uState of uStates) {
        for (const vState of vStates) {
            points[pointIndex] = BsplineSurface.evaluatePointFromPreparedAxes(surface, uState, vState)
            pointIndex += 1
        }
    }
    return points
}
