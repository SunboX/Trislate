import { SphericalFaceBounds } from './spherical-face-bounds.mjs'
import { BsplineFaceBounds } from './bspline-face-bounds.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { MeshingBoundingGap } from './meshing-geometry-bounding-gap.mjs'
import { TorusFaceBounds } from './toroidal-face-bounds.mjs'
import { CurveBounds } from './curve-geometry-bounds.mjs'
import { BoundsMath } from './bounds-utils.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingBox } from '../../ruled-surfaces/ruled-analytic-face-bounding-box.mjs'
import { resolvePlanarLineEdgeBoundingGap } from '../planar-line-bounding-gap.mjs'
import {
    DEFAULT_BOUNDING_BOX_GAP,
    GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO,
    faceBoundingBoxCache,
    planarBoundaryEdgeToleranceGapCache
} from './bounds-state.mjs'
import { resolveStepLineEdgeEndpoints } from '../../../../brep/transfer/line-edge-endpoints.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'

/** Computes bounds and meshing tolerances from geometry and topology. */
export class MeshingBounds {
    /**
     * Resolves the model-space bounding box spanned by the supplied faces.
     *
     * @param {object[]} faces Topology faces.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {{min: number[], max: number[]}} Bounding-box extrema.
     * @internal
     */
    static resolveFacesBox(faces, options = {}) {
        let min = [Infinity, Infinity, Infinity]
        let max = [-Infinity, -Infinity, -Infinity]

        const transferOptions = options?.pcurveBoundingFaces ? options : { ...options, pcurveBoundingFaces: faces }
        for (const face of faces ?? []) {
            const surfaceBoundingBox = MeshingBounds.resolveFaceBox(face, transferOptions)
            if (surfaceBoundingBox) {
                BoundsMath.accumulatePoint(surfaceBoundingBox.min, min, max)
                BoundsMath.accumulatePoint(surfaceBoundingBox.max, min, max)
            }

            for (const bound of face.bounds ?? []) {
                // Transfer turns a VERTEX_LOOP at a surface singularity into a degenerate
                // pcurve. Its support point still bounds the face even without a 3D edge.
                if (bound.loopType === 'vertex') {
                    BoundsMath.accumulatePoint(bound.vertex, min, max)
                }
                // Shape bounding box expansion bounds non-planar faces through their trimmed
                // surface adaptor. Only planar faces union their 3D edge boxes.
                if (surfaceBoundingBox) {
                    continue
                }
                for (const edge of bound.edges ?? []) {
                    const lineEndpoints = resolveStepLineEdgeEndpoints(edge, null, options)
                    if (lineEndpoints) {
                        for (const point of lineEndpoints) {
                            BoundsMath.accumulatePoint(point, min, max)
                        }
                    } else {
                        BoundsMath.accumulatePoint(edge.start, min, max)
                        BoundsMath.accumulatePoint(edge.end, min, max)
                        CurveBounds.accumulateBoundsCurvePoints(edge, min, max, options)
                    }
                }
            }
        }

        return {
            min,
            max
        }
    }

    /**
     * Collects the unexpanded shape extrema and the gap of that same 3D bounding box.
     * @param {unknown} faces Faces used by the operation.
     * @param {{ toleranceCache?: Map<string, { edgeTolerance: number, shapeTolerance: number }>, projectionGapCache?: Map<string, number> }|null|undefined} [options={}] Optional overrides for this operation.
     * @returns {{ box: { min: number[], max: number[] }, gap: number }} Faces bounding box and gap.
     */
    static resolveFacesBoxAndGap(faces, options = {}) {
        const box = MeshingBounds.resolveFacesBox(faces, options)
        return { box, gap: MeshingBounds.resolveFacesBoxGap(faces, options, box) }
    }

    /**
     * Resolves the ordered 3D bounding box gap added after the raw shape box has been accumulated.
     *
     * The importer stores one topological edge tolerance across all owner pcurves, then uses it to widen
     * planar face boxes. Replaying that owner-wide same-parameter deviation scan recovers the missing
     * shape-box gap without relying on fixture-specific model data.
     *
     * @param {object[]} faces Topology faces.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} [options={}]
     * Optional caller-scoped tolerance cache.
     * @param {{min: number[], max: number[]}|null} [box=null] Raw bounds of the same faces, if already collected.
     * @param {boolean} [withSourceEstimate=true] Keep the standalone source-extent estimate for its caller-owned tolerance cache.
     * @returns {number} Ordered bounding-box gap.
     */
    static resolveFacesBoxGap(faces, options = {}, box = null, withSourceEstimate = true) {
        let gap = (faces?.length ?? 0) > 0 ? DEFAULT_BOUNDING_BOX_GAP : 0
        const planarEdgeIds = MeshingBounds.#collectPlanarFaceEdgeIds(faces)
        // A transferred topology access edge tolerance is independent of subsequent mesh deflection.
        // Standalone source queries retain the original estimate in their caller-owned cache keys.
        const sourceEstimate =
            withSourceEstimate && planarEdgeIds.size ? MeshingBounds.#resolveBoxLinearDeflectionEstimate(faces, options, box) : undefined
        const edgeToleranceGaps = MeshingBounds.#resolvePlanarBoundaryEdgeToleranceGaps(faces, planarEdgeIds, {
            linearDeflection: sourceEstimate,
            toleranceCache: options?.toleranceCache,
            projectionGapCache: options?.projectionGapCache,
            computedPointProjectionCache: options?.computedPointProjectionCache,
            modelPrecision: options?.modelPrecision,
            workingLengthScale: options?.workingLengthScale
        })
        if (globalThis.process?.env?.TRACE_CAD_BOUNDING_GAPS === '1') {
            console.error(
                'TRACE_BOUNDING_GAPS',
                JSON.stringify({
                    faceCount: faces?.length ?? 0,
                    surfaceTypes: (faces ?? []).map((face) => AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)?.type ?? null),
                    planarEdgeCount: planarEdgeIds.size,
                    gaps: [...edgeToleranceGaps.entries()]
                        .map(([edgeId, edgeGap]) => ({ edgeId, edgeGap }))
                        .sort((left, right) => right.edgeGap - left.edgeGap)
                        .slice(0, 20)
                })
            )
        }

        for (const face of faces ?? []) {
            const faceGap = MeshingBounds.#resolveFaceBoxGap(face, edgeToleranceGaps)
            if (faceGap > gap) {
                gap = faceGap
            }
        }

        return gap
    }

    /**
     * Collects planar boundary edge ids widened by edge tolerance.
     * @param {unknown} faces Faces used by the operation.
     * @returns {Set<unknown>} Planar face edge IDs.
     */
    static #collectPlanarFaceEdgeIds(faces) {
        const edgeIds = new Set()

        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (surface?.type !== 'plane') {
                continue
            }

            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (Number.isFinite(edge?.id)) {
                        edgeIds.add(edge.id)
                    }
                }
            }
        }

        return edgeIds
    }

    /**
     * Resolves same-parameter tolerances for planar boundary edges.
     *
     * @param {object[]} faces Topology faces.
     * @param {Set<number>} planarEdgeIds Boundary edge ids used by planar faces.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} [options={}]
     * Shape-level meshing estimates.
     * @returns {Map<number, number>} Estimated tolerance by edge id.
     */
    static #resolvePlanarBoundaryEdgeToleranceGaps(faces, planarEdgeIds, options = {}) {
        const gaps = new Map()
        const polygonLineOrigins = new Map()
        if ((planarEdgeIds?.size ?? 0) === 0) {
            return gaps
        }

        for (const face of faces ?? []) {
            const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
            if (!surface) {
                continue
            }

            let faceOptions
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    if (!planarEdgeIds.has(edge?.id)) {
                        continue
                    }

                    // Face repair sets the wire projection precision once for the face.
                    faceOptions ??= { ...resolveFaceRepairSettings(face, options), owningFace: face }
                    let edgeOptions = faceOptions
                    if (edge.sourceCurveType === 'POLY_LOOP' && Number.isFinite(edge.startVertexId) && Number.isFinite(edge.endVertexId)) {
                        // Polygon loop transfer shares a 3D line by its endpoint pair. A
                        // later reversed face keeps the first line's origin and arc-length direction.
                        const pairKey =
                            edge.startVertexId < edge.endVertexId
                                ? `${edge.startVertexId}:${edge.endVertexId}`
                                : `${edge.endVertexId}:${edge.startVertexId}`
                        if (!polygonLineOrigins.has(pairKey)) {
                            polygonLineOrigins.set(pairKey, edge.startVertexId)
                        }
                        edgeOptions = { ...edgeOptions, polylineCurveForward: polygonLineOrigins.get(pairKey) === edge.startVertexId }
                    }
                    const gap = Math.max(Number(edge.healedEdgeTolerance) || 0,
                        MeshingBounds.#resolveCachedPlanarBoundaryEdgeToleranceGap(edge, face?.surface?.entity ?? null, surface, edgeOptions))
                    if (gap > (gaps.get(edge.id) ?? 0)) {
                        gaps.set(edge.id, gap)
                    }
                }
            }
        }

        return gaps
    }

    /**
     * Computes the unexpanded source-box estimate used by standalone tolerance cache keys.
     * Physical edge tolerance comes from transfer. Shape triangulation calculates the requested
     * deflection after shape bounding box expansion has accumulated both geometric support and that tolerance.
     *
     * @param {object[]} faces Topology faces.
     * @param {object} [options={}] Caller-owned projection and precision settings.
     * @param {{min: number[], max: number[]}|null} [box=null] Unexpanded extrema of the same faces, if already collected.
     * @returns {number} Raw-box linear deflection estimate.
     * @private
     */
    static #resolveBoxLinearDeflectionEstimate(faces, options = {}, box = null) {
        const { min, max } = box ?? MeshingBounds.resolveFacesBox(faces, options)
        if (!Number.isFinite(min[0])) {
            return 1 * GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO
        }

        const averageDimension = Math.max((max[0] - min[0] + (max[1] - min[1]) + (max[2] - min[2])) / 3, 1)
        return averageDimension * GEOMETRY_DEFAULT_BOUNDING_BOX_RATIO
    }

    /**
     * Resolves the raw ordered face box used by the global meshing settings.
     *
     * shape bounding box expansion does not union every face-owned edge into non-planar face bounds. Trimmed
     * B-spline faces instead use surface bounds, which narrows the convex-hull box to the poles
     * whose basis support overlaps the trimmed UV range. Replaying that pole-window keeps the global
     * shape box aligned with the face bounds that drive incremental meshing.
     *
     * @param {object} face Topology face descriptor.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {{min: number[], max: number[], source: string}|null} Ordered raw face box or `null`.
     */
    static resolveFaceBox(face, options = {}) {
        if (face && faceBoundingBoxCache.has(face)) {
            const cached = faceBoundingBoxCache.get(face)
            if (cached?.source !== 'sphere_surface' || !MeshingBounds.#hasCircularTrimWire(face)) {
                return BoundsMath.cloneWithSource(cached)
            }
        }

        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (!surface) {
            if (face) {
                faceBoundingBoxCache.set(face, null)
            }
            return null
        }

        let boundingBox = null
        if (surface.type === 'bspline_surface') {
            const bsplineBoundingBox = BsplineFaceBounds.resolveSurfaceBoundingBox(face, surface, options)
            boundingBox = bsplineBoundingBox ? { ...bsplineBoundingBox, source: 'bspline_surface' } : null
        } else if (surface.type === 'torus' && face?.sourceKind !== 'curve_bounded_surface') {
            const torusBoundingBox = TorusFaceBounds.resolveTrimmedBoundingBox(face, surface)
            boundingBox = torusBoundingBox ? { ...torusBoundingBox, source: 'torus_surface' } : null
        } else if (surface.type === 'sphere' && BoundsMath.isVertexLoopOnlyFace(face)) {
            boundingBox = { ...MeshingBounds.#resolveFullSphereFaceBoundingBox(surface), source: 'sphere_surface' }
        } else if (surface.type === 'sphere') {
            const range = SphericalFaceBounds.resolveFacePcurveRange(face, surface, options)
            boundingBox = range ? { ...SphericalFaceBounds.resolveSphericalRangeBoundingBox(surface, range), source: 'sphere_surface' } : null
        } else if (surface.type === 'cylinder' || surface.type === 'cone' || surface.type === 'surface_of_revolution') {
            const ruledBoundingBox = resolveTrimmedRuledAnalyticFaceBoundingBox(face, surface, options)
            boundingBox = ruledBoundingBox ? { ...ruledBoundingBox, source: `${surface.type}_surface` } : null
        }

        // A circular sphere wire can acquire different physical pcurves in different
        // shells, including a caller-owned graph changed between two bounds queries.
        if (face && (surface.type !== 'sphere' || !MeshingBounds.#hasCircularTrimWire(face))) {
            faceBoundingBoxCache.set(face, BoundsMath.cloneWithSource(boundingBox))
        }
        return boundingBox
    }

    /**
     * Resolves the ordered topological gap contributed by one face to the global shape box.
     *
     * @param {object} face Topology face descriptor.
     * @param {Map<number, number>|null} [edgeToleranceGaps=null] Shared edge tolerances keyed by edge id.
     * @returns {number} Face-level gap contribution.
     * @private
     */
    static #resolveFaceBoxGap(face, edgeToleranceGaps = null) {
        const surface = AnalyticGeometry.describeSurface(face?.surface?.entity ?? null)
        if (!surface) {
            return 0
        }

        let gap = DEFAULT_BOUNDING_BOX_GAP
        if (surface.type !== 'plane') {
            return gap
        }

        for (const bound of face?.bounds ?? []) {
            for (const edge of bound?.edges ?? []) {
                gap = Math.max(gap, edgeToleranceGaps?.get(edge?.id) ?? MeshingBoundingGap.resolvePlanarBsplineEdgeBoundingGap(edge, surface))
            }
        }

        return gap
    }

    /**
     * Resolves an owner-surface edge tolerance with cache reuse across repeated 3D bounding box passes.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} surfaceEntity STEP surface entity that owns this pcurve.
     * @param {object} surface Resolved owner surface descriptor.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, object>, projectionGapCache?: Map<string, number>}} options Shape-level meshing estimates.
     * @returns {number} Cached same-parameter edge tolerance.
     * @private
     */
    static #resolveCachedPlanarBoundaryEdgeToleranceGap(edge, surfaceEntity, surface, options) {
        if (edge?.curveType === 'LINE' && surface?.type === 'plane' && !edge?.pcurve) {
            return resolvePlanarLineEdgeBoundingGap(edge, surface, options)
        }
        if (!edge || typeof edge !== 'object' || !surfaceEntity || typeof surfaceEntity !== 'object') {
            return MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, options)
        }

        const deflection = MeshingBounds.#finiteOrNull(options?.linearDeflection)
        const precision = MeshingBounds.#finiteOrNull(options?.modelPrecision)
        const workingScale = MeshingBounds.#finiteOrNull(options?.workingLengthScale)
        const ownerId = options?.owningFace?.id ?? null
        const first = planarBoundaryEdgeToleranceGapCache.get(edge)
        for (let entry = first; entry; entry = entry.next) {
            if (
                entry.surfaceEntity === surfaceEntity &&
                entry.deflection === deflection &&
                entry.precision === precision &&
                entry.workingScale === workingScale &&
                entry.ownerId === ownerId
            ) {
                return entry.gap
            }
        }

        const gap = MeshingBoundingGap.resolveCurveOnSurfaceEdgeTolerance(edge, surface, options, BoundsMath.resolveSurfaceEntityCacheKey(surfaceEntity))
        planarBoundaryEdgeToleranceGapCache.set(edge, { surfaceEntity, deflection, precision, workingScale, ownerId, gap, next: first })
        return gap
    }

    /**
     * Normalizes one numeric cache input. Every value that is not finite selects the same measurement.
     * @param {unknown} value Optional budget, precision or scale.
     * @returns {number|null} Finite number, or null.
     */
    static #finiteOrNull(value) {
        const number = Number(value)
        return Number.isFinite(number) ? number : null
    }

    /**
     * Reports whether this sphere's trim can receive a circular missing-seam transfer.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`.
     * @returns {boolean} Whether the input meets the circular trim wire condition.
     */
    static #hasCircularTrimWire(face) {
        const bounds = face.bounds
        return bounds?.length === 1 && bounds[0].edges?.length > 0 && bounds[0].edges.every((edge) => edge.curveType === 'CIRCLE')
    }

    /**
     * Resolves the full support box for an untrimmed spherical face.
     *
     * @param {{origin: number[], radius: number}} surface Spherical surface descriptor.
     * @returns {{min: number[], max: number[]}} Full sphere bounding box.
     * @private
     */
    static #resolveFullSphereFaceBoundingBox(surface) {
        const radius = Math.max(Number(surface?.radius) || 0, 0)
        return {
            min: [surface.origin[0] - radius, surface.origin[1] - radius, surface.origin[2] - radius],
            max: [surface.origin[0] + radius, surface.origin[1] + radius, surface.origin[2] + radius]
        }
    }
}

export { DEFAULT_BOUNDING_BOX_GAP } from './bounds-state.mjs'
