import { InverseTrigonometry } from '../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineProjectionResolution } from '../../../brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { BsplineCurveProjection } from '../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'

/** Provides evaluation, resolution, and degeneration checks for wire pcurves. */
export class WirePcurveSupport {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Converts a source-coordinate tolerance to the stored wire's UV resolution.
     * Surface analysis's cone adaptor retains the unbounded natural V domain;
     * Surface parameter resolution along U consequently uses parameter tolerance conversion.
     * @param {object} surface Source support descriptor.
     * @param {0|1} axis Parameter axis.
     * @param {number} tolerance Source-coordinate three-dimensional tolerance.
     * @param {object} [settings={}] Working-unit context.
     * @returns {number} Pcurve parameter resolution.
     */
    static resolvePcurveResolution(surface, axis, tolerance, settings = {}) {
        if (surface.type === 'bspline_surface') {
            return BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, tolerance)
        }
        const scale = Number(settings.lengthUnitScale) || 1
        if (surface.type === 'cylinder') {
            if (axis === 1) {
                return tolerance * scale
            }
            const radius = surface.radius * scale
            const ratio = radius > 1e-7 ? (tolerance * scale) / (2 * radius) : 0
            return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
        }
        if (surface.type === 'cone') {
            return tolerance * scale * (axis === 0 ? 0.01 : 1)
        }
        if (surface.type === 'torus') {
            const radius = (axis === 0 ? surface.majorRadius + surface.minorRadius : surface.minorRadius) * scale
            const ratio = radius > 1e-7 ? (tolerance * scale) / (2 * radius) : 0
            return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
        }
        if (surface.type === 'surface_of_revolution') {
            if (axis === 0) {
                return tolerance * scale * 0.01
            }
            const curve = surface.basisCurve
            if (curve.type === 'bspline_curve') {
                return BsplineCurveProjection.resolveCurveParameterResolution(curve, tolerance)
            }
            if (curve.type === 'line') {
                return tolerance * scale
            }
            if (curve.type === 'circle') {
                const ratio = tolerance / (2 * curve.radius)
                return ratio <= 1 ? 2 * Math.asin(ratio) : 2 * Math.PI
            }
        }
        return NaN
    }

    /**
     * Evaluates retained pcurve coordinates in source Cartesian units for wire healing.
     * Cone pcurves store working slant V; the public cone descriptor stores axial V.
     * @param {object} surface Source support descriptor.
     * @param {number[]} uv Retained pcurve coordinate.
     * @param {object} [settings={}] Working-unit context.
     * @returns {number[]} Source-coordinate point.
     */
    static evaluatePcurvePoint(surface, uv, settings = {}) {
        if (surface.type === 'surface_of_revolution') {
            const scale = Number(settings.lengthUnitScale) || 1
            const curve = surface.basisCurve
            const workingCurve =
                curve.type === 'bspline_curve'
                    ? { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                    : {
                          ...curve,
                          origin: curve.origin.map((value) => value * scale),
                          ...(curve.type === 'line'
                              ? { direction: resolveTransferredLineDirection(curve, scale) }
                              : { radius: curve.radius * scale })
                      }
            return AnalyticGeometry.evaluateSurface({ ...surface, origin: surface.origin.map((value) => value * scale), basisCurve: workingCurve }, uv, {
                clampUv: false
            }).position.map((value) => value / scale)
        }
        // Surface point evaluation calls surface point evaluation, not the first derivative evaluator.
        if (surface.type === 'bspline_surface') {
            return (
                CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE) ?? AnalyticGeometry.evaluateSurface(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE).position
            )
        }
        if (surface.type !== 'cone') {
            return AnalyticGeometry.evaluateSurfacePosition(surface, uv, WirePcurveSupport.#UNCLAMPED_SURFACE_VALUE)
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const working = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        return ConeRange.evaluatePoint(working, uv).map((value) => value / scale)
    }

    /**
     * Applies degeneracy test's three probes and adaptor-resolution ratio.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} firstUv First UV used by the operation.
     * @param {number[]} lastUv Last UV used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {object} [settings={}] Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {number} [ratio=10] Ratio used by the operation.
     * @returns {boolean} Whether the input meets the wire pcurve segment degenerated condition.
     */
    static isPcurveSegmentDegenerated(surface, firstUv, lastUv, tolerance, settings = {}, ratio = 10) {
        const scale = Number(settings.lengthUnitScale) || 1
        const first = WirePcurveSupport.evaluatePcurvePoint(surface, firstUv, settings)
        const last = WirePcurveSupport.evaluatePcurvePoint(surface, lastUv, settings)
        const middle = WirePcurveSupport.evaluatePcurvePoint(
            surface,
            firstUv.map((value, axis) => 0.5 * (value + lastUv[axis])),
            settings
        )
        const maxDistance = Math.max(WirePcurveSupport.#distance(first, last), WirePcurveSupport.#distance(middle, first), WirePcurveSupport.#distance(middle, last))
        if (maxDistance > tolerance) {
            return false
        }
        const ru = WirePcurveSupport.resolvePcurveResolution(surface, 0, 1 / scale, settings)
        const rv = WirePcurveSupport.resolvePcurveResolution(surface, 1, 1 / scale, settings)
        if (ru < 1e-9 || rv < 1e-9) {
            return false
        }
        const du = Math.abs(firstUv[0] - lastUv[0]) / ru
        const dv = Math.abs(firstUv[1] - lastUv[1]) / rv
        return du * du + dv * dv > (maxDistance * scale * ratio) ** 2
    }

    /**
     * Measures 3D point distance with its squared-sum evaluation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} last Last sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, last) {
        return Math.sqrt(first.reduce((sum, value, axis) => sum + (value - last[axis]) ** 2, 0))
    }
}
