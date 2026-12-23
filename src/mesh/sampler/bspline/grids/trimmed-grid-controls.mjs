import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineRefinementCandidates } from '../refinement/candidate-collection.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { DEFAULT_ANGULAR_DEFLECTION } from '../../../settings/length-unit-utils.mjs'
import { evaluateBsplineRegularNormal } from '../../../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { BsplineSurfaceResolution } from './surface-resolution.mjs'
import { SurfaceUvColumns } from '../segment-sampling.mjs'
import { BsplineRangeScale } from '../refinement/range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

const workingSurfaces = new WeakMap()

/**
 * Constructs the 3D curve evaluator used by the NURBS analytical filter.
 *
 * Extract the isoline poles from the transferred surface, then evaluate the
 * resulting curve with its own polynomial cache. Direct surface derivatives
 * round differently, especially when an isoline collapses to a point.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {0|1} fixedAxis Axis held constant.
 * @param {number} fixedParam Fixed iso parameter.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {{sample: (parameter: number) => object, point: (parameter: number) => number[]}|null} Iso evaluator.
 */
function buildBsplineRangeIsoEvaluator(surface, fixedAxis, fixedParam, workingScale = 1) {
    if (surface?.type !== 'bspline_surface') {
        return null
    }
    let cached = workingSurfaces.get(surface)
    if (!cached || cached.scale !== workingScale) {
        cached = {
            scale: workingScale,
            surface: workingScale === 1 ? surface : {
                ...surface,
                controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * workingScale)))
            }
        }
        workingSurfaces.set(surface, cached)
    }
    const iso = BsplineIsoProjection.resolveIsoCurvePoles(cached.surface, fixedAxis, fixedParam)
    if (!iso) {
        return null
    }
    const domain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
    const curve = { type: 'bspline_curve', ...iso, controlPoints: iso.poles, domain }
    const options = { clampParameter: false, adaptorBounds: domain }
    return {
        /**
         * Evaluates the tangent using the full bounds of the isoline.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ position: number[], tangent: number[] }} Value.
         */
        sample(parameter) {
            const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 1, options)
            return { position: derivatives[0], tangent: derivatives[1] }
        },
        /**
         * Evaluates a point using the independent position cache.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        point(parameter) {
            return BsplineCurve.evaluateDerivatives(curve, parameter, 0, options)[0]
        }
    }
}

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

/**
 * Tests whether a B-spline isoline has one continuity interval.
 *
 * Continuity orders above C3 share the CN classification. A nonperiodic
 * curve in this class has a single interval, so the NURBS range splitter
 * subdivides it by pole count even if it has interior knots.
 *
 * @param {number} degree Iso-curve degree.
 * @param {number[]} knotVector Full knot vector including multiplicities.
 * @param {number} first Trimmed first parameter.
 * @param {number} last Trimmed last parameter.
 * @param {boolean} periodic Whether the iso curve is periodic.
 * @returns {boolean} Whether the solver takes the single-interval branch.
 */
export function hasSingleBsplineContinuityInterval(degree, knotVector, first, last, periodic) {
    const multiplicities = new Map()
    for (const knot of knotVector ?? []) {
        // A periodic knot vector includes values outside the basis domain for
        // evaluation. Ignore these neighboring periods when finding continuity
        // breaks in the stored domain.
        if (periodic && (knot < first || knot > last)) {
            continue
        }
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    if (multiplicities.size <= 2) {
        return true
    }
    if (periodic) {
        return false
    }
    // Local continuity advances a trim endpoint lying within parameter tolerance of the next knot,
    // and excludes the knot at the other endpoint before measuring interior multiplicity.
    const parameterResolution = 1e-9
    let maximumMultiplicity = 0
    for (const [knot, multiplicity] of multiplicities) {
        if (knot > first + parameterResolution && knot < last - parameterResolution) {
            maximumMultiplicity = Math.max(maximumMultiplicity, multiplicity)
        }
    }
    return maximumMultiplicity === 0 || degree - maximumMultiplicity > 3
}

/**
 * Constructs the initial parameter intervals before clipping them to the face.
 *
 * A single CN interval uses internal pole-count subdivisions when there are more than two
 * poles. Otherwise the solver uses the continuity intervals of the selected axis,
 * retaining both support endpoints. Clipping and singularity subdivision happen afterward.
 *
 * @param {object} surface B-spline support descriptor.
 * @param {0|1} axis Parameter axis.
 * @param {number[]} range Current adjusted face range.
 * @param {number[]|null} [adaptorDomain=null] Healed rectangular support interval, when present.
 * @returns {number[]} Initial unrestricted interval array.
 */
export function buildBsplineRangeIntervals(surface, axis, range, adaptorDomain = null) {
    const knots = axis === 0 ? surface.uKnotVector : surface.vKnotVector
    const uniqueKnots = collectUniqueSurfaceKnots(knots)
    const domain = (axis === 0 ? surface.uDomain : surface.vDomain) ?? [uniqueKnots[0], uniqueKnots.at(-1)]
    const periodic = axis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
    if (periodic && adaptorDomain) {
        return buildPeriodicAdaptorIntervals(
            uniqueKnots.filter((knot) => knot >= domain[0] && knot <= domain[1]),
            domain,
            adaptorDomain
        )
    }
    if (
        !hasSingleBsplineContinuityInterval(
            axis === 0 ? surface.uDegree : surface.vDegree,
            knots,
            domain[0],
            domain[1],
            axis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
        )
    ) {
        return uniqueKnots
    }

    const poleCount = axis === 0 ? surface.controlPoints.length : (surface.controlPoints[0]?.length ?? 0)
    const intervalCount = poleCount - 1
    if (intervalCount <= 1) {
        return domain.slice()
    }
    // The solver divides once and multiplies the rounded interval length by each integer index.
    const intervalLength = (range[1] - range[0]) / intervalCount
    return Array.from({ length: intervalCount - 1 }, (_, index) => range[0] + (index + 1) * intervalLength)
}

/**
 * Applies B-spline continuity intervals for the trimmed periodic adaptor made by shell assembly.
 * Its knot sequence continues across periods and its first/last entries are the
 * adaptor's exact bounds. The original basis interval alone omits later stations.
 * @param {number[]} knots Distinct knots of the underlying surface.
 * @param {number[]} domain Untrimmed periodic basis domain.
 * @param {number[]} trim New rectangular support's adaptor bounds.
 * @returns {number[]} Ordered CN interval endpoints.
 */
function buildPeriodicAdaptorIntervals(knots, domain, trim) {
    const period = domain[1] - domain[0]
    if (!(period > 0)) {
        return trim.slice()
    }
    const result = [trim[0]]
    const firstPeriod = Math.floor((trim[0] - domain[0]) / period)
    const lastPeriod = Math.floor((trim[1] - domain[0]) / period)
    for (let turn = firstPeriod; turn <= lastPeriod; turn += 1) {
        for (const knot of knots.slice(0, -1)) {
            const value = knot + turn * period
            // Cap the endpoint knot proximity test at the parameter tolerance.
            if (value > trim[0] + 1e-9 && value < trim[1] - 1e-9) {
                result.push(value)
            }
        }
    }
    result.push(trim[1])
    return result
}

/**
 * Tests whether the continuity grid needs further subdivision.
 *
 * Every nonzero surface normal estimation status requests midpoints in both axes. The status-zero
 * branch uses absolute working-unit linear tolerance on first derivative tangents and their cross product, rather
 * than a normal threshold relative to another point on the support.
 *
 * @param {object} surface B-spline support descriptor.
 * @param {number[][]} [intervals] U/V arrays, or support knots for existing callers.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {boolean} Whether the solver inserts every adjacent interval midpoint.
 */
export function shouldSplitBsplineContinuityIntervals(surface, intervals, workingScale = 1) {
    const [uParams, vParams] = intervals ?? [
        collectUniqueSurfaceKnots(surface?.uKnotVector),
        collectUniqueSurfaceKnots(surface?.vKnotVector)
    ]
    for (const uParam of uParams) {
        for (const vParam of vParams) {
            if (
                Number.isFinite(uParam) &&
                Number.isFinite(vParam) &&
                !evaluateBsplineRegularNormal(surface, [uParam, vParam], workingScale)
            ) {
                return true
            }
        }
    }
    return false
}

/**
 * Collects the finite support knot values in ascending parameter order.
 * @param {unknown} knots Knots used by the operation.
 * @returns {unknown} Value produced by the current unique surface knots.
 */
function collectUniqueSurfaceKnots(knots) {
    return [...new Set((knots ?? []).filter(Number.isFinite))].sort((left, right) => left - right)
}

/** Builds and applies control samples in trimmed B-spline grids. */
export class BsplineGridControls {
    /**
     * Collects the ordered retained NURBS surface nodes for one trimmed B-spline face.
     *
     * Start with a sparse grid of U and V parameters from the surface continuity
     * intervals. Apply the analytical filter in each direction and form UV seed
     * nodes from the surviving parameters. A grid based on the sampled boundary
     * can be much denser and place the rows and columns differently on the same
     * trimmed surface.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{uv: number[]}[]} loop Boundary loop in unwrapped UV coordinates.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{preservePrecision?: boolean, rangeBounds?: number[][]}} [options={}] Parameter-precision and face-range options.
     * @returns {number[][]} Ordered retained interior surface-node UVs.
     */
    static collectTrimmedBsplineSurfaceNodeUvs(surface, loop, settings, options = {}) {
        // Every B-spline support uses the same NURBS subdivision rule.
        // The surface continuity intervals determine the initial grid for
        // analytical filtering, independently of how the STEP entity is written.
        return BsplineGridControls.collectComplexTrimmedBsplineSurfaceNodeUvs(surface, loop, settings, options)
    }

    /**
     * Collects retained complex B-spline surface nodes using the NURBS range-splitter sequence.
     *
     * Start with surface continuity intervals inside the face range. Apply the
     * analytical filter to U and then V. Preserve repeated rows in the batch
     * of vertices for Delaunay insertion. Although duplicate points reuse
     * their registered node IDs, repeating an insertion can still change
     * which triangles survive.
     *
     * @param {object} surface Complex B-spline surface descriptor.
     * @param {{uv: number[]}[]} loop Boundary loop in unwrapped UV coordinates.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{preservePrecision?: boolean, rangeBounds?: number[][]}} [options={}] Parameter-precision and face-range options.
     * @returns {number[][]} Ordered surface-node batch, including repeated parameter rows.
     * @internal
     */
    static collectComplexTrimmedBsplineSurfaceNodeUvs(surface, loop, settings, options = {}) {
        const uParams = BsplineGridControls.buildComplexBsplineRangeParams(surface, loop, settings, 0, options)
        const vParams = BsplineGridControls.buildComplexBsplineRangeParams(surface, loop, settings, 1, options)
        if (uParams.length < 1 || vParams.length < 1) {
            return []
        }

        const uFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 1, vParams, uParams, settings, {
            skipBoundaryFixedParams: true,
            preservePrecision: options?.preservePrecision === true
        })
        const vFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 0, uParams, vParams, settings, {
            skipBoundaryFixedParams: false,
            preservePrecision: options?.preservePrecision === true
        })
        const uParamsToRemove = BsplineGridFilter.subtractParameterKeySets(
            uFilter.paramsToRemove,
            uFilter.controlParamsForbiddenToRemove,
            vFilter.fixedParamsForbiddenToRemove
        )
        const vParamsToRemove = BsplineGridFilter.subtractParameterKeySets(
            vFilter.paramsToRemove,
            vFilter.controlParamsForbiddenToRemove,
            uFilter.fixedParamsForbiddenToRemove
        )
        const retainedUParams = BsplineGridFilter.filterTrimmedBsplineControlParams(uParams, uParamsToRemove, options)
        const retainedVParams = BsplineGridFilter.filterTrimmedBsplineControlParams(vParams, vParamsToRemove, options)
        const surfaceNodes = []

        for (const uParam of retainedUParams) {
            for (const vParam of retainedVParams) {
                const uv = [uParam, vParam]
                surfaceNodes.push(uv)
            }
        }

        return surfaceNodes
    }

    /**
     * Builds one ordered initial range-splitter parameter series for a complex B-spline axis.
     *
     * The solver sources parameters from surface continuity intervals, not from sampled trim bounds. When a
     * B-spline has one continuity interval it splits the current face range by pole count; otherwise it
     * keeps the continuity knot values that lie inside the face range. The final filtering step mirrors
     * The candidate-window pass before analytical insertion/removal mutates the sequence.
     *
     * @param {object} surface Complex B-spline surface descriptor.
     * @param {{uv: number[]}[]} loop Boundary loop in unwrapped UV coordinates.
     * @param {{linearDeflection: number}} settings Meshing settings.
     * @param {0|1} axis UV axis index.
     * @param {{preservePrecision?: boolean}} [options={}] Parameter-precision options.
     * @returns {number[]} Filtered ordered initial parameters.
     * @internal
     */
    static buildComplexBsplineRangeParams(surface, loop, settings, axis, options = {}) {
        const otherValues = loop.map((sample) => sample.uv?.[axis === 0 ? 1 : 0]).filter(Number.isFinite)
        const explicitRange = options?.rangeBounds?.[axis]
        // Adjust the parameter range before subdividing it into intervals.
        // Preserve interior trim residuals; only clip an overlapping range outside the support.
        const parameterBounds = BsplineRangeScale.resolveSurfaceRange(surface, loop.map((sample) => sample.uv), axis)
        const rangeMin = Number.isFinite(explicitRange?.[0]) ? explicitRange[0] : parameterBounds[0]
        const rangeMax = Number.isFinite(explicitRange?.[1]) ? explicitRange[1] : parameterBounds[1]
        if (!Number.isFinite(rangeMin) || !Number.isFinite(rangeMax) || rangeMax - rangeMin < 1e-12 || otherValues.length === 0) {
            return []
        }

        const preservePrecision = options?.preservePrecision === true
        const ranges = [0, 1].map((rangeAxis) => options?.rangeBounds?.[rangeAxis] ??
            BsplineRangeScale.resolveSurfaceRange(surface, loop.map((sample) => sample.uv), rangeAxis))
        const intervals = ranges.map((range, rangeAxis) =>
            buildBsplineRangeIntervals(surface, rangeAxis, range, options.adaptorBounds?.[rangeAxis]))
        const splitIntervals = shouldSplitBsplineContinuityIntervals(
            surface,
            intervals,
            Number(settings?.lengthUnitScale) || 1
        )
        let params = []
        // The solver tests both unrestricted interval arrays before clipping. A singular endpoint
        // requests midpoint subdivision in both axes, including single linear intervals.
        for (let index = 0; index < intervals[axis].length; index += 1) {
            params.push(intervals[axis][index])
            if (splitIntervals && index + 1 < intervals[axis].length) {
                params.push((intervals[axis][index] + intervals[axis][index + 1]) / 2)
            }
        }
        // initParamsFromIntervals delegates to addParam with exact adjusted face bounds.
        params = params.filter((value) => value >= rangeMin && value <= rangeMax)

        if (!preservePrecision) {
            params = params.map((value) => Number(PlanarGeometry.roundedCoordinate(value)))
        }

        const sorted = [...new Map(params.map((value) => [BsplineGridFilter.paramKey(value, options), value])).values()].sort((left, right) => left - right)
        if (sorted.length <= 1) {
            return sorted.length === 1 ? [sorted[0], sorted[0]] : sorted
        }

        const rangeDiff = rangeMax - rangeMin
        const surfaceDeflectionResolutions = BsplineSurfaceResolution.resolveSurfaceResolutions(
            surface,
            Math.max(Number(settings?.linearDeflection) || 0, 1e-6)
        )
        const axisResolution = surfaceDeflectionResolutions[axis]
        const minimumDistance = BsplineGridControls.#resolveBsplineMinimumParameterDistance(surface, settings)
        const filterDistance = Math.max(
            minimumDistance,
            Math.min(0.1 * rangeDiff, Math.max(0.005 * rangeDiff, 2 * axisResolution))
        )
        return BsplineGridControls.filterSortedParameters(sorted, minimumDistance, filterDistance)
    }

    /**
     * Filters a sorted parameter series using the NURBS candidate window.
     *
     * @param {number[]} values Sorted unique parameter values.
     * @param {number} minimumDistance Mandatory minimum gap.
     * @param {number} filterDistance Preferred filtering gap.
     * @returns {number[]} Filtered parameter values.
     * @internal
     */
    static filterSortedParameters(values, minimumDistance, filterDistance) {
        if (values.length === 0) {
            return []
        }

        const mandatory = [values[0]]
        for (let index = 1; index < values.length; index += 1) {
            if (values[index] - mandatory[mandatory.length - 1] > minimumDistance) {
                mandatory.push(values[index])
            }
        }

        // NURBS parameter filtering applies the mandatory grain even
        // to two inputs, then appends its last compacted value unconditionally.
        // A single survivor therefore remains twice in the sequence.
        const filtered = [mandatory[0]]
        let lastAdded = mandatory[0]
        let lastCandidate = mandatory[0]
        let hasCandidate = false
        for (let index = 1; index < mandatory.length - 1; index += 1) {
            const value = mandatory[index]
            if (value - lastAdded > filterDistance) {
                if (hasCandidate) {
                    lastAdded = lastCandidate
                    filtered.push(lastAdded)
                    hasCandidate = false
                    index -= 1
                    continue
                }

                lastAdded = value
                filtered.push(lastAdded)
                continue
            }

            lastCandidate = value
            hasCandidate = true
        }

        filtered.push(mandatory[mandatory.length - 1])
        return filtered
    }

    /**
     * Samples one slab-edge column for a trimmed torus patch between the lower and upper interval edges.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{start: {position: number[], uv: number[]}, end: {position: number[], uv: number[]}}} lower Lower boundary edge on the current slab.
     * @param {{start: {position: number[], uv: number[]}, end: {position: number[], uv: number[]}}} upper Upper boundary edge on the current slab.
     * @param {number} uValue Target slab-edge U coordinate.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Adaptive column samples.
     * @internal
     */
    static buildTrimmedSurfaceIntervalColumn(surface, lower, upper, uValue, settings) {
        const lowerSample = PlanarGeometry.interpolateSegmentAtX(lower.start, lower.end, uValue)
        const upperSample = PlanarGeometry.interpolateSegmentAtX(upper.start, upper.end, uValue)
        const samples = [lowerSample]
        SurfaceUvColumns.appendAdaptiveSurfaceColumn(
            surface,
            lowerSample,
            upperSample,
            {
                ...settings,
                linearDeflection: Math.max((Number(settings?.linearDeflection) || 0) * 1.5, 1e-6)
            },
            0,
            samples
        )
        return samples
    }

    /**
     * Applies the minimum-distance grain for an initial B-spline parameter series.
     *
     * Use the larger of the two parameter resolutions at the minimum mesh size
     * to remove nearly coincident parameters. On anisotropic patches this can
     * differ substantially from the resolution of either axis at the full face
     * deflection. That second resolution controls the width of the candidate
     * window for the current axis.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {{linearDeflection?: number, minimumCurveLength?: number}} settings Meshing settings.
     * @returns {number} Ordered mandatory minimum parameter distance.
     * @private
     */
    static #resolveBsplineMinimumParameterDistance(surface, settings) {
        const minimumSize = Math.max(
            Number(settings?.minimumCurveLength) || (Number(settings?.linearDeflection) || 0) * 0.1,
            1e-12
        )
        const [uResolution, vResolution] = BsplineSurfaceResolution.resolveSurfaceResolutions(surface, minimumSize)
        return Math.max(uResolution, vResolution, 1e-9)
    }
}
