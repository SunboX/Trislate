/**
 * Retains the stored pcurve evaluator for B-spline edge polygons.
 *
 * Evaluate the pcurve adaptor at the shared
 * polygon parameter. A nearly isoparametric pcurve must keep its own endpoint
 * projections and parameter domain; inferring another line from independently
 * inverted 3D endpoints changes both the classifier range and interior grid.
 * Projection and line fitting representation selection happen before sampling.
 *
 * @param {object} edge Rail edge descriptor.
 * @param {object} curve B-spline curve descriptor.
 * @param {object} surface Hosting surface descriptor.
 * @param {number[]} parameters Retained polygon parameters.
 * @param {{pcurve?: object, evaluateUv?: Function}|null} [evaluation=null] Stored pcurve evaluator.
 * @returns {(((parameter: number) => number[]) & {preservesProjectionResiduals?: boolean})|null} Retained evaluator or null when unavailable.
 */
export function resolveBsplineSurfaceIsoEdgeUvResolver(edge, curve, surface, parameters, evaluation = null) {
    if (surface?.type !== 'bspline_surface' || !evaluation?.pcurve || typeof evaluation.evaluateUv !== 'function') {
        return null
    }
    /**
     * Computes resolver for curve on surface iso projection.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    const resolver = (parameter) => evaluation.evaluateUv(parameter)
    resolver.preservesProjectionResiduals = true
    return resolver
}
