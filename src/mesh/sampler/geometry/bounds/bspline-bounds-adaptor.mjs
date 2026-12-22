import { BsplineAdaptorBoundary } from '../../../../brep/surfaces/bspline/adaptors/adaptor-boundary-state.mjs'
import { BsplineSurfacePolynomial } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { resolveAdaptorCacheSpan } from '../../../../brep/surfaces/bspline/adaptors/adaptor-cache.mjs'

/**
 * Evaluates a trimmed spline without reducing its degree.
 * When loading local control points, the pole cursor wraps at the
 * array end for both periodic and nonperiodic inputs. A nearly coincident trim
 * can retain fewer poles than degree+1; its local evaluation still uses the
 * original degree and that same cursor rule. These are local evaluator poles,
 * never extra serialized mesh vertices or changes to the stored curve poles.
 * @param {{ type: string, degree: unknown, domain: unknown[], knotVector: unknown, controlPoints: unknown, weights: unknown }} curve Curve descriptor with the parameterization used by this operation.
 * @param {object} bounds Bounds used by the operation.
 * @returns {{ value(parameter: unknown): unknown[] }} B-spline bounds adaptor.
 */
export function createBsplineBoundsAdaptor(curve, bounds) {
    const degree = curve.degree
    const state = { span: null }
    const entries = new Map()
    return {
        /**
         * Evaluates the point using the current span history.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        value(parameter) {
            const boundary = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds)
            const span = boundary?.span ?? resolveAdaptorCacheSpan(curve, parameter, state, degree)
            const first = span - degree
            const count = curve.controlPoints.length
            /**
             * Returns the cursor's pole index in the stored array.
             * @param {number} offset Offset used by the operation.
             * @returns {number} Value.
             */
            const poleIndex = (offset) => (first + offset) % count
            let dimension = 3
            if (curve.weights) {
                for (let offset = 1; offset <= degree; offset += 1) {
                    if (curve.weights[poleIndex(offset)] !== curve.weights[poleIndex(offset - 1)]) {
                        dimension = 4
                        break
                    }
                }
            }
            /**
             * Builds local control point loading's degree+1 local homogeneous or Cartesian poles.
             * @returns {unknown} Value produced by the current operation.
             */
            function localPoles() {
                const values = []
                for (let offset = 0; offset <= degree; offset += 1) {
                    const index = poleIndex(offset)
                    const point = curve.controlPoints[index]
                    const weight = dimension === 4 ? curve.weights[index] : 1
                    values.push(point[0] * weight, point[1] * weight, point[2] * weight)
                    if (dimension === 4) {
                        values.push(weight)
                    }
                }
                return values
            }
            if (boundary) {
                const values = localPoles()
                BsplineSurfacePolynomial.applyEvaluationAtOffset(
                    boundary.parameter, degree, BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree), dimension, values, 0
                )
                return dimension === 4 ? values.slice(0, 3).map((value) => value / values[3]) : values.slice(0, 3)
            }
            let entry = entries.get(span)
            if (!entry) {
                const spanStart = curve.knotVector[span]
                const spanLength = curve.knotVector[span + 1] - spanStart
                const values = localPoles()
                const knots = BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree)
                BsplineSurfacePolynomial.convertOwnedSpan(spanStart, degree, knots, dimension, values)
                const coefficients = []
                let coefficient = 1
                for (let order = 0; order <= degree; order += 1) {
                    for (let axis = 0; axis < dimension; axis += 1) {
                        coefficients.push(values[order * dimension + axis] * coefficient)
                    }
                    coefficient *= spanLength / (order + 1)
                }
                entry = { spanStart, spanLength, coefficients }
                entries.set(span, entry)
            }
            const values = BsplineSurfacePolynomial.evaluateCachePolynomial(
                (parameter - entry.spanStart) / entry.spanLength, degree, dimension, entry.coefficients
            )
            return dimension === 4 ? values.slice(0, 3).map((value) => value / values[3]) : values
        }
    }
}
