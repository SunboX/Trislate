import { PlanarMesher } from '../../planar-mesher.mjs'
// Loading this dependency preserves initialization of the B-spline pcurve samplers.
import '../../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { ReplayInteriorInsertion } from './interior-insertion.mjs'
import { ReplayBoundaryTriangles, resolveDelaunayInsertionOrder } from './boundary-triangles.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from './triangle-cleanup.mjs'

/** Samples structured B-spline boundaries and prepares their triangulation. */
export class StructuredBsplinePolygon {
    // Source-unit scale pair handed to WorkingUv.read by scaleUvToGeometryBasis; rewritten before every read.
    static #sourceScale = [1, 1]

    /**
     * Reports whether one UV point lies on the sampled polygon boundary.
     *
     * @param {number[]} point Query UV point.
     * @param {number[][]} polygon Boundary UV polygon.
     * @returns {boolean} `true` when the point lies on one polygon edge.
     * @internal
     */
    static pointOnPolygonBoundary2D(point, polygon) {
        // Edges run from each node to the next, the last one closing the loop at node zero. The next index wraps by
        // comparison instead of a remainder per edge; the edges and their order are unchanged.
        const count = polygon.length
        for (let index = 0; index < count; index += 1) {
            const next = index + 1 === count ? 0 : index + 1
            if (PlanarGeometry.pointOnSegment2D(point, polygon[index], polygon[next])) {
                return true
            }
        }

        return false
    }

    /**
     * Triangulates one structured capacitor-cap polygon while inserting a fixed number of interior UV nodes.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV points to insert.
     * @returns {{positions: number[][], indices: number[]}} UV vertices plus triangle indices.
     * @internal
     */
    static triangulate(boundaryUvs, interiorUvs) {
        const positions = boundaryUvs.map((uv) => uv.slice())
        const baseIndices = PlanarMesher.triangulate(boundaryUvs.map((uv) => [uv[0], uv[1], 0])).indices
        if (baseIndices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const triangles = []
        for (let index = 0; index < baseIndices.length; index += 3) {
            triangles.push([baseIndices[index], baseIndices[index + 1], baseIndices[index + 2]])
        }

        for (const uv of interiorUvs) {
            let triangleIndex = -1
            for (let index = 0; index < triangles.length; index += 1) {
                const [firstIndex, secondIndex, thirdIndex] = triangles[index]
                if (DelaunayTriangles.pointInsideTriangle2D(uv, positions[firstIndex], positions[secondIndex], positions[thirdIndex])) {
                    triangleIndex = index
                    break
                }
            }

            if (triangleIndex === -1) {
                continue
            }

            const [firstIndex, secondIndex, thirdIndex] = triangles[triangleIndex]
            const pointIndex = positions.length
            positions.push(uv.slice())
            triangles.splice(
                triangleIndex,
                1,
                [firstIndex, secondIndex, pointIndex],
                [secondIndex, thirdIndex, pointIndex],
                [thirdIndex, firstIndex, pointIndex]
            )
        }

        return {
            positions,
            indices: triangles.flat()
        }
    }

    /**
     * Triangulates one simple trim polygon through a constrained Delaunay UV tessellation.
     *
     * Insert boundary and interior nodes incrementally. In `replay` mode, preserve
     * the node order, auxiliary triangulation and link recovery sequence.
     * The `filtered` mode performs a separate constrained triangulation.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV points to insert.
     * @param {{boundaryInsertionOrder?: 'source'|'sum'|number[], interiorInsertionOrder?: 'source'|'sum'|number[], constraintMode?: 'filtered'|'lawson'|'replay', boundaryBaseMode?: 'filtered'|'ordered_polygon'|'classifier_replay', boundaryBaseUvs?: number[][], geometryScale?: {rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}, constraintEdges?: number[][], constraintBoundaryEdges?: number[][], collectReplayOutcomes?: boolean, collectReplayDetails?: boolean, applyReplayFrontierAdjust?: boolean, computedCircleSelection?: boolean, restoreMissingBoundaryConstraints?: boolean}} [options={}] Insertion-order hints.
     * @returns {{positions: number[][], indices: number[], triangleOrders?: number[], replayOutcomes?: {pointIndex: number, uv: number[], outcome: string}[]}} UV vertices plus triangle indices.
     * @internal
     */
    static triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, options = {}) {
        const positions = [...boundaryUvs.map(WorkingUv.clone), ...interiorUvs.map(WorkingUv.clone)]
        if (positions.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        if (options?.constraintMode === 'replay') {
            return ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundaryUvs, interiorUvs, positions, options)
        }

        if (options?.constraintMode === 'lawson') {
            return ReplayBoundaryTriangles.triangulateLawsonConstrainedPolygon(boundaryUvs, interiorUvs, positions, options)
        }

        const geometryPositions = StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        const allPoints = [...geometryPositions]
        const uValues = geometryPositions.map((uv) => uv[0])
        const vValues = geometryPositions.map((uv) => uv[1])
        const uMin = Math.min(...uValues)
        const uMax = Math.max(...uValues)
        const vMin = Math.min(...vValues)
        const vMax = Math.max(...vValues)
        const delta = Math.max(uMax - uMin, vMax - vMin, 1) * 20
        const midU = (uMin + uMax) / 2
        const midV = (vMin + vMax) / 2
        const firstSuperIndex = allPoints.length
        allPoints.push([midU - delta, midV - delta], [midU, midV + delta], [midU + delta, midV - delta])

        let triangles = [[firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2]]
        let triangleOrders = [0]
        let nextTriangleOrder = 1
        const boundaryInsertionOrder = resolveDelaunayInsertionOrder(
            geometryPositions.slice(0, boundaryUvs.length),
            0,
            options?.boundaryInsertionOrder
        )
        const interiorInsertionOrder = resolveDelaunayInsertionOrder(
            geometryPositions.slice(boundaryUvs.length),
            boundaryUvs.length,
            options?.interiorInsertionOrder
        )

        for (const pointIndex of boundaryInsertionOrder) {
            const insertedTriangulation = DelaunayTriangles.insertPointWithOrder(
                allPoints,
                triangles,
                triangleOrders,
                pointIndex,
                nextTriangleOrder,
                options?.computedCircleSelection === true
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }

        for (const pointIndex of interiorInsertionOrder) {
            const insertedTriangulation = DelaunayTriangles.insertPointWithOrder(
                allPoints,
                triangles,
                triangleOrders,
                pointIndex,
                nextTriangleOrder,
                options?.computedCircleSelection === true
            )
            triangles = insertedTriangulation.triangles
            triangleOrders = insertedTriangulation.triangleOrders
            nextTriangleOrder = insertedTriangulation.nextTriangleOrder
        }

        const geometryBoundaryUvs = geometryPositions.slice(0, boundaryUvs.length)
        const filteredTriangles = triangles.filter((triangle) => {
            if (triangle.some((index) => index >= positions.length)) {
                return false
            }

            const first = geometryPositions[triangle[0]]
            const second = geometryPositions[triangle[1]]
            const third = geometryPositions[triangle[2]]
            const area = Math.abs(PlanarGeometry.signedTriangleArea2D(first, second, third))
            if (area <= 1e-12) {
                return false
            }

            const centroid = [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3]
            return (
                PlanarGeometry.pointInsidePolygon(centroid, geometryBoundaryUvs) ||
                StructuredBsplinePolygon.pointOnPolygonBoundary2D(centroid, geometryBoundaryUvs)
            )
        })
        const filteredTriangleOrders = triangleOrders.filter((unusedOrder, triangleIndex) =>
            filteredTriangles.includes(triangles[triangleIndex])
        )
        const constrainedTriangles =
            options?.restoreMissingBoundaryConstraints === false
                ? filteredTriangles.map((triangle) => triangle.slice())
                : StructuredBsplinePolygon.restoreMissingBoundaryConstraintTriangles(
                      filteredTriangles,
                      boundaryUvs.length,
                      positions.length
                  )
        while (filteredTriangleOrders.length < constrainedTriangles.length) {
            filteredTriangleOrders.push(nextTriangleOrder)
            nextTriangleOrder += 1
        }

        return {
            positions,
            indices: constrainedTriangles.flat(),
            triangleOrders: filteredTriangleOrders
        }
    }

    /**
     * Restores constrained boundary edges replaced by one unique two-edge frontier path.
     *
     * At a periodic surface singularity, a required trim edge can join two UV coordinates that map to
     * the same 3D pole. The unconstrained Delaunay filter can remove the closing triangle and expose its
     * other two edges as frontier links. The solver retains that degenerate constraint triangle. Reattaching
     * it preserves every ordered boundary edge without relying on a surface type or model identity.
     *
     * @param {number[][]} triangles Filtered triangle triplets.
     * @param {number} boundaryPointCount Number of ordered boundary vertices.
     * @param {number} pointCount Total triangulation vertex count.
     * @returns {number[][]} Triangle triplets with uniquely recoverable boundary closures appended.
     */
    static restoreMissingBoundaryConstraintTriangles(triangles, boundaryPointCount, pointCount) {
        const restored = (triangles ?? []).map((triangle) => triangle.slice())
        if (boundaryPointCount < 3 || pointCount < boundaryPointCount) {
            return restored
        }

        const edgeUseCounts = StructuredBsplinePolygon.#buildTriangleEdgeUseCounts(restored)
        for (let firstIndex = 0; firstIndex < boundaryPointCount; firstIndex += 1) {
            const secondIndex = (firstIndex + 1) % boundaryPointCount
            const boundaryKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
            if ((edgeUseCounts.get(boundaryKey) ?? 0) !== 0) {
                continue
            }

            const bridgeCandidates = []
            for (let bridgeIndex = 0; bridgeIndex < pointCount; bridgeIndex += 1) {
                if (bridgeIndex === firstIndex || bridgeIndex === secondIndex) {
                    continue
                }
                if (
                    edgeUseCounts.get(BoundaryConstraintEdges.edgeKey(firstIndex, bridgeIndex)) === 1 &&
                    edgeUseCounts.get(BoundaryConstraintEdges.edgeKey(bridgeIndex, secondIndex)) === 1
                ) {
                    bridgeCandidates.push(bridgeIndex)
                }
            }
            if (bridgeCandidates.length !== 1) {
                continue
            }

            const triangle = [firstIndex, secondIndex, bridgeCandidates[0]]
            restored.push(triangle)
            StructuredBsplinePolygon.#incrementTriangleEdgeUseCounts(edgeUseCounts, triangle)
        }
        return restored
    }

    /**
     * Scales one UV point into the ordered face basis used by the range splitters.
     *
     * @param {number[]} uv Raw surface UV coordinate.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleU?: number, sourceScaleV?: number}|null|undefined} geometryScale Optional face-basis scale.
     * @returns {number[]} Raw UV when no valid scale is available, otherwise the scaled face-basis point.
     * @internal
     */
    static scaleUvToGeometryBasis(uv, geometryScale) {
        const deltaU = Number(geometryScale?.deltaU)
        const deltaV = Number(geometryScale?.deltaV)
        const rangeUStart = Number(geometryScale?.rangeU?.[0])
        const rangeVStart = Number(geometryScale?.rangeV?.[0])
        const sourceScaleU = Number.isFinite(Number(geometryScale?.sourceScaleU)) ? Number(geometryScale.sourceScaleU) : 1
        const sourceScaleV = Number.isFinite(Number(geometryScale?.sourceScaleV)) ? Number(geometryScale.sourceScaleV) : 1
        if (
            !Number.isFinite(deltaU) ||
            !Number.isFinite(deltaV) ||
            !Number.isFinite(rangeUStart) ||
            !Number.isFinite(rangeVStart) ||
            Math.abs(deltaU) <= 1e-12 ||
            Math.abs(deltaV) <= 1e-12
        ) {
            return uv
        }

        // The solver transfers parameters into working units before subtracting the range minimum. Preserve
        // that operation order because multiplying by a unit scale is not bit-equivalent to dividing
        // the original parameter by the scale's reciprocal.
        // WorkingUv.read only compares the scale pair, so one reusable pair replaces a literal per point.
        const scale = StructuredBsplinePolygon.#sourceScale
        scale[0] = sourceScaleU
        scale[1] = sourceScaleV
        const working = WorkingUv.read(uv, scale)
        const workingU = working ? working[0] : uv[0] * sourceScaleU
        const workingV = working ? working[1] : uv[1] * sourceScaleV
        const workingUMin = geometryScale?.domainBoundsU?.[0] ?? rangeUStart * sourceScaleU
        const workingVMin = geometryScale?.domainBoundsV?.[0] ?? rangeVStart * sourceScaleV
        return [(workingU - workingUMin) / deltaU, (workingV - workingVMin) / deltaV]
    }

    /**
     * Resolves the geometry positions used for ordered triangulation decisions.
     *
     * Scale coordinates by the active face range before testing constrained
     * insertions. The torus and deflection-control passes both use this space
     * to decide which triangles belong to the cavity. Keep the unscaled UVs
     * for the exported triangulation.
     *
     * @param {number[][]} positions Raw UV position list.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleU?: number, sourceScaleV?: number}|null|undefined} geometryScale Optional face-basis scale.
     * @returns {number[][]} Geometry positions used by the triangulation predicates.
     * @internal
     */
    static resolveTriangulationGeometryPositions(positions, geometryScale) {
        const firstScaled = StructuredBsplinePolygon.scaleUvToGeometryBasis(positions[0] ?? [0, 0], geometryScale)
        if (firstScaled === positions[0]) {
            return positions
        }

        return positions.map((uv) => StructuredBsplinePolygon.scaleUvToGeometryBasis(uv, geometryScale))
    }

    /**
     * Counts unordered triangle-edge uses.
     *
     * @param {number[][]} triangles Triangle triplets.
     * @returns {Map<string, number>} Edge-use count by canonical key.
     * @private
     */
    static #buildTriangleEdgeUseCounts(triangles) {
        const edgeUseCounts = new Map()
        for (const triangle of triangles) {
            StructuredBsplinePolygon.#incrementTriangleEdgeUseCounts(edgeUseCounts, triangle)
        }
        return edgeUseCounts
    }

    /**
     * Adds one triangle's three edge uses to a count map.
     *
     * @param {Map<string, number>} edgeUseCounts Mutable edge-use counts.
     * @param {number[]} triangle Triangle vertex indices.
     * @returns {void}
     * @private
     */
    static #incrementTriangleEdgeUseCounts(edgeUseCounts, triangle) {
        for (const [firstIndex, secondIndex] of [
            [triangle[0], triangle[1]],
            [triangle[1], triangle[2]],
            [triangle[2], triangle[0]]
        ]) {
            const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
            edgeUseCounts.set(key, (edgeUseCounts.get(key) ?? 0) + 1)
        }
    }
}
