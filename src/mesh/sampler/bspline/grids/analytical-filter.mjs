import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineRefinementCandidates } from '../refinement/candidate-collection.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { DEFAULT_ANGULAR_DEFLECTION } from '../../core.mjs'
import { buildBsplineRangeIsoEvaluator } from './range-iso.mjs'

/** Applies range and tessellation filters to B-spline sampling grids. */
export class BsplineGridFilter {
    static #SQUARED_LENGTH_RESOLUTION = 1e-14
    static #MIN_DIRECTION_NORM = 2.2250738585072014e-308

    /**
     * Runs the analytical NURBS parameter filter and records removal-forbidden parameters.
     *
     * The filter has two outputs: parameters that look removable on the current iso line and
     * parameters that a different iso line proves unsafe to remove. The caller subtracts the forbidden
     * sets after both U and V filter passes have had a chance to mutate their parameter sequences.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant while filtering the orthogonal control parameters.
     * @param {number[]} fixedParams Mutable fixed-axis parameter series.
     * @param {number[]} controlParams Mutable control-axis parameter series.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{skipBoundaryFixedParams: boolean, preservePrecision?: boolean}} options Filter options.
     * @returns {{paramsToRemove: Set<string>, fixedParamsForbiddenToRemove: Set<string>, controlParamsForbiddenToRemove: Set<string>}} Filter result.
     * @internal
     */
    static runTrimmedBsplineAnalyticalFilter(surface, fixedAxis, fixedParams, controlParams, settings, options) {
        const workingScale = surface?.type === 'bspline_surface' ? (Number(settings?.lengthUnitScale) || 1) : 1
        const maxDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-6) * workingScale
        const maxDeflectionSquared = maxDeflection * maxDeflection
        const angleInterior = Math.max((Number(settings?.angularDeflection) || DEFAULT_ANGULAR_DEFLECTION) * 2, 1e-6)
        const minSize = Math.max(Number(settings?.minimumCurveLength) * workingScale || maxDeflection * 0.1, 1e-9)
        const minSizeSquared = minSize * minSize
        const paramsToRemove = new Set()
        const fixedParamsForbiddenToRemove = new Set()
        const controlParamsForbiddenToRemove = new Set()
        const startFixedIndex = options?.skipBoundaryFixedParams ? 1 : 0
        const endFixedIndex = options?.skipBoundaryFixedParams ? Math.max(fixedParams.length - 1, 0) : fixedParams.length

        for (let fixedIndex = startFixedIndex; fixedIndex < endFixedIndex; fixedIndex += 1) {
            const fixedParam = fixedParams[fixedIndex]
            const iso = buildBsplineRangeIsoEvaluator(surface, fixedAxis, fixedParam, workingScale)
            /**
             * Evaluates the extracted iso, retaining the existing analytic-surface fallback.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {unknown} Value produced by the current at.
             */
            const sampleAt = (parameter) => iso?.sample(parameter) ?? BsplineGridFilter.#evaluateBsplineIsoSample(surface, fixedAxis, fixedParam, parameter)
            /**
             * Evaluates a midpoint using the independent position cache.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Value.
             */
            const pointAt = (parameter) => iso?.point(parameter) ?? BsplineGridFilter.#evaluateBsplineIsoPoint(surface, fixedAxis, fixedParam, parameter)
            let previousControl = controlParams[0]
            let previousSample = sampleAt(previousControl)
            let controlIndex = 1

            while (controlIndex < controlParams.length) {
                let currentControl = controlParams[controlIndex]
                let currentSample = sampleAt(currentControl)
                const midpointControl = BsplineGridFilter.#quantizeParam((previousControl + currentControl) / 2, options)
                const midpointPosition = pointAt(midpointControl)
                const currentDeflectionSquared = BsplineRefinementCandidates.squareDeflectionOfSegment(midpointPosition, previousSample.position, currentSample.position)
                const currentAngle =
                    BsplineGridFilter.squaredMagnitude(previousSample.tangent) > BsplineGridFilter.#SQUARED_LENGTH_RESOLUTION &&
                    BsplineGridFilter.squaredMagnitude(currentSample.tangent) > BsplineGridFilter.#SQUARED_LENGTH_RESOLUTION
                        ? BsplineGridFilter.#isoTangentAngle(previousSample.tangent, currentSample.tangent)
                        : 0

                if (
                    (currentDeflectionSquared > maxDeflectionSquared || currentAngle > angleInterior) &&
                    currentDeflectionSquared > minSizeSquared
                ) {
                    BsplineGridFilter.#recordAnalyticalFilterDebug(
                        fixedAxis === 0 ? 1 : 0,
                        fixedParam,
                        previousControl,
                        currentControl,
                        0,
                        currentDeflectionSquared,
                        currentAngle,
                        -1,
                        -1,
                        'insert'
                    )
                    const midpointKey = BsplineGridFilter.paramKey(midpointControl, options)
                    if (!controlParams.some((candidate) => BsplineGridFilter.paramKey(candidate, options) === midpointKey)) {
                        controlParams.splice(controlIndex, 0, midpointControl)
                        continue
                    }
                } else if (
                    (currentDeflectionSquared < maxDeflectionSquared || currentAngle < angleInterior) &&
                    controlParams.length > 3 &&
                    controlIndex < controlParams.length - 1
                ) {
                    const nextControl = controlParams[controlIndex + 1]
                    const nextSample = sampleAt(nextControl)
                    const nextMidpointPosition = pointAt(BsplineGridFilter.#quantizeParam((previousControl + nextControl) / 2, options))
                    const nextDeflectionSquared = BsplineRefinementCandidates.squareDeflectionOfSegment(nextMidpointPosition, previousSample.position, nextSample.position)

                    if (nextDeflectionSquared < maxDeflectionSquared) {
                        const nextAngle = BsplineGridFilter.#isoTangentAngle(previousSample.tangent, nextSample.tangent)
                        if (
                            BsplineGridFilter.squaredMagnitude(previousSample.tangent) < BsplineGridFilter.#MIN_DIRECTION_NORM ||
                            BsplineGridFilter.squaredMagnitude(nextSample.tangent) < BsplineGridFilter.#MIN_DIRECTION_NORM ||
                            nextAngle < angleInterior
                        ) {
                            BsplineGridFilter.#recordAnalyticalFilterDebug(
                                fixedAxis === 0 ? 1 : 0,
                                fixedParam,
                                previousControl,
                                currentControl,
                                nextControl,
                                currentDeflectionSquared,
                                currentAngle,
                                nextDeflectionSquared,
                                nextAngle,
                                'remove'
                            )
                            paramsToRemove.add(BsplineGridFilter.paramKey(currentControl, options))
                            currentControl = nextControl
                            currentSample = nextSample
                            controlIndex += 1
                        } else {
                            BsplineGridFilter.#recordAnalyticalFilterDebug(
                                fixedAxis === 0 ? 1 : 0,
                                fixedParam,
                                previousControl,
                                currentControl,
                                nextControl,
                                currentDeflectionSquared,
                                currentAngle,
                                nextDeflectionSquared,
                                nextAngle,
                                'forbid'
                            )
                            fixedParamsForbiddenToRemove.add(BsplineGridFilter.paramKey(fixedParam, options))
                            controlParamsForbiddenToRemove.add(BsplineGridFilter.paramKey(currentControl, options))
                        }
                    } else {
                        BsplineGridFilter.#recordAnalyticalFilterDebug(
                            fixedAxis === 0 ? 1 : 0,
                            fixedParam,
                            previousControl,
                            currentControl,
                            nextControl,
                            currentDeflectionSquared,
                            currentAngle,
                            nextDeflectionSquared,
                            -1,
                            'keep_next_deflection'
                        )
                    }
                } else {
                    BsplineGridFilter.#recordAnalyticalFilterDebug(
                        fixedAxis === 0 ? 1 : 0,
                        fixedParam,
                        previousControl,
                        currentControl,
                        0,
                        currentDeflectionSquared,
                        currentAngle,
                        -1,
                        -1,
                        'keep_current'
                    )
                }

                previousControl = currentControl
                previousSample = currentSample
                controlIndex += 1
            }
        }

        return {
            paramsToRemove,
            fixedParamsForbiddenToRemove,
            controlParamsForbiddenToRemove
        }
    }

    /**
     * Removes all keys from a candidate removal set that appear in any forbidden set.
     *
     * @param {Set<string>} paramsToRemove Candidate removable parameter keys.
     * @param {...Set<string>} forbiddenSets Parameter keys forbidden by one or more analytical filter passes.
     * @returns {Set<string>} Candidate keys minus forbidden keys.
     * @internal
     */
    static subtractParameterKeySets(paramsToRemove, ...forbiddenSets) {
        const filtered = new Set()
        for (const key of paramsToRemove) {
            if (forbiddenSets.some((forbiddenSet) => forbiddenSet?.has(key))) {
                continue
            }

            filtered.add(key)
        }

        return filtered
    }

    /**
     * Removes the parameters flagged by the ordered analytical filter while keeping both endpoints.
     *
     * @param {number[]} controlParams Mutable control-parameter series.
     * @param {Set<string>} paramsToRemove Rounded parameter keys flagged for removal.
     * @param {object} [options={}] Optional overrides for this operation.
     * @returns {number[]} Retained parameter series.
     * @internal
     */
    static filterTrimmedBsplineControlParams(controlParams, paramsToRemove, options = {}) {
        return controlParams.filter(
            (param, index) => index === 0 || index === controlParams.length - 1 || !paramsToRemove.has(BsplineGridFilter.paramKey(param, options))
        )
    }

    /**
     * Evaluates one point on the B-spline iso line used by the ordered analytical filter.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant.
     * @param {number} fixedParam Fixed-axis parameter value.
     * @param {number} controlParam Control-axis parameter value.
     * @returns {number[]} 3D surface position.
     * @private
     */
    static #evaluateBsplineIsoPoint(surface, fixedAxis, fixedParam, controlParam) {
        return AnalyticGeometry.evaluateSurface(surface, fixedAxis === 0 ? [fixedParam, controlParam] : [controlParam, fixedParam]).position
    }

    /**
     * Evaluates one B-spline iso sample for the ordered analytical filter.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant.
     * @param {number} fixedParam Fixed-axis parameter value.
     * @param {number} controlParam Control-axis parameter value.
     * @returns {{position: number[], tangent: number[]}} Surface point and iso tangent.
     * @private
     */
    static #evaluateBsplineIsoSample(surface, fixedAxis, fixedParam, controlParam) {
        return {
            position: BsplineGridFilter.#evaluateBsplineIsoPoint(surface, fixedAxis, fixedParam, controlParam),
            tangent: BsplineGridFilter.#evaluateBsplineIsoTangent(surface, fixedAxis, fixedParam, controlParam)
        }
    }

    /**
     * Quantizes one mutable control parameter for coarse grid keys.
     *
     * @param {number} value Parameter value.
     * @param {object} [options={}] Optional overrides for this operation with `preservePrecision`.
     * @returns {number} Quantized parameter value.
     * @private
     */
    static #quantizeParam(value, options = {}) {
        return options?.preservePrecision === true ? value : Number(value.toFixed(9))
    }

    /**
     * Builds one stable dedupe key for retained B-spline surface parameters.
     *
     * @param {number} value Parameter value.
     * @param {{preservePrecision?: boolean}} [options={}] Parameter-precision options.
     * @returns {string} Stable parameter key.
     * @internal
     */
    static paramKey(value, options = {}) {
        return String(BsplineGridFilter.#quantizeParam(value, options))
    }

    /**
     * Computes one squared vector magnitude.
     *
     * @param {number[]} vector Candidate vector.
     * @returns {number} Squared magnitude.
     * @internal
     */
    static squaredMagnitude(vector) {
        return vector.reduce((sum, value) => sum + value * value, 0)
    }

    /**
     * Records the analytical-filter step when focused range diagnostics are enabled.
     * @param {number} controlAxis Control axis used by the operation.
     * @param {number} fixedParam Fixed param used by the operation.
     * @param {number} previousControl Previous control used by the operation.
     * @param {number} currentControl Current control used by the operation.
     * @param {number} nextControl Next control used by the operation.
     * @param {number} currentSquareDeflection Current square deflection used by the operation.
     * @param {number} currentAngle Current angle used by the operation.
     * @param {number} nextSquareDeflection Next square deflection used by the operation.
     * @param {number} nextAngle Next angle used by the operation.
     * @param {string} outcome Outcome used by the operation.
     * @returns {void}
     */
    static #recordAnalyticalFilterDebug(
        controlAxis,
        fixedParam,
        previousControl,
        currentControl,
        nextControl,
        currentSquareDeflection,
        currentAngle,
        nextSquareDeflection,
        nextAngle,
        outcome
    ) {
        if (typeof process === 'undefined' || !process?.env?.DEBUG_RANGE_FACE_ID || typeof globalThis === 'undefined') {
            return
        }
        if (!Array.isArray(globalThis.__rangeAnalyticalFilterDebug)) {
            globalThis.__rangeAnalyticalFilterDebug = []
        }
        globalThis.__rangeAnalyticalFilterDebug.push({
            controlAxis,
            fixedParam,
            previousControl,
            currentControl,
            nextControl,
            currentSquareDeflection,
            currentAngle,
            nextSquareDeflection,
            nextAngle,
            outcome
        })
    }

    /**
     * Evaluates the raw derivative vector of one B-spline iso curve.
     *
     * The filter checks the length of each constant-U or constant-V tangent
     * before normalizing it so that it can detect zero derivatives.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Axis kept constant.
     * @param {number} fixedParam Fixed-axis parameter value.
     * @param {number} controlParam Varying-axis parameter value.
     * @returns {number[]} Raw iso derivative vector.
     * @private
     */
    static #evaluateBsplineIsoTangent(surface, fixedAxis, fixedParam, controlParam) {
        const uv = fixedAxis === 0 ? [fixedParam, controlParam] : [controlParam, fixedParam]
        if (surface?.type === 'linear_extrusion') {
            return fixedAxis === 0 ? surface.extrusionVector : CurveGeometry.evaluateTangent(surface.basisCurve, controlParam)
        }
        const state = BsplineSurface.evaluateDerivativeState(surface, uv, 1)
        return fixedAxis === 0 ? state.tangentV : state.tangentU
    }

    /**
     * Computes the angle between raw ordered iso derivative vectors.
     *
     * @param {number[]} first First derivative vector.
     * @param {number[]} second Second derivative vector.
     * @returns {number} Enclosed angle in radians.
     * @private
     */
    static #isoTangentAngle(first, second) {
        const firstMagnitude = Math.sqrt(BsplineGridFilter.squaredMagnitude(first))
        const secondMagnitude = Math.sqrt(BsplineGridFilter.squaredMagnitude(second))
        if (firstMagnitude <= 0 || secondMagnitude <= 0) {
            return 0
        }

        const a = first.map((component) => component / firstMagnitude)
        const b = second.map((component) => component / secondMagnitude)
        const cosine = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
        // Use the cross product of the unit vectors and asin for nearly parallel or
        // antiparallel tangents. The dot product can round to ±1 and erase a small residual angle.
        if (cosine > -0.70710678118655 && cosine < 0.70710678118655) {
            return Math.acos(cosine)
        }
        const normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
        const sine = Math.sqrt(BsplineGridFilter.squaredMagnitude(normal))
        return cosine < 0 ? Math.PI - Math.asin(sine) : Math.asin(sine)
    }
}
