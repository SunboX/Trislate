import { BsplineSurfaceResolution } from './surface-resolution.mjs'
import { SurfaceUvColumns } from '../structured-columns.mjs'
import { BsplineGridFilter } from './analytical-filter.mjs'
import { BsplineRangeScale } from '../refinement/range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { buildBsplineRangeIntervals, shouldSplitBsplineContinuityIntervals } from './range-intervals.mjs'
export { shouldSplitBsplineContinuityIntervals } from './range-intervals.mjs'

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

export { BsplineGridFilter } from './analytical-filter.mjs'
