import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'

// Basis-curve point of evaluateBsplineExtrusionAdaptorPoint, consumed before it returns.
const basisPoint = [0.5, 0.5, 0.5]

/**
 * Evaluates a B-spline extrusion through its basis curve adaptor.
 * The raw surface and surface grid evaluator use different curve evaluators.
 * @param {object} surface Transferred B-spline extrusion.
 * @param {number[]} uv Surface parameters.
 * @returns {number[]} Independently mutable point.
 */
export function evaluateBsplineExtrusionAdaptorPoint(surface, uv) {
    // The basis point is read immediately, so its cached interior is written into module storage.
    const point = BsplineCurve.writeAdaptorPoint(surface.basisCurve, uv[0], surface.basisCurve.domain, null, basisPoint, 0)
    return [
        point[0] + uv[1] * surface.extrusionVector[0],
        point[1] + uv[1] * surface.extrusionVector[1],
        point[2] + uv[1] * surface.extrusionVector[2]
    ]
}

/**
 * Evaluates the extrusion using first and second derivatives from the basis curve, retaining the
 * adaptor's own natural trim bounds when periodic parameters wrap to endpoints.
 * @param {object} surface Transferred B-spline extrusion.
 * @param {number[]} uv Surface parameters.
 * @param {number} [order=2] Derivative order.
 * @returns {object} Independently mutable point and derivative vectors.
 */
export function evaluateBsplineExtrusionAdaptorDerivativeState(surface, uv, order = 2) {
    const derivatives = BsplineCurve.evaluateDerivatives(surface.basisCurve, uv[0], order, {
        clampParameter: false,
        adaptorBounds: surface.basisCurve.domain
    })
    return {
        point: [
            derivatives[0][0] + uv[1] * surface.extrusionVector[0],
            derivatives[0][1] + uv[1] * surface.extrusionVector[1],
            derivatives[0][2] + uv[1] * surface.extrusionVector[2]
        ],
        tangentU: derivatives[1],
        tangentV: surface.extrusionVector.slice(),
        secondU: derivatives[2],
        secondV: [0, 0, 0],
        crossDerivative: [0, 0, 0]
    }
}
