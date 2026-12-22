import { ProjectedCurveFit } from './projection-fit.mjs'
import { ConeEndpointPcurve } from '../cone/generated-endpoint-pcurve.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { CylinderEndpointPcurve } from '../cylinder/generated-endpoint-pcurve.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/** Projects 3D curves directly onto elementary surfaces to build pcurves. */
export class AnalyticCurveProjection {
    /**
     * Projects an unevenly parameterized B-spline using the analytic curve projection fitter.
     *
     * The current implementation handles cone and cylinder curves whose positive-weight control hull lies
     * entirely on one side of the surface's parameter seam. A cone hull must also stay on
     * one side of its apex branch. These invariants make the periodic-bound and
     * endpoint-jump adjustment unnecessary for the whole curve. Other
     * supports and seam-crossing hulls remain on the existing projection path until their
     * periodic bounds can also be replayed.
     * @param {object} curve Transferred 3D B-spline descriptor.
     * @param {object} surface Cone or cylinder descriptor.
     * @param {number[]} domain Increasing edge parameter range.
     * @param {object} [options={}] Working units and optional diagnostic observer.
     * @returns {object|null} Stored source-unit pcurve, or null when this path is unsupported or not selected by the solver.
     */
    static build(curve, surface, domain, options = {}) {
        if (curve?.type !== 'bspline_curve' || !['cone', 'cylinder'].includes(surface?.type) || !(domain?.[1] > domain?.[0])) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve = { ...ConeEndpointPcurve.scaleConeSourceCurve(curve, scale), domain: domain.slice() }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        if (!AnalyticCurveProjection.#hasSeamFreeControlHull(workingCurve, workingSurface)) {
            return null
        }
        const uneven = PcurveCache.resolveUnevenParameterization(curve, domain, scale, () =>
            AnalyticCurveProjection.hasUnevenParameterization(workingCurve, domain)
        )
        if (!uneven) {
            return null
        }
        return PcurveCache.resolvePcurve(
            curve,
            surface,
            options,
            () => AnalyticCurveProjection.#fitAnalyticProjection(workingCurve, workingSurface, domain, scale, options),
            ['analytic-projection', domain],
            { lengthUnitScale: scale }
        )
    }

    /**
     * Checks the pcurve construction per-knot-span speed ratio in working units.
     * @param {object} curve Transferred B-spline descriptor.
     * @param {number[]} domain Increasing trimmed range.
     * @returns {boolean} Whether the solver selects direct curve projection.
     */
    static hasUnevenParameterization(curve, domain) {
        const knots = [...new Set(curve?.knotVector ?? [])]
        if (knots.length < 2 || !(domain?.[1] > domain?.[0])) {
            return false
        }
        let first = domain[0]
        let minimumSpeed = Infinity
        let minimumMean = Infinity
        let maximumMean = 0
        for (let index = 1; index < knots.length && first < domain[1]; index += 1) {
            if (!(knots[index] > first)) {
                continue
            }
            const last = Math.min(domain[1], knots[index])
            let count = 23
            const ratio = (last - first) / (knots[index] - knots[index - 1])
            if (ratio < 0.01) {
                count = Math.max(2, Math.trunc((ratio / 0.01) * count))
            }
            const step = (last - first) / (count - 1)
            let point = BsplineCurve.evaluateAdaptorPoint(curve, first)
            let length = 0
            for (let sample = 1; sample < count; sample += 1) {
                const next = BsplineCurve.evaluateAdaptorPoint(curve, first + step * sample)
                const dx = next[0] - point[0]
                const dy = next[1] - point[1]
                const dz = next[2] - point[2]
                const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
                length += distance
                minimumSpeed = Math.min(minimumSpeed, distance / step)
                point = next
            }
            const mean = length / (last - first)
            if (Math.abs(mean) > 2.2250738585072014e-308) {
                minimumMean = Math.min(minimumMean, mean)
                maximumMean = Math.max(maximumMean, mean)
            }
            first = last
        }
        return maximumMean / minimumMean > 1500 && minimumSpeed > 1e-7
    }

    /**
     * Constructs the curve projection result after the support and speed checks.
     * @param {unknown} workingCurve Working curve used by the operation.
     * @param {object} workingSurface Input working surface supplying `radius`, `xAxis`, `yAxis`.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {object} options Optional overrides for this operation with `onProjectionFitDecision`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #fitAnalyticProjection(workingCurve, workingSurface, domain, scale, options) {
        const surface = workingSurface
        const cosine = surface.type === 'cone' ? Trigonometry.cos(surface.semiAngle) : 1
        const project = surface.type === 'cone' ? ConeEndpointPcurve.projectConeParameters : CylinderEndpointPcurve.projectCylinderParameters
        /**
         * Evaluates the value at the requested parameter.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const value = (parameter) => project(workingSurface, BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter))
        /**
         * Computes derivative for the analytic pcurve.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]|null} Value, or null when unavailable.
         */
        const derivative = (parameter) => {
            const uv = value(parameter)
            const curveDerivative = BsplineCurve.evaluateDerivatives(workingCurve, parameter, 1)?.[1]
            if (!curveDerivative) {
                return null
            }
            const uCosine = Trigonometry.cos(uv[0])
            const uSine = Trigonometry.sin(uv[0])
            const angleSine = surface.type === 'cone' ? Trigonometry.sin(surface.semiAngle) : 0
            const radius = workingSurface.radius + uv[1] * angleSine
            const a1 = radius * uCosine
            const a2 = radius * uSine
            const r1 = angleSine * uCosine
            const r2 = angleSine * uSine
            // First-order cone evaluation scales each coefficient before combining frame
            // components. Reassociating through the axial JS parameter changes first derivative.
            const u = workingSurface.xAxis.map((component, axis) => -a2 * component + a1 * workingSurface.yAxis[axis])
            const v = workingSurface.xAxis.map(
                (component, axis) => r1 * component + r2 * workingSurface.yAxis[axis] + cosine * workingSurface.zAxis[axis]
            )
            const uNorm = AnalyticCurveProjection.#dot(u, u)
            const vNorm = AnalyticCurveProjection.#dot(v, v)
            if (uNorm < Number.EPSILON || vNorm < Number.EPSILON) {
                return null
            }
            return [AnalyticCurveProjection.#dot(curveDerivative, u) / uNorm, AnalyticCurveProjection.#dot(curveDerivative, v) / vNorm]
        }
        // An unbounded cone's U resolution(linear tolerance) is
        // Parameter tolerance conversion(linear tolerance); V resolution is linear tolerance.
        const uTolerance =
            surface.type === 'cone'
                ? 1e-9
                : Math.min(workingSurface.radius > 1e-7 ? 2 * Math.asin(1e-7 / (2 * workingSurface.radius)) : 0, 0.02 * Math.PI)
        const vTolerance = 1e-7
        const tolerance = Math.max(Math.sqrt(uTolerance * uTolerance + vTolerance * vTolerance), 1e-9)
        const workingPcurve = ProjectedCurveFit.fit(domain, value, derivative, tolerance, {
            periods: [2 * Math.PI, 0],
            onDecision: options.onProjectionFitDecision
        })
        if (!workingPcurve) {
            return null
        }
        const uvScale = scale / cosine
        return {
            ...workingPcurve,
            controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / uvScale, 0]),
            workingUnitPcurve: workingPcurve,
            parameterScaleFactor: [1, uvScale],
            usesAnalyticProjection: true
        }
    }

    /**
     * Checks that a positive-weight B-spline hull cannot intersect the periodic surface seam.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `weights`.
     * @param {object} surface Support surface descriptor for this operation with `yAxis`, `origin`, `zAxis`.
     * @returns {boolean} Whether the input meets the seam free control hull condition.
     */
    static #hasSeamFreeControlHull(curve, surface) {
        if (!curve.controlPoints?.length || curve.weights?.some((weight) => !(weight > 0))) {
            return false
        }
        const origin = AnalyticCurveProjection.#dot(surface.yAxis, surface.origin)
        const axialOrigin = surface.type === 'cone' ? AnalyticCurveProjection.#dot(surface.zAxis, surface.origin) : 0
        const slope = surface.type === 'cone' ? Trigonometry.tan(surface.semiAngle) : 0
        let positive = true
        let negative = true
        let beyondApex = null
        for (const point of curve.controlPoints) {
            const ordinate = AnalyticCurveProjection.#dot(surface.yAxis, point) - origin
            positive &&= ordinate > 0
            negative &&= ordinate < 0
            if (surface.type === 'cone') {
                // Cone parameter recovery switches U by pi on the other side of
                // this axial plane. A positive-weight control hull on both sides
                // cannot use the seam-free periodic treatment above.
                const isBeyondApex = -surface.radius > (AnalyticCurveProjection.#dot(surface.zAxis, point) - axialOrigin) * slope
                if (beyondApex !== null && beyondApex !== isBeyondApex) {
                    return false
                }
                beyondApex = isBeyondApex
            }
        }
        return positive || negative
    }

    /**
     * Computes 3D vector's ordered three-component scalar product.
     * @param {number[]} left Left sequence in the calculation.
     * @param {unknown[]} right Right sequence in the calculation.
     * @returns {number} Value.
     */
    static #dot(left, right) {
        return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
    }
}
