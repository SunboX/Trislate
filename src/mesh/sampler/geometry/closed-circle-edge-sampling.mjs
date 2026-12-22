import { PeriodicCircleSeam } from '../periodic/circular-periodic-seam-sampling.mjs'
import { ClosedCircleSurfaceSegments } from './closed-circle-surface-segments.mjs'
import { ClosedCircleBudget } from './closed-circle-meshing-budget.mjs'
import { PeriodicReplacementRange } from '../periodic/replacement-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { CircularBoundGeometry } from './circular-bound-descriptors.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

/** Resolves closed-circle segmentation and samples edge points in parameter order. */
export class ClosedCircleEdgeSampling {
    /**
     * Resolves the curve-level count for one closed circular topological edge.
     *
     * Closed cylinder rails can carry an extra seam split at their topological vertex. The mesher stores that
     * on the shared edge chain, so any co-owning face should reuse it.
     *
     * @param {object|null} edge Circular edge descriptor.
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {number} Segment count for the closed ring.
     * @internal
     */
    static resolveEdgeSegmentCount(edge, radius, settings) {
        const overriddenSegmentCount = settings?.edgeSegmentOverrides?.get(edge?.id) ?? 0
        const splitSegments = ClosedCircleEdgeSampling.resolveEdgeParameterSegments(edge, radius, settings)
        if (splitSegments.length === 0) {
            return Math.max(ClosedCircleBudget.resolveSegmentCount(radius, settings), overriddenSegmentCount)
        }

        return Math.max(
            splitSegments.reduce((sum, segment) => sum + segment.segmentCount, 0),
            overriddenSegmentCount
        )
    }

    /**
     * Samples the retained full-circle edge chain when a shared cylinder rail splits at its seam vertex.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {object|null} edge Circular edge descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @param {boolean} [duplicateSeam=false] Whether to include the closing point at `2*pi`.
     * @returns {number[][]} Edge points, or an empty array when the regular sampler should be used.
     * @internal
     */
    static sampleOrderedEdgePoints(circle, edge, settings, duplicateSeam = false) {
        if (circle?.type !== 'circle') {
            return []
        }

        const retainedPoints = EdgePointAccess.resolveEdgePointOverride(edge, settings)
        if ((retainedPoints?.length ?? 0) >= 3) {
            const points = retainedPoints.map((point) => point.slice())
            const closesAtSeam = CircularRailSampling.pointDistance(points[0], points[points.length - 1]) <= 1e-9
            if (!duplicateSeam && closesAtSeam) {
                points.pop()
            } else if (duplicateSeam && !closesAtSeam) {
                points.push(points[0].slice())
            }
            return points
        }

        const parameterSegments = ClosedCircleEdgeSampling.resolveEdgeParameterSegments(edge, circle.radius, settings)
        if (parameterSegments.length === 0) {
            return []
        }

        const points = []
        for (let segmentIndex = 0; segmentIndex < parameterSegments.length; segmentIndex += 1) {
            const segment = parameterSegments[segmentIndex]
            const isLastSegment = segmentIndex === parameterSegments.length - 1
            for (let sampleIndex = 0; sampleIndex <= segment.segmentCount; sampleIndex += 1) {
                if (sampleIndex === 0 && points.length > 0) {
                    continue
                }
                if (!duplicateSeam && isLastSegment && sampleIndex === segment.segmentCount) {
                    continue
                }

                const ratio = sampleIndex / segment.segmentCount
                points.push(AnalyticGeometry.evaluateCirclePoint(circle, CircularBoundGeometry.lerp(segment.start, segment.end, ratio)))
            }
        }

        return points
    }

    /**
     * Resolves circle-parameter subarcs for full-circle edges shared by separate-bound cylinders.
     *
     * The mesher keeps the natural circle seam at parameter zero and inserts the topological seam vertex as
     * an additional split point. Each subarc is then divided by the same tangential-deflection budget.
     * Adjacent cap and cone faces reuse that retained edge chain.
     *
     * @param {object|null} edge Circular edge descriptor.
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {{start: number, end: number, segmentCount: number}[]} Parameter subarcs, or an empty array for regular circles.
     * @internal
     */
    static resolveEdgeParameterSegments(edge, radius, settings) {
        const circle = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (circle?.type !== 'circle' || edge?.curveType !== 'CIRCLE' || CircularRailSampling.pointDistance(edge.start ?? [], edge.end ?? []) > 1e-9) {
            return []
        }
        const split = PeriodicCircleSeam.resolveMissingSeamCuts(edge, circle, settings)
        if (!split) {
            return ClosedCircleSurfaceSegments.resolveBsplineSurfaceCompanionClosedCircleEdgeParameterSegments(edge, circle, radius, settings)
        }
        const limits = [split.first, ...NumericOrder.ascending(split.cuts), split.last]
        return limits.slice(0, -1).map((start, index) => {
            const end = limits[index + 1]
            const [first, last] = PeriodicReplacementRange.copyRange(split.first, split.last, start, end, split.period)
            return { start, end, segmentCount: CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, last - first, settings) }
        })
    }
}
