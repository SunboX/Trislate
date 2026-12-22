import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../transfer/edge-parameter.mjs'
import { reverseBsplineCurve } from './reversed-bspline-curve.mjs'

/**
 * Reverses open B-splines with decreasing vertex parameters. Reflect each parameter
 * about the domain midpoint and reverse the supporting curve so projected 2D curves
 * retain the edge direction. Swapping only the bounds would reverse that direction.
 * @param {object[]} faces Faces whose edge supports and trim intervals are updated in place.
 * @param {object} options Transfer scale and source-coordinate precision.
 * @returns {void}
 */
export function retainOpenBsplineCurveReversals(faces, options) {
    const replacements = new Map()
    const scale = Number(options.lengthUnitScale) || 1
    const precision = Number(options.modelPrecision) || 1e-3 / scale
    const projection = { ...options, stepEdgeParameterCache: new Map() }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (edge.transferredParameterRange || !edge.curve) {
                    continue
                }
                if (!replacements.has(edge.id)) {
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    let replacement = null
                    if (curve?.type === 'bspline_curve' && !curve.periodic && !curve.parameterPeriodic) {
                        const [lower, upper] = curve.domain
                        const working = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                        const endpoints = [lower, upper].map((parameter) => BsplineCurve.evaluateParametricPosition(working, parameter))
                        const delta = endpoints[0].map((value, axis) => value - endpoints[1][axis])
                        const gapSquared = delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
                        // Test squared endpoint separation against machine epsilon in working coordinates,
                        // then compare the linear gap with the model's length tolerance.
                        if (gapSquared > Number.EPSILON && Math.sqrt(gapSquared) > precision * scale) {
                            const vertices = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                            const parameters = vertices.map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, projection))
                            if (parameters.every(Number.isFinite) && parameters[0] > parameters[1]) {
                                const sum = lower + upper
                                replacement = {
                                    curve: reverseBsplineCurve(curve),
                                    range: parameters.map((value) => sum - value)
                                }
                            }
                        }
                    }
                    replacements.set(edge.id, replacement)
                }
                const replacement = replacements.get(edge.id)
                if (!replacement) {
                    continue
                }
                edge.curve = { ...edge.curve, reversedBsplineCurve: replacement.curve }
                edge.transferredParameterRange = replacement.range.slice()
            }
        }
    }
}
