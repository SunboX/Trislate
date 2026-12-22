import { DegenerateMeshingEdge } from './meshing-edge-degeneration.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { MeshingBoundingGap } from '../geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { resolvePhysicalSphericalCircleTolerances } from '../sphere/patches/physical-circle-tolerances.mjs'
import { resolveFaceRepairSettings } from './face-topology-repair-precision.mjs'

/** Indexes transferred owner tolerances and derives face deflection. */
export class MeshShapeTolerances {
    /**
     * Builds ordered edge, vertex, and face tolerance maps for one meshing scope.
     *
     * Topology repair stores a tolerance on each topological edge, propagates the maximum incident edge
     * tolerance to vertices, then uses `maximum face tolerance(face)` when resolving the face deflection.
     * Replaying that topology-wide propagation gives the JS control pass the same threshold source
     * without encoding any fixture-local mesh counts.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, object[]>} edgeOwnerSamplingInputs Face-local edge owner records by edge id.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} settings
     * Shape-level meshing settings.
     * @param {object} [storage={}] Model-owned output maps for a private serial mesh phase.
     * @returns {{edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>, faceShapeToleranceById: Map<number, number>}} Tolerance maps.
     */
    static buildShapeToleranceMaps(faces, edgeOwnerSamplingInputs, settings = {}, storage = {}) {
        const { edgeToleranceById = new Map(), vertexToleranceById = new Map(), faceShapeToleranceById = new Map() } = storage
        const sphereTransfers = new Map()
        const { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances } = MeshShapeTolerances.#buildOwnerToleranceMaps(
            edgeOwnerSamplingInputs,
            settings,
            faces,
            sphereTransfers,
            edgeToleranceById
        )
        MeshShapeTolerances.#buildVertexToleranceMap(faces, edgeToleranceById, endpointTolerances, vertexToleranceById)
        const revolutionWireTolerances = DegenerateMeshingEdge.updateMissingSeamVertexTolerances(
            faces,
            { ...settings, edgeOwnerSamplingInputs, edgeToleranceById, vertexToleranceById },
            vertexToleranceById,
            faceOwnerShapeToleranceById,
            sphereTransfers,
            shapeEdgeToleranceById
        )
        MeshShapeTolerances.#buildFaceShapeToleranceMap(
            faces,
            shapeEdgeToleranceById,
            vertexToleranceById,
            faceOwnerShapeToleranceById,
            faceShapeToleranceById
        )

        return {
            edgeToleranceById,
            vertexToleranceById,
            faceShapeToleranceById,
            ...(revolutionWireTolerances ? { revolutionWireTolerances } : {})
        }
    }

    /**
     * Resolves the face-deflection threshold for a face.
     *
     * @param {object} face Face descriptor.
     * @param {{linearDeflection?: number, faceShapeToleranceById?: Map<number, number>}} settings Meshing settings with tolerance maps.
     * @returns {number} Ordered face deflection.
     */
    static resolveFaceDeflection(face, settings) {
        const linearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9)
        const workingScale = Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1
        // STEP creates analytic faces with linear tolerance in the transferred working unit.
        // Derived geometric gaps are stored here in source units instead.
        const shapeTolerance = Math.max(
            Number(settings?.faceShapeToleranceById?.get?.(face?.id)) || 0,
            BASE_SHAPE_TOLERANCE / workingScale
        )
        return Math.max(linearDeflection, 2 * shapeTolerance)
    }

    /**
     * Builds the owner-derived tolerance maps in one ordered replay pass.
     *
     * Edge tolerance, shared edge shape tolerance, and face-local owner shape tolerance all come from
     * the same owner pcurve measurements. Reusing one measurement per owner keeps the same propagation
     * rules without replaying the expensive B-spline deviation scan for every map.
     *
     * @param {Map<number, object[]>} edgeOwnerSamplingInputs Face-local edge owner records by edge id.
     * @param {{linearDeflection?: number, toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}} settings
     * Shape-level meshing settings.
     * @param {object[]} faces Topological owner faces.
     * @param {Map} sphereTransfers Locally retained sphere pcurves also used to propagate constructed seam tolerance.
     * @param {Map<number, number>} edgeToleranceById Physical edge tolerances to populate.
     * @returns {{shapeEdgeToleranceById: Map<number, number>, faceOwnerShapeToleranceById: Map<number, number>}}
     * Owner-derived tolerance maps.
     * @private
     */
    static #buildOwnerToleranceMaps(edgeOwnerSamplingInputs, settings, faces, sphereTransfers, edgeToleranceById) {
        const shapeEdgeToleranceById = new Map()
        const faceOwnerShapeToleranceById = new Map()
        const endpointTolerances = new Map()
        if (!(edgeOwnerSamplingInputs instanceof Map)) {
            return { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances }
        }

        const facesById = new Map((faces ?? []).map((face) => [face.id, face]))
        // Face repair sets the projection precision once for all edges of a face.
        const settingsByFace = new Map()
        for (const [edgeId, owners] of edgeOwnerSamplingInputs.entries()) {
            for (const owner of owners ?? []) {
                const surface = owner?.surface ?? AnalyticGeometry.describeSurface(owner?.face?.surface?.entity ?? null)
                if (!surface) {
                    continue
                }

                const face = facesById.get(owner.faceId)
                let faceSettings = settingsByFace.get(face)
                if (!faceSettings) {
                    faceSettings = resolveFaceRepairSettings(face, { ...settings, owningFace: face })
                    settingsByFace.set(face, faceSettings)
                }
                const physical = owner.surface?.type === 'sphere' && owner.edge.curveType === 'CIRCLE'
                    ? resolvePhysicalSphericalCircleTolerances(owner, edgeOwnerSamplingInputs, faceSettings, sphereTransfers)
                    : null
                const measured = physical ?? MeshingBoundingGap.resolveCurveOnSurfaceTolerances(
                    owner.edge, surface, faceSettings, owner.surfaceEntityKey ?? null
                )
                // Shape construction can raise the actual edge tolerance when creating a 3D curve.
                // Maximum face tolerance visits that topological edge even when
                // a new evaluation of the edge against an owner surface has zero error.
                const retainedTolerance = Number(owner.edge.healedEdgeTolerance) || 0
                const edgeTolerance = Math.max(measured.edgeTolerance, retainedTolerance)
                const shapeTolerance = Math.max(measured.shapeTolerance, retainedTolerance)
                let endpoints = endpointTolerances.get(edgeId)
                if (physical && !endpoints) {
                    const previous = edgeToleranceById.get(edgeId) ?? 0
                    // Earlier owners may already have raised both endpoints. A split's interior child
                    // contributes to the face maximum, but only incident children raise a source vertex.
                    endpoints = new Map([[owner.edge.startVertexId, previous], [owner.edge.endVertexId, previous]])
                    endpointTolerances.set(edgeId, endpoints)
                }
                if (endpoints) {
                    for (const vertex of [owner.edge.startVertexId, owner.edge.endVertexId]) {
                        updateMaximumMapValue(endpoints, vertex, Math.max(physical?.vertices.get(vertex) ?? edgeTolerance, retainedTolerance))
                    }
                }
                updateMaximumMapValue(edgeToleranceById, edgeId, edgeTolerance)
                updateMaximumMapValue(shapeEdgeToleranceById, edgeId, shapeTolerance)
                updateMaximumMapValue(faceOwnerShapeToleranceById, owner?.faceId, shapeTolerance)
            }
        }

        return { shapeEdgeToleranceById, faceOwnerShapeToleranceById, endpointTolerances }
    }

    /**
     * Propagates edge tolerances to their incident vertices.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, number>} edgeToleranceById Edge tolerances.
     * @param {Map<number, Map<number, number>>} endpointTolerances Original vertices incident to split physical edges.
     * @param {Map<number, number>} vertexToleranceById Physical vertex tolerances to populate.
     * @returns {void}
     * @private
     */
    static #buildVertexToleranceMap(faces, edgeToleranceById, endpointTolerances, vertexToleranceById) {

        for (const face of faces ?? []) {
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    const edgeTolerance = Number(edgeToleranceById.get(edge?.id)) || 0
                    // 3D edge parameter adjustment retains the original vertices even when a closed supporting
                    // curve interval is swapped. Their transfer tolerances remain on the shape
                    // and participate in maximum face tolerance independently of
                    // the curve-on-surface edge tolerance and the shape bounding-box gap.
                    updateMaximumMapValue(vertexToleranceById, edge?.startVertexId, edge?.transferredVertexTolerances?.[0])
                    updateMaximumMapValue(vertexToleranceById, edge?.startVertexId, edge?.vertexTolerances?.[0])
                    updateMaximumMapValue(vertexToleranceById, edge?.endVertexId, edge?.vertexTolerances?.[1])
                    updateMaximumMapValue(vertexToleranceById, edge?.endVertexId, edge?.transferredVertexTolerances?.[1])
                    if (edgeTolerance > 0) {
                        const endpoints = endpointTolerances.get(edge.id)
                        updateMaximumMapValue(vertexToleranceById, edge.startVertexId, endpoints?.get(edge.startVertexId) ?? edgeTolerance)
                        updateMaximumMapValue(vertexToleranceById, edge.endVertexId, endpoints?.get(edge.endVertexId) ?? edgeTolerance)
                    }
                }
            }
        }
    }

    /**
     * Resolves the maximum shape tolerance visible from each face.
     *
     * @param {object[]} faces Topology faces in the active shape scope.
     * @param {Map<number, number>} edgeToleranceById Edge tolerances.
     * @param {Map<number, Map<number, number>>} endpointTolerances Original vertices incident to split physical edges.
     * @param {Map<number, number>} vertexToleranceById Vertex tolerances.
     * @param {Map<number, number>} faceOwnerShapeToleranceById Face-local owner shape tolerances.
     * @param {Map<number, number>} faceShapeToleranceById Physical face tolerances to populate.
     * @returns {void}
     * @private
     */
    static #buildFaceShapeToleranceMap(faces, edgeToleranceById, vertexToleranceById, faceOwnerShapeToleranceById, faceShapeToleranceById) {

        for (const face of faces ?? []) {
            let faceTolerance = Math.max(BASE_SHAPE_TOLERANCE, Number(faceOwnerShapeToleranceById?.get?.(face?.id)) || 0)
            for (const bound of face?.bounds ?? []) {
                for (const edge of bound?.edges ?? []) {
                    faceTolerance = Math.max(
                        faceTolerance,
                        Number(edgeToleranceById.get(edge?.id)) || 0,
                        Number(vertexToleranceById.get(edge?.startVertexId)) || 0,
                        Number(vertexToleranceById.get(edge?.endVertexId)) || 0
                    )
                }
            }

            if (Number.isFinite(face?.id)) {
                faceShapeToleranceById.set(face.id, faceTolerance)
            }
        }
    }
}

const BASE_SHAPE_TOLERANCE = 1e-7

/**
 * Updates a numeric map entry when the new value is larger.
 *
 * @param {Map<number, number>} map Numeric map.
 * @param {number|null} key Candidate key.
 * @param {number} value Candidate value.
 * @returns {void}
 * @private
 */
function updateMaximumMapValue(map, key, value) {
    if (!Number.isFinite(key) || !Number.isFinite(value) || value <= 0) {
        return
    }

    if (value > (map.get(key) ?? 0)) {
        map.set(key, value)
    }
}
