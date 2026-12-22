import { CircularArcApproximation } from '../../../torus/trimmed-faces/circular-curve-on-surface-approximation.mjs'
import { TangentialDeflection } from '../../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../../../sampling/edge-settings.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../../sampling/edge-endpoint-deflection.mjs'
import { approximateSphericalMeridianCurve } from './meridian-curve.mjs'

export { approximateSphericalMeridianCurve }

/**
 * Tessellates the artificial meridian from a periodic pcurve seam to a sphere pole.
 *
 * @param {object} surface Spherical surface descriptor.
 * @param {number} seamV Pcurve endpoint V coordinate.
 * @param {number} poleV Selected pole coordinate.
 * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
 * @param {number} [meridianU=0] Stored meridian's constant U coefficient.
 * @param {number[]} [ownerUs=[meridianU, meridianU+2*pi]] Retained pcurve branches of the physical seam.
 * @param {number[][]|null} [endpointVertices=null] Independent seam and pole vertices before curve approximation.
 * @returns {number[]} Retained meridian parameters including both endpoints.
 */
export function resolveSphericalMeridianParameters(
    surface,
    seamV,
    poleV,
    settings,
    meridianU = 0,
    ownerUs = [meridianU, meridianU + 2 * Math.PI],
    endpointVertices = null
) {
    const radius = Math.max(Number(surface?.radius) || 0, 0)
    if (surface?.type !== 'sphere' || radius <= 0 || !Number.isFinite(seamV) || !Number.isFinite(poleV)) {
        return []
    }
    if (Math.abs(seamV - poleV) <= 1e-12) {
        return []
    }

    if (Array.isArray(surface.origin)) {
        const curve = approximateSphericalMeridianCurve(surface, seamV, poleV, settings, meridianU)
        const gateSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const edgeSettings = endpointVertices
            ? resolveEdgeEndpointDeflectionSettings(
                  { start: endpointVertices[0], end: endpointVertices[1] }, curve, gateSettings, [seamV, poleV]
              )
            : gateSettings
        // Curve tessellation takes the owning free shape's edge budget. A face's
        // separately recomputed support box can differ after source-unit conversion;
        // retain the authoritative transferred deflection and minimum segment length.
        const parameters = TangentialDeflection.resolveBsplineParameters(curve, seamV, poleV, edgeSettings)
        return refineSphericalMeridianPcurves(parameters, curve, surface, edgeSettings, ownerUs)
    }

    // Boundary construction builds the C1 approximation after STEP transfer to millimetres. The
    // returned poles remain on the unit circle; only its absolute tolerance uses this scale.
    const approximation = CircularArcApproximation.approximateCircularArcAsC1Bezier(seamV, poleV, radius * (settings?.lengthUnitScale || 1))
    const circularEvaluation = CircularArcApproximation.createApproximationEvaluation(approximation, seamV, poleV)

    /**
     * Evaluates one point on the healed three-dimensional meridian.
     *
     * @param {number} parameter Source angular parameter.
     * @returns {number[]} Local three-dimensional curve point.
     */
    const evaluatePoint = (parameter) => {
        const point = circularEvaluation.evaluatePoint(parameter)
        return [radius * point[0], 0, radius * point[1]]
    }
    const evaluation = {
        evaluatePoint,
        /**
         * Evaluates derivative state.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
         */
        evaluateDerivativeState(parameter) {
            const state = circularEvaluation.evaluateDerivativeState(parameter)
            return {
                point: [radius * state.point[0], 0, radius * state.point[1]],
                tangent: [radius * state.tangent[0], 0, radius * state.tangent[1]],
                secondDerivative: [radius * state.secondDerivative[0], 0, radius * state.secondDerivative[1]]
            }
        },
        /**
         * Resolves continuity intervals.
         * @param {unknown} firstParameter First parameter used by the operation.
         * @param {unknown} lastParameter Last parameter used by the operation.
         * @returns {unknown} Value produced by the current continuity intervals.
         */
        resolveContinuityIntervals(firstParameter, lastParameter) {
            return [firstParameter, lastParameter]
        }
    }

    // Shape healing adds a great-circle edge at the periodic cut. The mesher sends that analytic
    // meridian through the ordinary curve sampling tangential-deflection walker, including its final
    // penultimate-node midpoint adjustment, so reuse the shared replay rather than spacing it evenly.
    const curve = { type: 'sphere_meridian', degree: 2, domain: [Math.min(seamV, poleV), Math.max(seamV, poleV)] }
    const parameters = TangentialDeflection.resolveBsplineParameters(curve, seamV, poleV, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), {
        evaluation
    })
    return refineSphericalMeridianPcurves(parameters, curve, surface, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), ownerUs)
}

/**
 * Applies pcurve deflection refinement for each retained meridian pcurve.
 * The mesher receives the transferred local sphere and snapshots the original node
 * count before visiting the two UV branches of the physical seam.
 * @param {number[]} parameters Initial three-dimensional curve discretization.
 * @param {object} curve Artificial meridian curve.
 * @param {object} surface Source spherical support.
 * @param {object} settings Edge deflection and working-unit transfer settings.
 * @param {number[]} ownerUs Retained constant-U pcurve coefficients.
 * @returns {number[]} Parameters after all owner pcurves have refined the polygon.
 */
function refineSphericalMeridianPcurves(parameters, curve, surface, settings, ownerUs) {
    const scale = Number(settings.lengthUnitScale) || 1
    const edgeSettings = settings
    const workingDeflection =
        Number.isFinite(edgeSettings.workingLinearDeflection) &&
        edgeSettings.workingDeflectionSource === edgeSettings.linearDeflection
            ? edgeSettings.workingLinearDeflection
            : edgeSettings.linearDeflection * scale
    const workingSurface = {
        ...surface,
        origin: (surface.origin ?? [0, 0, 0]).map((value) => value * scale),
        radius: surface.radius * scale,
        xAxis: surface.xAxis ?? [1, 0, 0],
        yAxis: surface.yAxis ?? [0, 1, 0],
        zAxis: surface.zAxis ?? [0, 0, 1]
    }
    const workingSettings = TangentialDeflection.workingSplitSettings(edgeSettings, scale, workingDeflection)
    const initialNodeCount = parameters.length
    for (const u of ownerUs) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, workingSurface, workingSettings, {
            initialNodeCount,
            evaluation: {
                /**
                 * Evaluates 2D line's retained constant-U meridian.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    return [u, parameter]
                }
            }
        })
    }
    return parameters
}

/**
 * Evaluates one artificial classifier-boundary UV on the sphere.
 *
 * @param {object} surface Spherical surface descriptor.
 * @param {number[]} uv Surface coordinates.
 * @param {{controlPoints: number[][]}} approximation Curve-on-surface approximation.
 * @param {number} firstParameter Approximation-domain start parameter.
 * @param {number} lastParameter Approximation-domain end parameter.
 * @param {number} meridianU Fixed meridian U used by both healed seam edges.
 * @returns {{position: number[], uv: number[]}} Boundary sample.
 * @private
 */
export function evaluateSphericalMeridianSample(surface, uv, approximation, firstParameter, lastParameter, meridianU) {
    if (approximation?.type === 'bspline_curve') {
        const position = BsplineCurve.evaluateParametricPosition(approximation, uv[1], { clampParameter: false })
        if (approximation.workingUnitCurve && Number.isFinite(approximation.workingCurveScale)) {
            const domain = [Math.min(firstParameter, lastParameter), Math.max(firstParameter, lastParameter)]
            WorkingPoint.retain(
                position,
                BsplineCurve.evaluateAdaptorPoint(approximation.workingUnitCurve, uv[1], domain),
                approximation.workingCurveScale
            )
        }
        return { position, uv }
    }
    const circularPoint = CircularArcApproximation.evaluateApproximationPoint(approximation, uv[1], firstParameter, lastParameter)
    const radialAxis = Vector3.add(Vector3.scale(surface.xAxis, Math.cos(meridianU)), Vector3.scale(surface.yAxis, Math.sin(meridianU)))
    const position = Vector3.add(
        surface.origin,
        Vector3.add(
            Vector3.scale(radialAxis, surface.radius * circularPoint[0]),
            Vector3.scale(surface.zAxis, surface.radius * circularPoint[1])
        )
    )
    return {
        position,
        uv
    }
}
