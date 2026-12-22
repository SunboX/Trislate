import { Hyperbola } from '../../brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../brep/surfaces/analytic/conics/parabola.mjs'
import { PlacementTransform } from '../../brep/placement/placement-transform.mjs'
import { CylinderSupportBounds } from '../sampler/geometry/bounds/cylinder-support-bounds.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { BoundsMath } from '../sampler/geometry/bounds/bounds-utils.mjs'
import { CurveBounds } from '../sampler/geometry/bounds/curve-geometry-bounds.mjs'
import { CircularRailSampling } from '../sampler/bands/circular-rail-parameters.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../brep/transfer/nonperiodic-conic-range.mjs'
import { resolveClampedBsplineSupport } from '../sampler/geometry/bounds/clamped-bspline-support.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'
import { resolveStepLineEdgeEndpoints } from '../../brep/transfer/line-edge-endpoints.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../sampler/periodic/analytic-edge-domain.mjs'

/**
 * Bounds a planar face using its retained edge curves. Transfer each curve into working units,
 * apply the occurrence placement, then evaluate the extrema of the placed geometry.
 * @param {object} face Transferred planar topology.
 * @param {number} scale Source-to-length factor.
 * @param {number[][]} matrix Placement with working translation.
 * @param {object} [options={}] Projection precision and transfer caches.
 * @returns {{min:number[],max:number[]}|null} Complete raw box, or unsupported curve scope.
 */
export function resolveWorkingPlanarBounds(face, scale, matrix, options = {}) {
    const edges = face.bounds.flatMap((bound) => bound.edges)
    if (!edges.length) {
        if (face.bounds.some((bound) => bound.loopType === 'vertex')) {
            return null
        }
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'plane') {
            return null
        }
        const origin = AffineTransform.point(surface.origin.map((coordinate) => coordinate * scale), matrix)
        const normal = transformDirection(surface.zAxis, matrix)
        // Test parallelism against machine epsilon when bounding an infinite plane.
        let parallelAxis = -1
        for (let axis = 0; axis < 3; axis += 1) {
            const cosine = normal[axis]
            const sine = Math.sqrt(normal[(axis + 1) % 3] ** 2 + normal[(axis + 2) % 3] ** 2)
            const angle =
                cosine > -0.70710678118655 && cosine < 0.70710678118655
                    ? Math.acos(cosine)
                    : cosine < 0
                      ? Math.PI - Math.asin(sine)
                      : Math.asin(sine)
            if (angle <= Number.EPSILON || Math.PI - angle <= Number.EPSILON) {
                parallelAxis = axis
                break
            }
        }
        return {
            ...(parallelAxis === -1 ? { computedZeroGap: true } : {}),
            min: origin.map((value, axis) => (axis === parallelAxis ? value : -1e100)),
            max: origin.map((value, axis) => (axis === parallelAxis ? value : 1e100))
        }
    }
    const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    /**
     * Transfers and places one geometric point before bounding it.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Value.
     */
    const place = (point) =>
        PlacementTransform.transformPlacedPoint(
            point.map((value) => value * scale),
            matrix
        )
    for (const edge of edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type === 'line' || (edge.sourceCurveType === 'POLY_LOOP' && edge.curveType === 'LINE')) {
            const endpoints = resolveStepLineEdgeEndpoints(
                edge,
                curve,
                { workingLengthScale: scale, workingGeometryOutput: true },
                matrix
            )
            if (!endpoints) {
                return null
            }
            for (const point of endpoints) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        } else if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            const settings = { lengthUnitScale: scale }
            const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
            const domain = range
                ? [range.startParameter, range.endParameter]
                : resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
            if (!domain) {
                return null
            }
            const accumulate = curve.type === 'circle' ? CylinderSupportBounds.accumulateCircleBounds : CylinderSupportBounds.accumulateEllipseBounds
            const radiusScale = Math.abs(matrix.uniformScale ?? 1)
            accumulate(
                {
                    ...curve,
                    origin: place(curve.origin),
                    ...(curve.type === 'circle'
                        ? { radius: curve.radius * scale * radiusScale }
                        : { majorRadius: curve.majorRadius * scale * radiusScale, minorRadius: curve.minorRadius * scale * radiusScale }),
                    xAxis: transformDirection(curve.xAxis, matrix),
                    yAxis: transformDirection(curve.yAxis, matrix)
                },
                Math.min(...domain),
                Math.max(...domain),
                box
            )
        } else if (curve?.type === 'hyperbola' || curve?.type === 'parabola') {
            // The edge stores its trim independently of the placement. Bound the placed conic over that interval.
            const [first, last] = resolveStepNonperiodicConicWorkingRange(edge, curve, scale)
            const radiusScale = Math.abs(matrix.uniformScale ?? 1)
            const placed = {
                ...curve,
                origin: place(curve.origin),
                xAxis: transformDirection(curve.xAxis, matrix),
                yAxis: transformDirection(curve.yAxis, matrix),
                ...(curve.type === 'parabola'
                    ? { focalLength: curve.focalLength * scale * radiusScale }
                    : { majorRadius: curve.majorRadius * scale * radiusScale, minorRadius: curve.minorRadius * scale * radiusScale })
            }
            const points = curve.type === 'parabola' ? Parabola.boundingPoints(placed, first, last) : Hyperbola.boundingPoints(placed, first, last)
            for (const point of points) {
                BoundsMath.accumulatePoint(point, box.min, box.max)
            }
        } else if (curve?.type === 'bspline_curve') {
            const placedCurve = { ...curve, controlPoints: curve.controlPoints.map(place) }
            const support = resolveClampedBsplineSupport(edge, curve, placedCurve, scale, options) ??
                CurveBounds.resolveBsplineEdgeBounds({ ...edge, start: place(edge.start), end: place(edge.end) }, placedCurve)
            if (!support) {
                return null
            }
            BoundsMath.accumulatePoint(support.min, box.min, box.max)
            BoundsMath.accumulatePoint(support.max, box.min, box.max)
        } else {
            return null
        }
    }
    return box
}
