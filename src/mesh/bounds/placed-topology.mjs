import { PlacementTransform, transformDirection, AffineTransform } from '../../brep/placement/transforms.mjs'
import { MeshingProgress, resolveTransferredLineDirection } from '../../brep/transfer/step-meshing-scope.mjs'
import { CircleConstruction } from '../../brep/curves/curve-transfer.mjs'
import { CylinderSupportBounds, CurveBounds } from '../sampler/geometry/bounds/curve-geometry-bounds.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { indexShapeRepresentationLinks } from '../../assembly/shape-representations.mjs'
import { TorusFaceBounds } from '../sampler/geometry/bounds/toroidal-and-extrusion-bounds.mjs'
import { PlacedAnalyticBounds, PlacedSphereBounds } from './placed-analytic.mjs'
import { PlacedBounds } from '../placement/placement-utils.mjs'

/**
 * Computes the finite endpoints of an auxiliary trimmed line. Project Cartesian trims onto
 * the normalized line in working coordinates. Scale numeric trims by the vector magnitude
 * and unit conversion factor. Try the preferred representation first, then the other form.
 * @param {object} item STEP TRIMMED_CURVE.
 * @param {object} curve Described line basis.
 * @param {number} scale Working length factor.
 * @param {number[][]|null} [matrix=null] Working-unit occurrence that transforms 3D line before its retained parameters are evaluated.
 * @returns {number[][]|null} Retained 3D curve endpoint evaluations, or unsupported input.
 */
export function resolveAuxiliaryTrimmedLineEndpoints(item, curve, scale, matrix = null) {
    if (item.name !== 'TRIMMED_CURVE' || curve.type !== 'line') {
        return null
    }
    const direction = resolveTransferredLineDirection(curve, scale)
    if (!direction) {
        return null
    }
    const origin = curve.origin.map((value) => value * scale)
    const magnitude = curve.vectorMagnitude ?? Math.sqrt(curve.direction.reduce((sum, value) => sum + value * value, 0))
    const factor = magnitude * scale
    /**
     * Resolves one trim select, preserving the requested priority.
     * @param {object} selects Selects used by the operation.
     * @returns {number|null} Value, or null when unavailable.
     */
    const extract = (selects) => {
        const numeric = selects.find((value) => value?.name === 'PARAMETER_VALUE' || typeof value === 'number')
        const point = selects.find((value) => value?.name === 'CARTESIAN_POINT')
        if (point && (item.linkedArgs[5] === '.CARTESIAN.' || numeric === undefined)) {
            const delta = point.linkedArgs[1].map((value, axis) => value * scale - origin[axis])
            return delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2]
        }
        const parameter = numeric?.name === 'PARAMETER_VALUE' ? numeric.linkedArgs[0] : numeric
        return Number.isFinite(parameter) ? factor * parameter : null
    }
    const parameters = [item.linkedArgs[2], item.linkedArgs[3]].map(extract)
    if (parameters.some((value) => value === null)) {
        return null
    }
    const placedOrigin = matrix ? PlacementTransform.transformPlacedPoint(origin, matrix) : origin
    const placedDirection = matrix ? transformDirection(direction, matrix) : direction
    return parameters.map((parameter) => placedOrigin.map((value, axis) => parameter * placedDirection[axis] + value))
}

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

/** Resolves bounds for topology transferred through occurrence placement. */
export class PlacedTopologyBounds {
    /**
     * Reports whether all supports in this topology can be bounded after placement.
     *
     * @param {object} topology Cached topology.
     * @returns {boolean} Whether every face has supported exact placed bounds.
     * @internal
     */
    static shouldUsePlacedTopologyBounds(topology) {
        const faces = topology?.faces ?? []
        return faces.length > 0 && faces.every((face) => PlacedTopologyBounds.#canAccumulatePlacedTopologyFaceBounds(face))
    }

    /**
     * Computes the topology's axis-aligned box after applying the placement to each support.
     *
     * @param {object} topology Cached topology.
     * @param {number[][]} matrix Placement matrix from geometry-local to free-shape coordinates.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {{min: number[], max: number[]}} Placed topology box.
     * @internal
     */
    static resolvePlacedTopologyBounds(topology, matrix, options = {}) {
        const box = {
            min: [Infinity, Infinity, Infinity],
            max: [-Infinity, -Infinity, -Infinity]
        }

        const transferOptions = options?.pcurveBoundingFaces ? options : { ...options, pcurveBoundingFaces: topology?.faces }
        for (const face of topology?.faces ?? []) {
            MeshingProgress.advance()
            if (globalThis.process?.env?.TRACE_CAD_PLACED_FACE_BOUNDS === '1') {
                const faceBox = {
                    min: [Infinity, Infinity, Infinity],
                    max: [-Infinity, -Infinity, -Infinity]
                }
                PlacedTopologyBounds.#accumulatePlacedTopologyFaceBounds(faceBox, face, matrix, transferOptions)
                console.error(
                    'TRACE_PLACED_FACE_BOUND',
                    JSON.stringify({
                        faceId: face?.id ?? null,
                        surfaceType: AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)?.type ?? null,
                        box: faceBox,
                        matrix
                    })
                )
            }
            PlacedTopologyBounds.#accumulatePlacedTopologyFaceBounds(box, face, matrix, transferOptions)
        }

        return box
    }

    /**
     * Reports whether the face has a supported method for computing bounds after placement.
     *
     * @param {object} face Face descriptor.
     * @returns {boolean} Whether the face can avoid transformed local AABB fallback.
     * @private
     */
    static #canAccumulatePlacedTopologyFaceBounds(face) {
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type === 'bspline_surface') {
            return true
        }
        if (surface?.type === 'torus') {
            return face?.sourceKind !== 'curve_bounded_surface' && !!TorusFaceBounds.resolveTrimmedUvRange(face, surface)
        }
        if (surface?.type === 'sphere') {
            return PlacedTopologyBounds.#canAccumulatePlacedSphereFaceBounds(face, surface)
        }
        if (surface?.type === 'cylinder' || surface?.type === 'cone') {
            return !!PlacedAnalyticBounds.resolveRuledAnalyticFaceUvRange(face, surface)
        }
        if (surface?.type === 'plane') {
            return PlacedTopologyBounds.#canAccumulatePlacedPlanarFaceBounds(face)
        }
        if (surface?.type === 'linear_extrusion') {
            return !!PlacedAnalyticBounds.resolveLinearExtrusionFaceUvRange(face, surface)
        }

        return false
    }

    /**
     * Reports whether a planar face only uses curves with placed support-box helpers.
     *
     * @param {object} face Face descriptor.
     * @returns {boolean} Whether the planar face can be bounded from placed curves.
     * @private
     */
    static #canAccumulatePlacedPlanarFaceBounds(face) {
        const bounds = face?.bounds ?? []
        return (
            bounds.length > 0 &&
            bounds.every(
                (bound) => (bound?.edges ?? []).length > 0 && (bound?.edges ?? []).every((edge) => PlacedTopologyBounds.#canAccumulatePlacedCurveSupportPoints(edge))
            )
        )
    }

    /**
     * Reports whether this curve can contribute to the bounds in placed coordinates.
     *
     * @param {object} edge Topological edge descriptor.
     * @returns {boolean} Whether the edge curve is supported.
     * @private
     */
    static #canAccumulatePlacedCurveSupportPoints(edge) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        return curve?.type === 'line' || curve?.type === 'circle' || curve?.type === 'ellipse' || curve?.type === 'bspline_curve'
    }

    /**
     * Reports whether a sphere face has an exact placed support-box path.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @returns {boolean} Whether the sphere face can be bounded after placement.
     * @private
     */
    static #canAccumulatePlacedSphereFaceBounds(face, surface) {
        return (
            PlacedSphereBounds.isFullSphericalVertexLoopFace(face, surface) ||
            !!PlacedSphereBounds.resolveSingleFullCircleSphereCapEdge(face, surface) ||
            !!PlacedSphereBounds.resolveClosedBsplineSphereFaceUvRange(face, surface) ||
            !!PlacedSphereBounds.resolveSphereFaceUvRange(face, surface)
        )
    }

    /**
     * Adds the placed face bounds to the aggregate topology box.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed topology box.
     * @param {object} face Face descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedTopologyFaceBounds(box, face, matrix, options = {}) {
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (surface?.type === 'bspline_surface') {
            PlacedBounds.accumulateFaceSupportPoints(box, face, surface, matrix, options)
        } else if (surface?.type === 'torus' && face?.sourceKind !== 'curve_bounded_surface') {
            PlacedTopologyBounds.#accumulatePlacedTorusFaceBounds(box, face, surface, matrix)
        } else if (surface?.type === 'sphere') {
            PlacedSphereBounds.accumulatePlacedSphereFaceSupportPoints(box, face, surface, matrix, 0, options)
        } else if (surface?.type === 'cylinder' || surface?.type === 'cone') {
            // Use the restricted support surface to bound a nonplanar face.
            // Topological vertices in that face are not added independently afterward.
            if (PlacedAnalyticBounds.accumulatePlacedRuledAnalyticFaceBounds(box, face, surface, matrix, options)) {
                return
            }
        } else if (surface?.type === 'plane') {
            PlacedBounds.accumulatePlanarFaceCurveSupportPoints(box, face, matrix, options)
        } else if (surface?.type === 'linear_extrusion') {
            PlacedAnalyticBounds.accumulatePlacedLinearExtrusionFaceBounds(box, face, surface, matrix)
        } else {
            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
        }

        for (const bound of face?.bounds ?? []) {
            for (const edge of bound?.edges ?? []) {
                if (Array.isArray(edge?.start)) {
                    PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(edge.start, matrix))
                }
                if (Array.isArray(edge?.end)) {
                    PlacedBounds.accumulateBoundsPoint(box, AffineTransform.point(edge.end, matrix))
                }
            }
        }
    }

    /**
     * Adds the bounds of a placed torus over its finite trim intervals.
     *
     * @param {{min: number[], max: number[]}} box Aggregate placed topology box.
     * @param {object} face Face descriptor.
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {void}
     * @private
     */
    static #accumulatePlacedTorusFaceBounds(box, face, surface, matrix) {
        const range = TorusFaceBounds.resolveTrimmedUvRange(face, surface)
        if (!range) {
            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
            return
        }

        const placedSurface = PlacedTopologyBounds.#transformToroidalSurface(surface, matrix)
        const torusBox = TorusFaceBounds.resolveRangeBoundingBox(placedSurface, range.uMin, range.uMax, range.vMin, range.vMax)
        if (!torusBox) {
            PlacedBounds.accumulateFaceBoxCorners(box, face, matrix)
            return
        }

        PlacedBounds.accumulateMeshingScopeBox(box, torusBox)
    }

    /**
     * Applies a placement to a torus descriptor without changing its parametric range.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[][]} matrix Placement matrix.
     * @returns {object} Placed torus descriptor.
     * @private
     */
    static #transformToroidalSurface(surface, matrix) {
        return {
            ...surface,
            origin: AffineTransform.point(surface.origin, matrix),
            xAxis: transformDirection(surface.xAxis, matrix),
            yAxis: transformDirection(surface.yAxis, matrix),
            zAxis: transformDirection(surface.zAxis, matrix)
        }
    }
}
