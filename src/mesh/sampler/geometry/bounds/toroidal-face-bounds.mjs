import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { TorusMeridianPcurveContext } from '../../torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { TorusIsoCircle } from '../../torus/trimmed-faces/pcurves/iso-circle.mjs'
import { TorusFacePcurveContext } from '../../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { CylinderSupportBounds } from './cylinder-support-bounds.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CurveBounds } from './curve-geometry-bounds.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import {
    FULL_TURN,
    TORUS_BND_COS_PI_OVER_8,
    TORUS_BND_RADIUS_MULTIPLIERS,
    TORUS_BND_Z_MULTIPLIERS
} from './bounds-state.mjs'
import { resolveSpindlePeriodicDomain } from '../../../../brep/topology/spindle-periodic-domain.mjs'
import { resolveToroidalNaturalBoundary } from '../../torus/trimmed-faces/natural-boundary.mjs'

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
                uMin: Math.min(...uvs.map((uv) => uv[0])),
                uMax: Math.max(...uvs.map((uv) => uv[0])),
                vMin: Math.min(...uvs.map((uv) => uv[1])),
                vMax: Math.max(...uvs.map((uv) => uv[1]))
            }
        }
        if (context?.entries.length) {
            // UV bounding box expansion delegates B-splines to planar B-spline bounds calculation,
            // which bounds the retained poles rather than independently projected 3D samples.
            const uvs = context.entries.flatMap(
                (entry) => entry.pcurve.controlPoints ?? entry.domain.map((parameter) => entry.evaluateUv(parameter))
            )
            return {
                uMin: Math.min(...uvs.map((uv) => uv[0])),
                uMax: Math.max(...uvs.map((uv) => uv[0])),
                vMin: Math.min(...uvs.map((uv) => uv[1])),
                vMax: Math.max(...uvs.map((uv) => uv[1]))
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
                uMin: Math.min(...uValues),
                uMax: Math.max(...uValues),
                vMin: Math.min(...vValues),
                vMax: Math.max(...vValues)
            })
        }

        if (ranges.length === 0) {
            return null
        }

        const alignedRanges = TorusFaceBounds.#alignToroidalBoundaryRanges(ranges)
        return {
            uMin: Math.min(...alignedRanges.map((range) => range.uMin)),
            uMax: Math.max(...alignedRanges.map((range) => range.uMax)),
            vMin: Math.min(...alignedRanges.map((range) => range.vMin)),
            vMax: Math.max(...alignedRanges.map((range) => range.vMax))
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
