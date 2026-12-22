import { BsplineAdaptorBoundary } from '../adaptors/adaptor-boundary-state.mjs'
import { LineRevolutionGeometry } from '../../analytic/adaptors/line-revolution-parameters.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

/** Evaluates parameter grids on curves, swept surfaces, and revolutions. */
export class BsplineCurveGrid {
    /**
     * Groups consecutive curve parameters by the active knot span.
     * Cache the local polynomial once the span has at least two samples.
     * A singleton uses direct evaluation from the expanded knot sequence.
     * Normalize periodic parameters before selecting either path.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knotVector`, `degree`.
     * @param {number[]} parameters Parameters used by the operation.
     * @returns {unknown} Value produced by the current B-spline curve grid points.
     */
    static evaluateBsplineCurveGridPoints(curve, parameters) {
        if (curve?.type !== 'bspline_curve' || !Array.isArray(parameters) || !parameters.length) {
            return []
        }
        const adjusted = parameters.map((parameter) => BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, parameter))
        const spans = adjusted.map((parameter, index) => BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, curve.degree, parameter, parameters[index]))
        if (spans.some((span) => span === null)) {
            return []
        }
        const result = new Array(parameters.length)
        let first = 0
        while (first < parameters.length) {
            let last = first + 1
            while (last < parameters.length && spans[last] === spans[first]) {
                last++
            }
            const useCache = last - first >= 2
            const spanStart = curve.knotVector[spans[first]]
            const spanLength = curve.knotVector[spans[first] + 1] - spanStart
            // Grid span selection retains the original parameter for epsilon. Cache
            // construction independently locates the first adjusted parameter. Keep
            // the cache block and its separately computed local coordinates.
            for (let i = first; i < last; i++) {
                result[i] = useCache
                    ? BsplineCurve.evaluateCachedGridPoint(
                          curve,
                          adjusted[first],
                          spanLength > 0 ? (adjusted[i] - spanStart) / spanLength : 0,
                          adjusted[i]
                      )
                    : BsplineCurve.evaluateParametricPosition(curve, adjusted[i], { clampParameter: false }, spans[i])
            }
            first = last
        }
        return result
    }

    /**
     * Applies extrusion grid evaluator's one curve batch followed by V translations.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`, `extrusionVector`.
     * @param {number[]} uParameters U parameters used by the operation.
     * @param {number[]} vParameters V parameters used by the operation.
     * @returns {unknown} Value produced by the current B-spline extrusion grid.
     */
    static evaluateBsplineExtrusionGrid(surface, uParameters, vParameters) {
        const basis = BsplineCurveGrid.evaluateBsplineCurveGridPoints(surface.basisCurve, uParameters)
        const direction = surface.extrusionVector
        return basis.map((point) =>
            vParameters.map((v) => [point[0] + v * direction[0], point[1] + v * direction[1], point[2] + v * direction[2]])
        )
    }

    /**
     * Applies revolution grid evaluator's one meridian batch followed by rotations.
     * @param {object} surface Revolution with a B-spline meridian.
     * @param {number[]} uParameters Rotation angles.
     * @param {number[]} vParameters Meridian grid parameters.
     * @returns {number[][][]} Independent grid points.
     */
    static evaluateBsplineRevolutionGrid(surface, uParameters, vParameters) {
        const meridian = BsplineCurveGrid.evaluateBsplineCurveGridPoints(surface.basisCurve, vParameters)
        return uParameters.map((u) => LineRevolutionGeometry.rotateRevolutionMeridian(surface, meridian, u))
    }
}
