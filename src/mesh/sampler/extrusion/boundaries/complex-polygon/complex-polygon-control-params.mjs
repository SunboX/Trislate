import { ExtrusionRailGeometry } from '../rail-utils.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { vectorAngle } from '../../../bspline/segment-sampling.mjs'
import { DEFAULT_ANGULAR_DEFLECTION } from '../../../core.mjs'
import { evaluateSurfaceIsoTangent } from '../../../bspline/grids/index.mjs'

/** Resolves the control parameters of an extrusion trim polygon. */
export class ExtrusionPolygonControls {
    /**
     * Runs one analytical-filter pass while preserving its cross-axis removal maps.
     *
     * The two filtering passes share two forbidden maps: a failed U-control removal can forbid the fixed V
     * iso from the later V-control pass, and vice versa. Returning both map roles separately lets the
     * caller perform the same subtraction only after both mutable parameter sequences have been tested.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant while the control parameters vary.
     * @param {number[]} fixedParams Fixed-axis parameter values.
     * @param {number[]} controlParams Mutable control-axis parameter values.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {boolean} skipOuterFixedParams Whether to skip the first and last fixed parameters.
     * @returns {{controlParams: number[], paramsToRemove: Set<string>, fixedParamsForbiddenToRemove: Set<string>, controlParamsForbiddenToRemove: Set<string>}} Mutable controls and removal maps.
     * @internal
     */
    static runAnalyticalIsoControlFilter(
        surface,
        fixedAxis,
        fixedParams,
        controlParams,
        settings,
        skipOuterFixedParams
    ) {
        const filtered = controlParams.sort((left, right) => left - right)
        if (fixedParams.length === 0 || filtered.length <= 3) {
            return {
                controlParams: filtered,
                paramsToRemove: new Set(),
                fixedParamsForbiddenToRemove: new Set(),
                controlParamsForbiddenToRemove: new Set()
            }
        }

        const removable = new Set()
        const fixedForbidden = new Set()
        const controlForbidden = new Set()
        const startIndex = skipOuterFixedParams ? 1 : 0
        const endIndex = skipOuterFixedParams ? fixedParams.length - 1 : fixedParams.length
        for (let fixedIndex = startIndex; fixedIndex < endIndex; fixedIndex += 1) {
            const fixedParam = fixedParams[fixedIndex]
            let controlIndex = 1
            while (controlIndex < filtered.length) {
                const startControl = filtered[controlIndex - 1]
                const endControl = filtered[controlIndex]
                const currentMetrics = ExtrusionPolygonControls.#measureLinearExtrusionIsoSegment(surface, fixedAxis, fixedParam, startControl, endControl, settings)
                if (endControl - startControl > 1e-6 && ExtrusionPolygonControls.#isoSegmentNeedsSubdivisionFromMetrics(currentMetrics)) {
                    filtered.splice(controlIndex, 0, (startControl + endControl) / 2)
                    continue
                }

                if (
                    filtered.length > 3 &&
                    controlIndex < filtered.length - 1 &&
                    ExtrusionPolygonControls.#isoSegmentCanEnterRemovalCheck(currentMetrics)
                ) {
                    const nextControl = filtered[controlIndex + 1]
                    const nextMetrics = ExtrusionPolygonControls.#measureLinearExtrusionIsoSegment(surface, fixedAxis, fixedParam, startControl, nextControl, settings)
                    if (ExtrusionPolygonControls.#isoSegmentCanRemoveControl(nextMetrics)) {
                        removable.add(ExtrusionPolygonControls.paramKey(endControl))
                        controlIndex += 2
                        continue
                    }
                    if (ExtrusionPolygonControls.#isoSegmentCanForbidControlRemoval(nextMetrics)) {
                        fixedForbidden.add(ExtrusionPolygonControls.paramKey(fixedParam))
                        controlForbidden.add(ExtrusionPolygonControls.paramKey(endControl))
                        controlIndex += 1
                        continue
                    }
                }

                controlIndex += 1
            }
        }

        return {
            controlParams: filtered,
            paramsToRemove: removable,
            fixedParamsForbiddenToRemove: fixedForbidden,
            controlParamsForbiddenToRemove: controlForbidden
        }
    }

    /**
     * Measures one iso segment using the same values the analytical filter compares.
     *
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant while the control parameters vary.
     * @param {number} fixedParam Fixed-axis parameter value.
     * @param {number} startControl Segment start on the varying axis.
     * @param {number} endControl Segment end on the varying axis.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{deflection: number, angle: number, linearDeflection: number, minimumSize: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} Segment metrics.
     * @private
     */
    static #measureLinearExtrusionIsoSegment(surface, fixedAxis, fixedParam, startControl, endControl, settings) {
        const startUv = fixedAxis === 0 ? [fixedParam, startControl] : [startControl, fixedParam]
        const endUv = fixedAxis === 0 ? [fixedParam, endControl] : [endControl, fixedParam]
        const midpointControl = (startControl + endControl) / 2
        const midpointUv = fixedAxis === 0 ? [fixedParam, midpointControl] : [midpointControl, fixedParam]
        const startPoint = AnalyticGeometry.evaluateSurface(surface, startUv).position
        const endPoint = AnalyticGeometry.evaluateSurface(surface, endUv).position
        const midpoint = AnalyticGeometry.evaluateSurface(surface, midpointUv).position
        const deflection = ExtrusionRailGeometry.pointDistanceToSegment(midpoint, startPoint, endPoint)
        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-6)
        const minimumSize = Math.max(Number(settings?.minimumCurveLength) || linearDeflection * 0.1, 1e-7)
        const startTangent = evaluateSurfaceIsoTangent(surface, fixedAxis, fixedParam, startControl, startControl, endControl)
        const endTangent = evaluateSurfaceIsoTangent(surface, fixedAxis, fixedParam, endControl, startControl, endControl)
        const angleInterior = Math.max((Number(settings?.angularDeflection) || DEFAULT_ANGULAR_DEFLECTION) * 2, 1e-6)

        return {
            deflection,
            angle: vectorAngle(startTangent, endTangent),
            linearDeflection,
            minimumSize,
            angleInterior,
            startTangentLengthSquared: ExtrusionPolygonControls.#squaredVectorLength(startTangent),
            endTangentLengthSquared: ExtrusionPolygonControls.#squaredVectorLength(endTangent)
        }
    }

    /**
     * Reports whether the measured deviations require midpoint insertion.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, minimumSize: number, angleInterior: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the interval should be split.
     * @private
     */
    static #isoSegmentNeedsSubdivisionFromMetrics(metrics) {
        return (
            (metrics.deflection > metrics.linearDeflection || metrics.angle > metrics.angleInterior) && metrics.deflection > metrics.minimumSize
        )
    }

    /**
     * Reports whether the solver would try the next-parameter removal check from this interval.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the current interval is sparse enough to test the following one.
     * @private
     */
    static #isoSegmentCanEnterRemovalCheck(metrics) {
        return metrics.deflection < metrics.linearDeflection || metrics.angle < metrics.angleInterior
    }

    /**
     * Reports whether one control can be marked removable for the current fixed iso.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} metrics Segment metrics.
     * @returns {boolean} `true` when the evaluator marks the intermediate control removable.
     * @private
     */
    static #isoSegmentCanRemoveControl(metrics) {
        return (
            metrics.deflection < metrics.linearDeflection &&
            (metrics.startTangentLengthSquared < 1e-12 || metrics.endTangentLengthSquared < 1e-12 || metrics.angle < metrics.angleInterior)
        )
    }

    /**
     * Reports whether a removal previously accepted on another iso must be forbidden here.
     *
     * @param {{deflection: number, angle: number, linearDeflection: number, angleInterior: number, startTangentLengthSquared: number, endTangentLengthSquared: number}} metrics Segment metrics.
     * @returns {boolean} `true` when angular deflection keeps the control.
     * @private
     */
    static #isoSegmentCanForbidControlRemoval(metrics) {
        return metrics.deflection < metrics.linearDeflection && !ExtrusionPolygonControls.#isoSegmentCanRemoveControl(metrics)
    }

    /**
     * Builds a stable key for analytical-filter parameter maps.
     *
     * @param {number} value Control parameter.
     * @returns {string} Stable parameter key.
     * @internal
     */
    static paramKey(value) {
        return Number(value).toFixed(12)
    }

    /**
     * Computes the squared length of one vector.
     *
     * @param {number[]} vector Input vector.
     * @returns {number} Squared vector length.
     * @private
     */
    static #squaredVectorLength(vector) {
        return vector.reduce((sum, value) => sum + value * value, 0)
    }
}
