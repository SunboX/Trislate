import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'

/**
 * Applies wire splitting's endpoint reuse before allocating a cut vertex.
 * The surface point, original 3D curve point, short surface arc and UV displacement
 * must all fit the existing vertex's tolerance. A near parameter alone does
 * not justify suppressing a physical replacement.
 * @param {object} chain Original physical B-spline interval.
 * @param {object} intersection Cutting-line parameter pair.
 * @param {object} surface Periodic analytic support in source units.
 * @param {object} settings Working scale.
 * @returns {number|null} Reused endpoint index, or null for a genuine interior cut.
 */
export function resolvePeriodicCutEndpoint(chain, intersection, surface, settings) {
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
    const pcurve = chain.samples[0].pcurve
    const parameter = intersection.parameter
    const uv = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    const point = AnalyticGeometry.evaluateSurface(surface, uv).position
    const curvePoint = BsplineCurve.evaluateParametricPosition(chain.curve, parameter)
    // For an unbounded cone, one working unit corresponds to 0.01 radians of U resolution.
    const uResolution = surface.type === 'cone' ? 0.01 : 2 * Math.asin(Math.min(1, 1 / (2 * surface.radius * scale)))
    const vScale = surface.type === 'cone' ? scale / Trigonometry.cos(surface.semiAngle) : scale
    for (const endpoint of [1, 0]) {
        const index = chain.edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
        const vertex = index === 0 ? chain.edge.start : chain.edge.end
        const tolerance = Math.max(chain.edge.vertexTolerances?.[index] ?? 0, 1e-7 / scale)
        const endParameter = chain.domain[endpoint]
        const endUv = ProjectedPcurveEvaluation.evaluateUv(pcurve, endParameter)
        const middleUv = ProjectedPcurveEvaluation.evaluateUv(pcurve, 0.5 * (parameter + endParameter))
        const endPoint = AnalyticGeometry.evaluateSurface(surface, endUv).position
        const middlePoint = AnalyticGeometry.evaluateSurface(surface, middleUv).position
        if (
            distance(point, vertex) > tolerance ||
            distance(curvePoint, vertex) > tolerance + 2e-7 / scale ||
            distance(endPoint, middlePoint) > tolerance
        ) {
            continue
        }
        const uTolerance = Math.max(1e-10, Math.min(uResolution * tolerance * scale, (Math.PI * 2) / 3))
        const vTolerance = Math.max(1e-10, tolerance * scale)
        if (
            [uv, middleUv].every(
                (value) => Math.abs(value[0] - endUv[0]) <= uTolerance && Math.abs(value[1] - endUv[1]) * vScale <= vTolerance
            )
        ) {
            return endpoint
        }
    }
    return null
}

/**
 * Computes 3D point's component-ordered distance.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} last Last sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
