import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'
import { BsplineCurve } from './curve-and-descriptors.mjs'
import { BsplineCurveSpanEntries } from './curve-span-entries.mjs'
import { resolveAdaptorCacheSpan } from '../adaptors/adaptor-cache.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'

/**
 * Prepares first- and second-order evaluators for an independently extracted 3D isocurve.
 * Geometric analysis shares the current span with its segment search. The global root samples
 * locate each span independently. Neither search shares its mutable adaptor with another solve.
 * @param {object} curve Private nonperiodic B-spline in working coordinates.
 * @param {number[]|null} bounds Exact 3D curve evaluator trim, including any geometric analysis extension.
 * @param {{span:number|null}|null} history geometric analysis' point evaluation span, or null for independent extrema lookups.
 * @param {object|null} input Producing serial import lifetime, or null for foreign geometry.
 * @returns {import('./types.mjs').ProjectionDerivativeAdaptor|null} Operation-local evaluator, or null for ordinary or observed geometry.
 */
export function createPrivateProjectionDerivatives(curve, bounds, history, input) {
    if (!StepMeshingScope.isPrivateStepGeometryInputActive(input, true) || !Array.isArray(bounds) || bounds.length !== 2) {
        return null
    }
    const [first, last] = bounds
    if (!Number.isFinite(first) || !Number.isFinite(last) || !(first < last)) {
        return null
    }
    const interior = BsplineCurve.createInteriorDerivativeAdaptor(curve, bounds, history)
    if (!interior) {
        return null
    }
    const options = { clampParameter: false, adaptorBounds: bounds, adaptorCache: history }
    const firstDerivatives = []
    const lastDerivatives = []
    // The packed reader below repeats the interior adaptor's span selection and coefficient lookup;
    // createInteriorDerivativeAdaptor accepted the same nonperiodic basis and inactive trace flags.
    const controlPointCount = curve.controlPoints.length
    const degree = Math.min(curve.degree, controlPointCount - 1)
    let previousSpan = null
    let spanEntry = null
    return {
        /**
         * Reuse the polynomial only where both derivative orders take the cached path.
         * Homogeneous rational conversion and the one-sided local curve derivatives endpoints stay separate.
         * @param {number} parameter Curve parameter.
         * @returns {boolean} Whether the independent first derivative state is already present in second derivative.
         */
        sharesPolynomialDerivatives(parameter) {
            return StepMeshingScope.isPrivateStepGeometryInputActive(input, true) && !curve.weights && parameter > first && parameter < last
        },
        /**
         * Writes the interior polynomial or rational first derivative or second derivative that {@link read} would return into packed storage.
         * The span is selected from the same history, so a read and a write at one parameter advance
         * it identically. Trim limits, a missing span polynomial and inactive private input are left to
         * {@link read}, which repeats the idempotent span selection before its ordinary dispatch.
         * @param {number} parameter Curve parameter, before normalization.
         * @param {number} order Highest requested derivative, one or two.
         * @param {Float64Array} out Destination: position at 0..2, tangent at 3..5 and second derivative at 6..8.
         * @returns {boolean} Whether `out` holds the derivatives; false means the caller must use {@link read}.
         */
        readInto(parameter, order, out) {
            if (!StepMeshingScope.isPrivateStepGeometryInputActive(input, true) || !(parameter > first && parameter < last)) {
                return false
            }
            const span = history
                ? resolveAdaptorCacheSpan(curve, parameter, history, degree)
                : BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, parameter)
            if (span === null) {
                return false
            }
            if (previousSpan !== span || !spanEntry) {
                spanEntry = BsplineCurveSpanEntries.resolve(curve, span, degree, controlPointCount)
                previousSpan = span
            }
            return spanEntry !== null && BsplineCurveSpanEntries.writePreparedDerivatives(spanEntry, parameter, order, out)
        },
        /**
         * Evaluates derivatives in traversal order with one-sided evaluation at exact trim limits.
         * @param {number} parameter Curve parameter, before normalization.
         * @param {number} order Highest requested derivative, one or two.
         * @returns {number[][]} Independently owned position, tangent and any requested second derivative.
         */
        read(parameter, order) {
            if (StepMeshingScope.isPrivateStepGeometryInputActive(input, true)) {
                if (parameter > first && parameter < last) {
                    const result = interior(parameter, order)
                    if (result) {
                        return result
                    }
                } else {
                    const endpoint = Object.is(parameter, first) ? firstDerivatives : Object.is(parameter, last) ? lastDerivatives : null
                    if (endpoint) {
                        // Evaluate a trim endpoint locally without updating the span cache.
                        // If a malformed trim cannot supply that interval, use the complete ordinary dispatch below.
                        const result = endpoint[order] ?? BsplineCurve.evaluateLocalDerivatives(curve, parameter, order, options)
                        if (result) {
                            endpoint[order] = result
                            return result.map((row) => row.slice())
                        }
                    }
                }
            }
            return BsplineCurve.evaluateDerivatives(curve, parameter, order, options)
        }
    }
}
