import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { TorusMeridianPcurveContext } from '../../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { TorusIsoCircle } from '../../torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { TorusFacePcurveContext } from '../../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { CylinderSupportBounds, CurveBounds, BoundsMath } from './curve-geometry-bounds.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveSpindlePeriodicDomain } from '../../../../brep/topology/spindle-periodic-domain.mjs'
import { resolveToroidalNaturalBoundary } from '../../torus/trimmed-faces/natural-boundary.mjs'
import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { DenseExtrusionStrips } from '../../extrusion/dense-strips.mjs'
import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { resolveFaceRepairSettings } from '../../wires/shape-tolerances.mjs'
import { resolvePlanarBsplineBounds } from '../../../../brep/planar/geometry/bspline-bounds.mjs'
import { PeriodicExtrusionBands } from '../../extrusion/boundaries/periodic-analytic-bands.mjs'
import { WorkingUv } from '../working-point.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { buildOwnerAnalyticPcurve } from '../../pcurves/analytic-pcurves.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Internal constants and shared object caches for the specialized bounding modules. */
export const DEFAULT_BOUNDING_BOX_GAP = 1e-7
export const GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO = 0.001
const FULL_TURN = Math.PI * 2
const TORUS_BND_COS_PI_OVER_8 = Math.cos(Math.PI / 8)
// Keep this cosine as a literal because evaluating cos(π/4) rounds one ULP higher.
const TORUS_BND_COS_PI_OVER_4 = 0.70710678118654746
const TORUS_BND_RADIUS_MULTIPLIERS = [
    1,
    TORUS_BND_COS_PI_OVER_4,
    0,
    -TORUS_BND_COS_PI_OVER_4,
    -1,
    -TORUS_BND_COS_PI_OVER_4,
    0,
    TORUS_BND_COS_PI_OVER_4
]
const TORUS_BND_Z_MULTIPLIERS = [
    0,
    TORUS_BND_COS_PI_OVER_4,
    1,
    TORUS_BND_COS_PI_OVER_4,
    0,
    -TORUS_BND_COS_PI_OVER_4,
    -1,
    -TORUS_BND_COS_PI_OVER_4
]
export const faceBoundingBoxCache = new WeakMap()
export const bsplineSurfaceBoundingBoxCache = new WeakMap()
/**
 * Measured box gaps by physical edge occurrence: a chain of records, one per owner surface and budget.
 * Edges normally have a single record, so a lookup compares five fields instead of building a key string.
 * @type {WeakMap<object, {surfaceEntity: object, deflection: number|null, precision: number|null, workingScale: number|null,
 * ownerId: unknown, gap: number, next: object|undefined}>}
 */
export const planarBoundaryEdgeToleranceGapCache = new WeakMap()

/** Computes bounds for torus faces in their trimmed UV charts. */
export class TorusFaceBounds {
    /**
     * Resolves the ordered support-curve box for a trimmed analytic torus face.
     *
     * Shape bounding box calculation bounds the torus adaptor over its retained pcurve UV interval.
     * Geometric bounds contributes its angular support polygon over that finite surface range.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface Torus surface descriptor.
     * @returns {{min: number[], max: number[]}|null} Ordered torus support box.
     * @internal
     */
    static resolveTrimmedBoundingBox(face, surface) {
        const range = TorusFaceBounds.resolveTrimmedUvRange(face, surface)
        return range ? TorusFaceBounds.resolveRangeBoundingBox(surface, range.uMin, range.uMax, range.vMin, range.vMax) : null
    }

    /**
     * Resolves the finite UV range that `analytic bounding box expansion(torus,...)` receives for a trimmed face.
     *
     * The importer bounds torus faces from the finite adaptor parameter range, not from a full support circle around
     * each trim. Supported linear pcurves retain their repaired coefficient bounds; unsupported
     * projections use the existing geometric range fallback.
     *
     * @param {object} face Topology face descriptor.
     * @param {object} surface Toroidal surface descriptor.
     * @param {{workingLengthScale?: number}} [options={}] Transfer units used to construct stored pcurves.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}|null} Unwrapped finite torus range.
     * @internal
     */
    static resolveTrimmedUvRange(face, surface, options = {}) {
        const spindle = surface?.type === 'torus' ? resolveSpindlePeriodicDomain(face, surface) : null
        if (spindle) {
            return spindle
        }
        if (surface?.type === 'torus' && BoundsMath.isVertexLoopOnlyFace(face)) {
            return {
                uMin: 0,
                uMax: FULL_TURN,
                vMin: 0,
                vMax: FULL_TURN
            }
        }

        // UV bounding box expansion bounds the stored pcurves after topology repair period placement.
        // A walk through independently projected 3D trim samples can acquire extra turns
        // when an edge's curve parameter runs opposite to its topological occurrence.
        const hasProjectablePcurves =
            face?.bounds?.length &&
            face.bounds.every(
                (bound) =>
                    bound.edges?.length && bound.edges.every((edge) => ['LINE', 'CIRCLE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
            )
        const context = hasProjectablePcurves
            ? TorusFacePcurveContext.buildFacePcurveContext(face, surface, { ...options, workingUnitScale: options.workingLengthScale ?? 1 })
            : null
        const natural = context && resolveToroidalNaturalBoundary(face, context)
        if (natural) {
            const [[uMin, uMax], [vMin, vMax]] = natural.bounds
            return { uMin, uMax, vMin, vMax }
        }
        const meridians =
            context &&
            TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, { ...options, workingUnitScale: options.workingLengthScale ?? 1 })
        if (meridians) {
            const uvs = meridians.context.entries.flatMap((entry) => entry.domain.map((parameter) => entry.evaluateUv(parameter)))
            return {
                uMin: LongLists.minimum(uvs.map((uv) => uv[0])),
                uMax: LongLists.maximum(uvs.map((uv) => uv[0])),
                vMin: LongLists.minimum(uvs.map((uv) => uv[1])),
                vMax: LongLists.maximum(uvs.map((uv) => uv[1]))
            }
        }
        if (context?.entries.length) {
            // UV bounding box expansion delegates B-splines to planar B-spline bounds calculation,
            // which bounds the retained poles rather than independently projected 3D samples.
            const uvs = context.entries.flatMap(
                (entry) => entry.pcurve.controlPoints ?? entry.domain.map((parameter) => entry.evaluateUv(parameter))
            )
            return {
                uMin: LongLists.minimum(uvs.map((uv) => uv[0])),
                uMax: LongLists.maximum(uvs.map((uv) => uv[0])),
                vMin: LongLists.minimum(uvs.map((uv) => uv[1])),
                vMax: LongLists.maximum(uvs.map((uv) => uv[1]))
            }
        }

        const ranges = []
        for (const bound of face?.bounds ?? []) {
            const rawUvs = []
            for (const edge of bound?.edges ?? []) {
                rawUvs.push(...TorusFaceBounds.#collectToroidalEdgeBoundaryUvs(edge, surface))
            }
            const uvs = TorusFaceBounds.#unwrapToroidalBoundaryUvs(rawUvs)
            if (uvs.length === 0) {
                continue
            }

            const uValues = uvs.map((uv) => uv[0])
            const vValues = uvs.map((uv) => uv[1])
            ranges.push({
                uMin: LongLists.minimum(uValues),
                uMax: LongLists.maximum(uValues),
                vMin: LongLists.minimum(vValues),
                vMax: LongLists.maximum(vValues)
            })
        }

        if (ranges.length === 0) {
            return null
        }

        const alignedRanges = TorusFaceBounds.#alignToroidalBoundaryRanges(ranges)
        return {
            uMin: LongLists.minimum(alignedRanges.map((range) => range.uMin)),
            uMax: LongLists.maximum(alignedRanges.map((range) => range.uMax)),
            vMin: LongLists.minimum(alignedRanges.map((range) => range.vMin)),
            vMax: LongLists.maximum(alignedRanges.map((range) => range.vMax))
        }
    }

    /**
     * Applies `analytic bounding box expansion(torus, lower U bound, upper U bound, lower V bound, upper V bound)` for torus ranges.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number} uMin Lower U parameter.
     * @param {number} uMax Upper U parameter.
     * @param {number} vMin Lower V parameter.
     * @param {number} vMax Upper V parameter.
     * @returns {{min: number[], max: number[]}|null} Ordered finite range box.
     * @internal
     */
    static resolveRangeBoundingBox(surface, uMin, uMax, vMin, vMax) {
        if (surface.majorRadius < surface.minorRadius) {
            return TorusFaceBounds.#resolveDegenerateTorusBounds(surface, uMin, uMax, vMin, vMax)
        }
        const min = [Infinity, Infinity, Infinity]
        const max = [-Infinity, -Infinity, -Infinity]
        const firstVIndex = Math.trunc(Math.min(vMin, vMax) / (Math.PI / 4))
        const lastVIndex = Math.trunc(Math.max(vMin, vMax) / (Math.PI / 4)) + 1

        for (let index = firstVIndex; index <= lastVIndex; index += 1) {
            const wrappedIndex = ((index % 8) + 8) % 8
            const radius = surface.majorRadius + surface.minorRadius * TORUS_BND_RADIUS_MULTIPLIERS[wrappedIndex]
            const center = surface.origin.map(
                (value, axis) => value + surface.minorRadius * TORUS_BND_Z_MULTIPLIERS[wrappedIndex] * surface.zAxis[axis]
            )
            TorusFaceBounds.#accumulateAngularRangeBoundingBox(uMin, uMax, radius, surface.xAxis, surface.yAxis, center, min, max)
        }

        return Number.isFinite(min[0]) ? { min, max } : null
    }

    /**
     * Collects projected torus UV samples from one retained trim curve.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Toroidal surface descriptor.
     * @returns {number[][]} Raw periodic UV samples.
     * @private
     */
    static #collectToroidalEdgeBoundaryUvs(edge, surface) {
        const points = []
        /**
         * Appends the point.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {void}
         */
        const appendPoint = (point) => {
            if (Array.isArray(point) && point.length >= 3) {
                points.push(point)
            }
        }

        appendPoint(edge?.start)
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve) {
            for (const parameter of CurveBounds.resolveCurveBoundingSampleParameters(edge, curve)) {
                appendPoint(CurveGeometry.evaluatePoint(curve, parameter))
            }
        }
        appendPoint(edge?.end)

        return points.map((point) => AnalyticGeometry.projectToSurface(surface, point)).filter((uv) => Number.isFinite(uv?.[0]) && Number.isFinite(uv?.[1]))
    }

    /**
     * Unwraps one toroidal boundary walk so nearby samples stay in the same periodic interval.
     *
     * @param {number[][]} uvs Raw periodic UV samples.
     * @returns {number[][]} Unwrapped UV samples.
     * @private
     */
    static #unwrapToroidalBoundaryUvs(uvs) {
        const unwrapped = []
        for (const uv of uvs ?? []) {
            if (unwrapped.length === 0) {
                unwrapped.push(uv.slice())
                continue
            }

            const previous = unwrapped[unwrapped.length - 1]
            unwrapped.push([TorusFaceBounds.#closestPeriodicRepresentative(uv[0], previous[0]), TorusFaceBounds.#closestPeriodicRepresentative(uv[1], previous[1])])
        }

        return unwrapped
    }

    /**
     * Aligns separate torus boundary ranges to the same periodic neighborhood before unioning them.
     *
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number}[]} ranges Unwrapped per-bound ranges.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number}[]} Periodically aligned ranges.
     * @private
     */
    static #alignToroidalBoundaryRanges(ranges) {
        const reference = ranges[0]
        const referenceU = (reference.uMin + reference.uMax) * 0.5
        const referenceV = (reference.vMin + reference.vMax) * 0.5
        return ranges.map((range) => {
            const uShift = TorusFaceBounds.#closestPeriodicRepresentative((range.uMin + range.uMax) * 0.5, referenceU) - (range.uMin + range.uMax) * 0.5
            const vShift = TorusFaceBounds.#closestPeriodicRepresentative((range.vMin + range.vMax) * 0.5, referenceV) - (range.vMin + range.vMax) * 0.5
            return {
                uMin: range.uMin + uShift,
                uMax: range.uMax + uShift,
                vMin: range.vMin + vShift,
                vMax: range.vMax + vShift
            }
        })
    }

    /**
     * Finds the periodic representative nearest to a reference value.
     *
     * @param {number} value Periodic parameter.
     * @param {number} reference Reference parameter.
     * @returns {number} Shifted representative nearest to `reference`.
     * @private
     */
    static #closestPeriodicRepresentative(value, reference) {
        return value + Math.round((reference - value) / FULL_TURN) * FULL_TURN
    }

    /**
     * Applies degenerate torus bounds calculation, including its whole-spindle fast path.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number} uMin U min used by the operation.
     * @param {number} uMax U max used by the operation.
     * @param {number} vMin V min used by the operation.
     * @param {number} vMax V max used by the operation.
     * @returns {{ min: unknown, max: unknown }|null} Degenerate torus bounds, or null when unavailable.
     */
    static #resolveDegenerateTorusBounds(surface, uMin, uMax, vMin, vMax) {
        const { origin, majorRadius, minorRadius, xAxis, yAxis, zAxis } = surface
        const phi = InverseTrigonometry.acos(-majorRadius / minorRadius)
        // Degenerate torus bounds calculation adds each radius separately. Reassociating
        // (origin +/- major) +/- minor changes the bounds by one ulp.
        const minimum = origin.map((value, axis) => axis < 2 ? value - majorRadius - minorRadius : value - minorRadius)
        const maximum = origin.map((value, axis) => axis < 2 ? value + majorRadius + minorRadius : value + minorRadius)
        if (uMax - uMin >= 2 * Math.PI - 1e-9 && vMax - vMin >= 2 * phi - 1e-9) {
            return { min: minimum, max: maximum }
        }
        const min = [Infinity, Infinity, Infinity],
            max = [-Infinity, -Infinity, -Infinity]
        for (let axis = 0; axis < 3; axis += 1) {
            for (const sign of [-1, 1]) {
                const point = origin.slice()
                point[axis] = sign < 0 ? minimum[axis] : maximum[axis]
                const uv = AnalyticGeometry.projectToSurface(surface, point)
                uv[0] += 2 * Math.PI * Math.ceil((uMin - uv[0]) / (2 * Math.PI))
                if (uv[0] >= uMin && uv[0] <= uMax && uv[1] >= vMin && uv[1] <= vMax) {
                    point.forEach((value, index) => {
                        min[index] = Math.min(min[index], value)
                        max[index] = Math.max(max[index], value)
                    })
                }
            }
        }
        const box = { min, max }
        for (const u of [uMin, uMax]) {
            CylinderSupportBounds.accumulateCircleBounds(TorusIsoCircle.buildUIsoCircle(surface, [u, 0]), vMin, vMax, box)
        }
        for (const v of [vMin, vMax]) {
            CylinderSupportBounds.accumulateCircleBounds(TorusIsoCircle.buildVIsoCircle(surface, [0, v]), uMin, uMax, box)
        }
        return Number.isFinite(min[0]) ? { min, max } : null
    }

    /**
     * Applies the angular curve box over one finite parameter range.
     *
     * @param {number} start Start angle.
     * @param {number} end End angle.
     * @param {number} radius Circle radius.
     * @param {number[]} xAxis Circle X direction.
     * @param {number[]} yAxis Circle Y direction.
     * @param {number[]} center Circle center.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateAngularRangeBoundingBox(start, end, radius, xAxis, yAxis, center, min, max) {
        let first = Math.min(start, end)
        let second = Math.max(start, end)
        const delta = Math.abs(second - first)
        if (delta > FULL_TURN) {
            first = 0
            second = FULL_TURN
        } else {
            first = CurveBounds.normalizePositiveAngle(first)
            second = first + delta
        }

        const startCos = Math.cos(first)
        const startSin = Math.sin(first)
        const endCos = Math.cos(second)
        const endSin = Math.sin(second)
        TorusFaceBounds.#accumulateRangePoint(center, radius, radius, startCos, startSin, xAxis, yAxis, min, max)
        TorusFaceBounds.#accumulateRangePoint(center, radius, radius, endCos, endSin, xAxis, yAxis, min, max)

        const scaledRadius = delta > Math.PI / 8 ? radius / TORUS_BND_COS_PI_OVER_8 : radius / Math.cos(delta / 2)
        TorusFaceBounds.#accumulateRangePoint(center, scaledRadius, scaledRadius, startCos, startSin, xAxis, yAxis, min, max)
        TorusFaceBounds.#accumulateRangePoint(center, scaledRadius, scaledRadius, endCos, endSin, xAxis, yAxis, min, max)

        const firstOctant = Math.trunc(first / (Math.PI / 4)) + 1
        const lastOctant = Math.trunc(second / (Math.PI / 4))
        for (let index = firstOctant; index <= lastOctant; index += 1) {
            // Analytic bounds calculation uses its fixed octant multipliers, including exact zeros,
            // instead of evaluating sine and cosine again at these support stations.
            const octant = ((index % 8) + 8) % 8
            TorusFaceBounds.#accumulateRangePoint(
                center,
                scaledRadius,
                scaledRadius,
                TORUS_BND_RADIUS_MULTIPLIERS[octant],
                TORUS_BND_Z_MULTIPLIERS[octant],
                xAxis,
                yAxis,
                min,
                max
            )
        }
    }

    /**
     * Adds one ordered angular support point to a bounding box.
     *
     * @param {number[]} center Circle center.
     * @param {number} radiusX X radius.
     * @param {number} radiusY Y radius.
     * @param {number} cosValue Cosine multiplier.
     * @param {number} sinValue Sine multiplier.
     * @param {number[]} xAxis Circle X direction.
     * @param {number[]} yAxis Circle Y direction.
     * @param {number[]} min Bounding-box minimum updated in place.
     * @param {number[]} max Bounding-box maximum updated in place.
     * @returns {void}
     * @private
     */
    static #accumulateRangePoint(center, radiusX, radiusY, cosValue, sinValue, xAxis, yAxis, min, max) {
        for (let axis = 0; axis < 3; axis += 1) {
            const value = center[axis] + radiusX * cosValue * xAxis[axis] + radiusY * sinValue * yAxis[axis]
            min[axis] = Math.min(min[axis], value)
            max[axis] = Math.max(max[axis], value)
        }
    }
}

/**
 * Bounds retained pcurves and clips each nonperiodic edge box like UV bounding box expansion.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`.
 * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
 * @param {object} [options={}] Optional overrides for this operation with `workingLengthScale`, `lengthUnitScale`, `workingUvOutput`.
 * @returns {{ uMin: number, uMax: number, vMin: number, vMax: number }|null} Nonperiodic extrusion pcurve bounds, or null when unavailable.
 */
export function resolveNonperiodicExtrusionPcurveBounds(face, surface, options = {}) {
    const basis = surface?.basisCurve
    if (surface?.type !== 'linear_extrusion' || basis?.type !== 'bspline_curve' || basis.periodic === true) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs([face])
    })
    const minimum = [Infinity, Infinity],
        maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds ?? []) {
        for (const edge of bound.edges ?? []) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const endpointProjectionSeeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
            const reverseProjectionWalk = BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
            let pcurve
            if (curve?.type === 'line') {
                const samples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, [edge.start, edge.end], {
                    reverseProjectionWalk,
                    endpointProjectionSeeds:
                        edge.curveMatchesEdgeOrientation === false ? endpointProjectionSeeds.slice().reverse() : endpointProjectionSeeds
                })
                pcurve = samples[0]?.pcurve
            } else if (curve?.type === 'bspline_curve') {
                pcurve = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, {
                    ...settings,
                    endpointProjectionSeeds,
                    reverseProjectionWalk
                })?.pcurve
            }
            if (!pcurve) {
                return null
            }
            const working = pcurve.workingUnitPcurve ?? pcurve
            const domain = pcurve.domain ?? curve.domain
            let box
            // UV bounding box expansion dispatches on the stored 2D geometry. A 3D
            // connector line can project to a cubic with an interior U or V extremum.
            if (working.type === 'bspline_curve') {
                box = resolvePlanarBsplineBounds(working, domain[0], domain[1], 0)
            } else if (working.type === 'line') {
                const points = domain.map((parameter) => StraightPcurve.evaluateSurfaceCurve(working, parameter))
                box = {
                    min: [0, 1].map((axis) => Math.min(points[0][axis], points[1][axis])),
                    max: [0, 1].map((axis) => Math.max(points[0][axis], points[1][axis]))
                }
            }
            if (box && !pcurve.workingUnitPcurve) {
                box = { min: [box.min[0], box.min[1] * scale], max: [box.max[0], box.max[1] * scale] }
            }
            if (!box) {
                return null
            }
            // The extruded surface is not a B-spline surface; its nonperiodic
            // U clipping uses the basis domain without B-spline-surface closure probes.
            const [first, last] = basis.domain
            if (box.min[0] < first && first < box.max[0]) {
                box.min[0] = first
            }
            if (box.min[0] < last && last < box.max[0]) {
                box.max[0] = last
            }
            for (let axis = 0; axis < 2; axis++) {
                minimum[axis] = Math.min(minimum[axis], box.min[axis])
                maximum[axis] = Math.max(maximum[axis], box.max[axis])
            }
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    const result = { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
    return result
}

/**
 * Bounds the retained pcurves of a periodic analytic extrusion after missing-seam healing.
 * UV bounding box expansion delegates each restricted pcurve to 2D curve bounds;
 * a closed support's natural period does not determine the healed edge interval.
 * @param {object} face Original topology face.
 * @param {object} surface Circle- or ellipse-based extrusion in source units.
 * @param {object} [options={}] Transfer scale, precision and complete owner scope.
 * @returns {object|null} Restricted UV rectangle, or unavailable pcurve transfer.
 */
export function resolveAnalyticExtrusionPcurveBounds(face, surface, options = {}) {
    if (surface?.type !== 'linear_extrusion' || !['circle', 'ellipse'].includes(surface.basisCurve?.type)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs:
            options.edgeOwnerSamplingInputs ?? EdgePointAccess.buildEdgeOwnerSamplingInputs(options.pcurveBoundingFaces ?? [face])
    }
    // UV bounding box expansion visits physical edge occurrences, including both seam pcurves
    // and any copied rail intervals, after shell assembly dispatches the wire.
    const wire = PeriodicExtrusionBands.resolveComposedExtrusionPcurveWire(face, surface, settings)
    if (wire) {
        const minimum = [Infinity, Infinity]
        const maximum = [-Infinity, -Infinity]
        for (const { samples } of wire) {
            if (!accumulateStoredExtrusionPcurveBounds(samples, scale, minimum, maximum)) {
                return null
            }
        }
        const vScale = options.workingUvOutput ? 1 : scale
        return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
    }
    const period = Math.PI * 2
    const cut = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...settings, includeSingleClosedRail: true })
    // Closed wires with an explicit seam need no additional periodic branch cut.
    const hasCut = Number.isFinite(cut)
    const minimum = [Infinity, Infinity]
    const maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds ?? []) {
        for (const edge of bound.edges ?? []) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            let domain, pcurve
            if (curve?.type === 'line') {
                // Boundary analysis bounds a retained straight connector at both edge
                // parameters. Preserve line fitting's transferred UV arithmetic;
                // omitting line owners forces the whole shape back to a source-unit box.
                const samples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, [edge.start, edge.end])
                if (samples.length !== 2) {
                    return null
                }
                for (const sample of samples) {
                    const uv = WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
                    for (let axis = 0; axis < 2; axis++) {
                        minimum[axis] = Math.min(minimum[axis], uv[axis])
                        maximum[axis] = Math.max(maximum[axis], uv[axis])
                    }
                }
                continue
            }
            if (['circle', 'ellipse'].includes(curve?.type)) {
                domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
                if (domain) {
                    pcurve = buildOwnerAnalyticPcurve(edge, curve, surface, domain, settings)
                }
            } else if (curve?.type === 'bspline_curve') {
                pcurve = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)?.pcurve
                domain = pcurve?.domain ?? curve.domain
            }
            if (!pcurve || !domain) {
                return null
            }
            const splits =
                hasCut && ['circle', 'ellipse'].includes(curve.type)
                    ? PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, curve, settings, domain, period)
                    : []
            const intervals = [domain[0], ...splits, domain[1]]
            for (let index = 0; index + 1 < intervals.length; index++) {
                const first = intervals[index],
                    last = intervals[index + 1]
                const working = pcurve.workingUnitPcurve ?? pcurve
                const box = boundPcurve(working, first, last)
                if (!box) {
                    return null
                }
                const midpoint = ProjectedPcurveEvaluation.evaluateUv(pcurve, (first + last) / 2)
                // Topology repair's whole-curve period placement precedes UV bounding box expansion.
                // Parameter tolerance (1e-9) identifies coincident periodic cuts.
                const shift = hasCut ? Math.ceil((cut - midpoint[0] - 1e-9) / period) * period : 0
                for (let axis = 0; axis < 2; axis++) {
                    const factor = axis === 1 && !pcurve.workingUnitPcurve ? scale : 1
                    minimum[axis] = Math.min(minimum[axis], box.min[axis] * factor + (axis === 0 ? shift : 0))
                    maximum[axis] = Math.max(maximum[axis], box.max[axis] * factor + (axis === 0 ? shift : 0))
                }
            }
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
}

/**
 * Bounds the stored pcurves of a spline extrusion after periodic wire shift correction. Boundary analysis
 * does not clip U to the natural range of a periodic support. A winding wire
 * still needs the separate topology constructed by missing seam repair.
 * @param {object} face Original extrusion face and ordered edge occurrences.
 * @param {object} surface Transferred periodic B-spline extrusion.
 * @param {object} options Transfer precision, scale, and supporting faces.
 * @returns {object|null} Restricted UV box or unavailable transferred topology.
 */
export function resolvePeriodicBsplineExtrusionPcurveBounds(face, surface, options = {}) {
    const basis = surface?.basisCurve
    if (surface?.type !== 'linear_extrusion' || basis?.type !== 'bspline_curve' || basis.periodic !== true) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = resolveFaceRepairSettings(face, {
        ...options,
        lengthUnitScale: scale,
        edgeOwnerSamplingInputs: options.edgeOwnerSamplingInputs ?? EdgePointAccess.buildEdgeOwnerSamplingInputs(options.pcurveBoundingFaces ?? [face])
    })
    const period = basis.domain[1] - basis.domain[0]
    const minimum = [Infinity, Infinity]
    const maximum = [-Infinity, -Infinity]
    for (const bound of face.bounds) {
        const wire = DenseExtrusionStrips.prepareExtrusionPcurveChains(face, surface, settings, true, bound)
        if (!wire) {
            return null
        }
        let walk = 0
        for (const chain of wire.shifted) {
            if (!accumulateStoredExtrusionPcurveBounds(chain, scale, minimum, maximum)) {
                return null
            }
            const first = chain[0]
            const last = chain.at(-1)
            walk += ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, last.parameter)[0] -
                ProjectedPcurveEvaluation.evaluateParameters(first.pcurve, first.parameter)[0]
        }
        // Wire validation uses the sum of oriented 2D curve end displacements.
        if (Math.abs(Math.abs(walk) - period) < 0.1 * period) {
            return null
        }
    }
    if (![...minimum, ...maximum].every(Number.isFinite)) {
        return null
    }
    const vScale = options.workingUvOutput ? 1 : scale
    return { uMin: minimum[0], uMax: maximum[0], vMin: minimum[1] / vScale, vMax: maximum[1] / vScale }
}

/**
 * Adds UV bounding box expansion for one physical occurrence with its own stored 2D curve.
 * Topology access returns its increasing physical edge range regardless of wire traversal.
 * @param {object[]} samples Occurrence in wire order, with the physical edge parameters.
 * @param {number} scale Working units per source length.
 * @param {number[]} minimum Working lower corner.
 * @param {number[]} maximum Working upper corner.
 * @returns {boolean} Whether the stored geometry supports exact bounding.
 */
function accumulateStoredExtrusionPcurveBounds(samples, scale, minimum, maximum) {
    const first = samples[0]
    const last = samples.at(-1)
    const pcurve = first?.pcurve
    if (!pcurve || !Number.isFinite(first.parameter) || !Number.isFinite(last.parameter)) {
        return false
    }
    const stored = pcurve.workingUnitPcurve ?? pcurve
    const factor = pcurve.parameterUnitScale ?? 1
    const box = boundPcurve(stored, Math.min(first.parameter, last.parameter) * factor, Math.max(first.parameter, last.parameter) * factor)
    if (!box) {
        return false
    }
    const vScale = pcurve.workingUnitPcurve ? 1 : scale
    minimum[0] = Math.min(minimum[0], box.min[0])
    maximum[0] = Math.max(maximum[0], box.max[0])
    minimum[1] = Math.min(minimum[1], box.min[1] * vScale)
    maximum[1] = Math.max(maximum[1], box.max[1] * vScale)
    return true
}

/**
 * Bounds one retained line or B-spline pcurve over its edge interval with zero enlargement.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {{ min: number[], max: number[] }|null} Value, or null when unavailable.
 */
function boundPcurve(pcurve, first, last) {
    if (pcurve.type === 'bspline_curve') {
        return resolvePlanarBsplineBounds(pcurve, first, last, 0)
    }
    if (pcurve.type !== 'line') {
        return null
    }
    const points = [first, last].map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
    return {
        min: [0, 1].map((axis) => LongLists.minimum(points.map((point) => point[axis]))),
        max: [0, 1].map((axis) => LongLists.maximum(points.map((point) => point[axis])))
    }
}
