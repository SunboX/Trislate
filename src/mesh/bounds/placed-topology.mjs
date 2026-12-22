import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { TorusFaceBounds } from '../sampler/geometry/bounds/toroidal-face-bounds.mjs'
import { PlacedAnalyticBounds } from './placed-analytic.mjs'
import { PlacedSphereBounds } from './placed-sphere.mjs'
import { PlacedBounds } from '../placement/placement-utils.mjs'
import { transformDirection } from '../../brep/placement/direction-transform.mjs'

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
