import { CircleConstruction } from '../../brep/curves/circle-construction.mjs'
import { PlacementTransform } from '../../brep/placement/placement-transform.mjs'
import { CylinderSupportBounds } from '../sampler/geometry/bounds/cylinder-support-bounds.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { CurveBounds } from '../sampler/geometry/bounds/curve-geometry-bounds.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { indexShapeRepresentationLinks } from '../../assembly/shape-representation-links.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'
import { resolveTransferredLineDirection } from '../../brep/transfer/line-direction.mjs'
import { resolveAuxiliaryTrimmedLineEndpoints } from './auxiliary-trimmed-line.mjs'

/** Indexes representation links and accumulates auxiliary bounds. */
export class AuxiliaryRepresentationBounds {
    /**
     * Indexes representation relationships so shape-level auxiliary geometry can affect meshing scope.
     *
     * Related representations can introduce geometric sets with curves that belong to no face.
     * Their bounds still enlarge the shape box used to compute relative deflection.
     *
     * @param {object|null} stepDocument Linked STEP document.
     * @returns {Map<number, object[]>} Related representations keyed by source representation id.
     */
    static indexRepresentationLinks(stepDocument) {
        return indexShapeRepresentationLinks(stepDocument)
    }

    /**
     * Adds unrendered representation geometry to the meshing bounds.
     *
     * @param {{box: {min: number[], max: number[]}, gap: number}} scope Meshing scope.
     * @param {object|null} representation Source representation.
     * @param {number[][]} matrix Placement matrix from geometry-local to free-shape coordinates.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {Set<number>} [visited=new Set()] Traversed representation ids.
     * @param {{workingLengthScale?: number}} [options={}] Optional transfer-before-bounding coordinate mode.
     * @returns {boolean} Whether all encountered auxiliary curves support the requested coordinate mode.
     */
    static accumulateRepresentationAuxiliaryBounds(
        scope,
        representation,
        matrix,
        representationLinks,
        visited = new Set(),
        options = {}
    ) {
        if (!representation || visited.has(representation.id)) {
            return true
        }

        visited.add(representation.id)
        let supported = true
        for (const item of representation.linkedArgs?.[1] ?? []) {
            // A geometric set gives its points and curves topological vertices and edges.
            // Bare points and curves do not acquire that topology.
            if (item?.name === 'GEOMETRIC_SET' || item?.name === 'GEOMETRIC_CURVE_SET') {
                supported = AuxiliaryRepresentationBounds.#accumulateAuxiliaryShapeItemBounds(scope.box, item, matrix, options) && supported
            }
        }

        if (representation.directShapeTransfer) {
            return supported
        }
        for (const relatedRepresentation of representationLinks.get(representation.id) ?? []) {
            supported =
                AuxiliaryRepresentationBounds.accumulateRepresentationAuxiliaryBounds(scope, relatedRepresentation, matrix, representationLinks, visited, options) &&
                supported
        }
        return supported
    }

    /**
     * Adds one auxiliary representation item to a bounding box.
     *
     * @param {{min: number[], max: number[]}} box Aggregate box.
     * @param {object|null} item Representation item.
     * @param {number[][]} matrix Placement matrix from geometry-local to free-shape coordinates.
     * @param {{workingLengthScale?: number}} options Optional transferred coordinate mode.
     * @returns {boolean} Whether this item's working bounds are supported.
     * @private
     */
    static #accumulateAuxiliaryShapeItemBounds(box, item, matrix, options) {
        if (!item) {
            return true
        }

        // A GEOMETRIC_CURVE_SET is a GEOMETRIC_SET restricted to curves. Both contribute all member bounds.
        if (item.name === 'GEOMETRIC_SET' || item.name === 'GEOMETRIC_CURVE_SET') {
            let supported = true
            for (const child of item.linkedArgs?.[1] ?? []) {
                supported = AuxiliaryRepresentationBounds.#accumulateAuxiliaryShapeItemBounds(box, child, matrix, options) && supported
            }
            return supported
        }
        if (item.name === 'COMPOSITE_CURVE') {
            // Each COMPOSITE_CURVE segment supplies an edge before wire reordering and connectivity repair.
            // Include its parent curve in the bounds even when the resulting wire is invisible.
            let supported = true
            for (const segment of item.linkedArgs?.[1] ?? []) {
                supported = AuxiliaryRepresentationBounds.#accumulateAuxiliaryShapeItemBounds(box, segment.linkedArgs?.[2], matrix, options) && supported
            }
            return supported
        }

        const working = Number.isFinite(options.workingLengthScale)
        const scale = working ? options.workingLengthScale : 1
        const place = working ? PlacementTransform.transformPlacedPoint : AffineTransform.point

        if (item.name === 'CARTESIAN_POINT') {
            AuxiliaryRepresentationBounds.#accumulateBoundsPoint(
                box,
                place(
                    (item.linkedArgs?.[1] ?? []).map((value) => value * scale),
                    matrix
                )
            )
            return true
        }

        // Skip a failed member independently. Valid siblings still contribute their bounds.
        if (CircleConstruction.curveConstructionError(item, scale)) {
            return true
        }
        const curve = AnalyticGeometry.describeCurve(item)
        if (!curve) {
            return true
        }

        // Retain the original trim interval when bounding a placed line.
        const workingLineMatrix = working ? matrix : null
        const trimmedLine = resolveAuxiliaryTrimmedLineEndpoints(item, curve, scale, workingLineMatrix)
        if (trimmedLine) {
            for (const point of trimmedLine) {
                AuxiliaryRepresentationBounds.#accumulateBoundsPoint(box, workingLineMatrix ? point : place(point, matrix))
            }
            return true
        }

        if (curve.type === 'line' && !Array.isArray(curve.domain)) {
            const localDirection = resolveTransferredLineDirection(curve, scale)
            if (!localDirection) {
                return false
            }
            const direction = transformDirection(localDirection, matrix)
            const origin = place(
                curve.origin.map((value) => value * scale),
                matrix
            )
            // An axis-parallel infinite line opens only the parallel axis. For an oblique line,
            // open all three axes. The finite sentinel ±1e100 affects relative deflection even
            // when the edge has no visible mesh.
            const parallel = direction.findIndex(
                (value, axis) => Math.atan2(Math.hypot(...direction.filter((unused, index) => index !== axis)), Math.abs(value)) <= 1e-12
            )
            for (let axis = 0; axis < 3; axis += 1) {
                box.min[axis] = Math.min(box.min[axis], parallel < 0 || axis === parallel ? -1e100 : origin[axis])
                box.max[axis] = Math.max(box.max[axis], parallel < 0 || axis === parallel ? 1e100 : origin[axis])
            }
            return true
        }

        if (curve.type === 'line' && Array.isArray(curve.domain) && curve.domain.length === 2 && curve.domain.every(Number.isFinite)) {
            if (working) {
                const localDirection = resolveTransferredLineDirection(curve, scale)
                if (!localDirection) {
                    return false
                }
                const direction = transformDirection(localDirection, matrix)
                const origin = place(
                    curve.origin.map((value) => value * scale),
                    matrix
                )
                // Convert the vector magnitude to working units before applying the numeric trim parameter.
                const magnitude = curve.vectorMagnitude ?? Math.sqrt(curve.direction.reduce((sum, value) => sum + value * value, 0))
                const factor = magnitude * scale
                for (const parameter of curve.domain) {
                    const transferred = parameter * factor
                    AuxiliaryRepresentationBounds.#accumulateBoundsPoint(
                        box,
                        origin.map((value, axis) => transferred * direction[axis] + value)
                    )
                }
                return true
            }
            // A finite line outside a face still contributes both endpoints, including the STEP vector scale.
            for (const parameter of curve.domain) {
                AuxiliaryRepresentationBounds.#accumulateBoundsPoint(box, place(CurveGeometry.evaluatePoint(curve, parameter), matrix))
            }
            return true
        }

        if (working && (curve.type === 'circle' || curve.type === 'ellipse')) {
            const accumulate = curve.type === 'circle' ? CylinderSupportBounds.accumulateCircleBounds : CylinderSupportBounds.accumulateEllipseBounds
            const radiusScale = Math.abs(matrix.uniformScale ?? 1)
            accumulate(
                {
                    ...curve,
                    origin: place(
                        curve.origin.map((value) => value * scale),
                        matrix
                    ),
                    xAxis: transformDirection(curve.xAxis, matrix),
                    yAxis: transformDirection(curve.yAxis, matrix),
                    ...(curve.type === 'circle'
                        ? { radius: curve.radius * scale * radiusScale }
                        : { majorRadius: curve.majorRadius * scale * radiusScale, minorRadius: curve.minorRadius * scale * radiusScale })
                },
                curve.domain?.[0] ?? 0,
                curve.domain?.[1] ?? Math.PI * 2,
                box
            )
            return true
        }

        if (curve.type === 'circle') {
            AuxiliaryRepresentationBounds.#accumulateFullConicBounds(box, curve.origin, curve.xAxis, curve.yAxis, curve.radius, curve.radius, matrix)
            return true
        }

        if (curve.type === 'ellipse') {
            AuxiliaryRepresentationBounds.#accumulateFullConicBounds(box, curve.origin, curve.xAxis, curve.yAxis, curve.majorRadius, curve.minorRadius, matrix)
            return true
        }

        if (curve.type === 'bspline_curve') {
            // Sample each knot span, expand by 1.5 times the midpoint sag, then clip to the control hull.
            const placed = {
                ...curve,
                controlPoints: curve.controlPoints.map((point) =>
                    place(
                        point.map((value) => value * scale),
                        matrix
                    )
                )
            }
            const bounds = CurveBounds.resolveBsplineEdgeBounds(null, placed)
            if (!bounds) {
                return false
            }
            AuxiliaryRepresentationBounds.#accumulateBoundsPoint(box, bounds.min)
            AuxiliaryRepresentationBounds.#accumulateBoundsPoint(box, bounds.max)
            return true
        }
        return !working || curve.type === 'line'
    }

    /**
     * Adds the exact transformed full conic box to an aggregate box.
     *
     * @param {{min: number[], max: number[]}} box Aggregate box.
     * @param {number[]} origin Conic origin.
     * @param {number[]} xAxis Conic X axis.
     * @param {number[]} yAxis Conic Y axis.
     * @param {number} xRadius Radius along the X axis.
     * @param {number} yRadius Radius along the Y axis.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulateFullConicBounds(box, origin, xAxis, yAxis, xRadius, yRadius, matrix) {
        const transformedOrigin = AffineTransform.point(origin, matrix)
        const transformedXAxis = AffineTransform.direction(xAxis, matrix)
        const transformedYAxis = AffineTransform.direction(yAxis, matrix)

        for (let axis = 0; axis < 3; axis += 1) {
            const extent = Math.hypot((transformedXAxis[axis] ?? 0) * xRadius, (transformedYAxis[axis] ?? 0) * yRadius)
            box.min[axis] = Math.min(box.min[axis], transformedOrigin[axis] - extent)
            box.max[axis] = Math.max(box.max[axis], transformedOrigin[axis] + extent)
        }
    }

    /**
     * Adds one point to a bounding box.
     *
     * @param {{min: number[], max: number[]}} box Aggregate bounding box.
     * @param {number[]} point Point coordinates.
     * @returns {void}
     * @private
     */
    static #accumulateBoundsPoint(box, point) {
        for (let axis = 0; axis < 3; axis += 1) {
            const value = point[axis]
            if (!Number.isFinite(value)) {
                continue
            }

            box.min[axis] = Math.min(box.min[axis], value)
            box.max[axis] = Math.max(box.max[axis], value)
        }
    }
}
