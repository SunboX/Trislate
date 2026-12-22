import { C1CurveApproximation } from '../../../pcurves/c1-curve-approximation.mjs'
import { TorusIsoCircle } from './iso-circle.mjs'
import { CircularArcApproximation } from '../circular-curve-on-surface-approximation.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

/** Builds and approximates toroidal seam curves and isocurves. */
export class TorusSeamCurve {
    /**
     * Approximates the placed curve-on-surface created by shell assembly at a torus seam.
     * A parameter line at constant U traces a circle in the placed torus frame.
     * Sample that circle directly in working coordinates. Placing the poles of a unit
     * circle after fitting changes rounding at the seam and can change edge subdivision.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {number} seamU Retained seam pcurve U coefficient.
     * @param {number} firstParameter First parameter of the 3D seam curve.
     * @param {number} lastParameter Last parameter of the 3D seam curve.
     * @param {object} settings Transfer units and meshing settings.
     * @param {number} [originV=0] Retained original-support pcurve V coefficient.
     * @returns {object} C1 B-spline descriptor in document coordinates.
     */
    static approximateSeamCurve(surface, seamU, firstParameter, lastParameter, settings, originV = 0) {
        return TorusSeamCurve.approximateIsoCurve(surface, [seamU, originV], 1, firstParameter, lastParameter, settings)
    }

    /**
     * Rebuilds an arbitrary translated torus isoline through boundary construction's C1 approximation.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {number[]} origin Stored line-pcurve origin.
     * @param {number} varyingAxis Zero for a latitude, one for a meridian.
     * @param {number} firstParameter First retained edge parameter.
     * @param {number} lastParameter Last retained edge parameter.
     * @param {object} settings Working length units.
     * @returns {object} Placed B-spline curve descriptor.
     */
    static approximateIsoCurve(surface, origin, varyingAxis, firstParameter, lastParameter, settings) {
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const circle = (varyingAxis === 1 ? TorusIsoCircle.buildUIsoCircle : TorusIsoCircle.buildVIsoCircle)(workingSurface, origin)
        /**
         * Evaluates the circle recognized by curve-on-surface evaluator, in analytic curve evaluation arithmetic order.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        const evaluate = (parameter, derivative) => {
            const cosine = circle.radius * Trigonometry.cos(parameter)
            const sine = circle.radius * Trigonometry.sin(parameter)
            return circle.origin.map((value, axis) =>
                derivative === 1
                    ? -sine * circle.xAxis[axis] + cosine * circle.yAxis[axis]
                    : cosine * circle.xAxis[axis] + sine * circle.yAxis[axis] + value
            )
        }
        const approximation = C1CurveApproximation.approximateC1Curve(firstParameter, lastParameter, evaluate, 1e-5)
        const workingCurve = {
            type: 'bspline_curve',
            degree: approximation.degree,
            domain: [firstParameter, lastParameter],
            knotVector: approximation.knots.flatMap((knot, index) => Array(approximation.multiplicities[index]).fill(knot)),
            controlPoints: approximation.controlPoints
        }
        return {
            ...workingCurve,
            maximumApproximationError: approximation.maximumError,
            workingUnitCurve: workingCurve,
            workingCurveScale: scale,
            controlPoints: approximation.controlPoints.map((point) => point.map((value) => value / scale))
        }
    }

    /**
     * Builds the 3D B-spline curve for a repaired torus seam.
     *
     * missing seam repair inserts the missing surface-isoline edge. 3D curve reconstruction
     * converts recognized linear isolines through curve to B-spline conversion with the exact
     * rational quasi-angular parameterization representation. The candidate must preserve the pcurve parameterization within the 1e-5
     * working-unit tolerance; otherwise piecewise polynomial approximation supplies the C1 fallback.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], majorRadius: number, minorRadius: number}} surface Toroidal surface descriptor.
     * @param {number} seamU Constant U parameter of the inserted seam.
     * @param {number} lowerV Lower V parameter.
     * @param {number} upperV Upper V parameter.
     * @param {boolean} [useGeneralApproximation=false] Whether the healed edge uses the general curve-on-surface approximation path.
     * @param {object} [settings={}] Meshing settings including source-to-length scale.
     * @param {number} [originV=0] Retained original-support pcurve V coefficient.
     * @returns {object|null} B-spline descriptor for the seam curve.
     * @internal
     */
    static buildMissingSeamCurve(
        surface,
        seamU,
        lowerV,
        upperV,
        useGeneralApproximation = false,
        settings = {},
        originV = 0
    ) {
        const sweep = upperV - lowerV
        if (surface?.type !== 'torus' || !Number.isFinite(lowerV) || !Number.isFinite(upperV) || sweep <= 1e-12 || sweep > Math.PI * 2 + 1e-9) {
            return null
        }

        if (useGeneralApproximation) {
            return TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const circle = TorusIsoCircle.buildUIsoCircle(workingSurface, [seamU, 0])
        // The untrimmed torus exposes [0, 2*pi] in V while shell assembly builds the
        // new edge. The mesher clips the converted isoline to these surface bounds;
        // reparameterizing that clipped arc can then fail the correspondence check.
        const firstAngle = Math.max(lowerV + originV, 0)
        const lastAngle = Math.min(upperV + originV, Math.PI * 2)
        if (lastAngle - firstAngle < 1e-9) {
            return TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
        }
        const conversion = CircularArcApproximation.buildQuasiAngularCircularArcBspline(firstAngle, lastAngle)
        const controlPoints = conversion.controlPoints.map(([x, y]) =>
            circle.origin.map((value, axis) => circle.radius * x * circle.xAxis[axis] + circle.radius * y * circle.yAxis[axis] + value)
        )
        const candidate = {
            type: 'bspline_curve',
            degree: conversion.degree,
            domain: [lowerV, upperV],
            knotVector: Array(conversion.degree + 1)
                .fill(lowerV)
                .concat(Array(conversion.degree + 1).fill(upperV)),
            controlPoints,
            weights: conversion.weights
        }
        // Isoparametric 3D curve reconstruction accepts the converted isoline only after checking
        // all 24 parameter-corresponding samples in working units over 23 equal intervals.
        let maximumSquaredDeviation = 0
        for (let index = 0; index <= 23; index += 1) {
            const parameter = lowerV + ((upperV - lowerV) * index) / 23
            const point = BsplineCurve.evaluatePoint(candidate, parameter)
            const expected = AnalyticGeometry.evaluateSurface(workingSurface, [seamU, originV + parameter]).position
            const difference = point.map((value, axis) => value - expected[axis])
            maximumSquaredDeviation = Math.max(
                maximumSquaredDeviation,
                difference[0] * difference[0] + difference[1] * difference[1] + difference[2] * difference[2]
            )
        }
        return Math.sqrt(maximumSquaredDeviation) > 1e-5
            ? TorusSeamCurve.approximateSeamCurve(surface, seamU, lowerV, upperV, settings, originV)
            : {
                  ...candidate,
                  workingUnitCurve: candidate,
                  workingCurveScale: scale,
                  controlPoints: candidate.controlPoints.map((point) => point.map((value) => value / scale))
              }
    }
}
