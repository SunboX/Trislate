import { ReplayBoundaryTriangles } from '../bspline/polygons/boundary-triangles.mjs'
import { PlanarMesher } from '../planar-mesher.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { PlanarConstraintRecovery } from './constraint-recovery.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { PlanarGeometry } from './geometry-utils.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon, resolveDelaunayInsertionOrder } from '../bspline/polygons/sample.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Applies the constrained boundary Delaunay pass for a planar multi-loop domain.
 *
 * All retained classifier nodes participate in one Watson insertion batch. Each loop segment is
 * seeded as a frontier link before insertion, then processed while the auxiliary super triangle is
 * still live. Domain classification remains the caller's responsibility.
 *
 * @param {number[][]} boundaryUvs Unique boundary UV nodes in classifier insertion order.
 * @param {number[][]} positions Complete UV node list.
 * @param {number[][]} loopIndexChains Closed boundary chains into `boundaryUvs`.
 * @param {{constraintEdges?: number[][], geometryScale?: object|null}} [options={}] Replay options.
 * @returns {number[][]|null} Replay triangle triplets, or `null` when interior nodes require a separate insertion pass.
 */
function buildPlanarHoledReplayTriangles(boundaryUvs, positions, loopIndexChains, options = {}) {
    if (positions.length !== boundaryUvs.length) {
        return null
    }

    const constraintEdges = options?.constraintEdges ?? buildPlanarLoopConstraintEdges(loopIndexChains)
    const replay = ReplayBoundaryTriangles.buildBaseTriangulation(boundaryUvs, positions, {
        boundaryInsertionOrder: 'sum',
        constraintEdges,
        ...(options?.geometryScale ? { geometryScale: options.geometryScale } : {})
    })
    return replay.triangles
}

/**
 * Flattens closed loop chains into the frontier-link allocation order supplied by the classifier.
 *
 * @param {number[][]} loopIndexChains Boundary node-index chains.
 * @returns {number[][]} Oriented frontier node pairs.
 * @private
 */
function buildPlanarLoopConstraintEdges(loopIndexChains) {
    const edges = []
    for (const loop of loopIndexChains) {
        for (let index = 0; index < loop.length; index += 1) {
            const firstIndex = loop[index]
            const secondIndex = loop[(index + 1) % loop.length]
            if (firstIndex !== secondIndex) {
                edges.push([firstIndex, secondIndex])
            }
        }
    }
    return edges
}

/** Triangulates planar loops, including holes and recovered frontier segments. */
export class PlanarDelaunay {
    /**
     * Triangulates one holed planar domain through ordered boundary-node Delaunay insertion.
     *
     * The mesher inserts all classifier-wire nodes into one Delaunay mesh and then keeps triangles whose
     * centers lie in the face domain. This avoids the synthetic bridge edges used by ear clipping,
     * which can force visibly different diagonals around dense circular holes.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Counter-clockwise outer loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Clockwise inner loops.
     * @param {{constrainedLoopIndexes?: number[]|Set<number>, constraintEdges?: number[][], geometryScale?: object, interiorSamples?: {position: number[], uv: number[]}[], replayBoundaryFrontier?: boolean, traceFaceId?: number|null}} [options] Frontier constraint options.
     * @returns {{positions: number[][], indices: number[], touchingLoopCount?: number}} Holed-domain triangulation.
     */
    static triangulateWithHoles(outerLoop, innerLoops, options = {}) {
        if ((outerLoop?.length ?? 0) < 3 || (innerLoops?.length ?? 0) === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const loopSamples = [outerLoop, ...innerLoops]
        const boundarySamples = PlanarDelaunay.#collectUniquePlanarLoopSamples(loopSamples)
        const samples = PlanarDelaunay.#appendUniquePlanarInteriorSamples(boundarySamples, options?.interiorSamples ?? [])
        if (samples.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const loopIndexChains = PlanarDelaunay.#buildPlanarLoopIndexChains(loopSamples, boundarySamples)
        const uvPositions = samples.map((sample) => WorkingUv.clone(sample.uv))
        const geometryPositions = PlanarDelaunay.#resolveHoledDelaunayGeometryPositions(uvPositions, options?.geometryScale)
        let triangles = options?.replayBoundaryFrontier
            ? buildPlanarHoledReplayTriangles(
                  boundarySamples.map((sample) => sample.uv),
                  uvPositions,
                  loopIndexChains,
                  options
              )
            : null
        if (!triangles) {
            const allPoints = geometryPositions.map((uv) => uv.slice())
            const firstSuperIndex = PlanarDelaunay.#appendPlanarSuperTriangle(allPoints)
            triangles = [[firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2]]

            for (const pointIndex of resolveDelaunayInsertionOrder(geometryPositions, 0, 'sum')) {
                triangles = DelaunayTriangles.insertPoint(allPoints, triangles, pointIndex)
            }

            triangles = PlanarConstraintRecovery.enforceLoopEdges(geometryPositions, triangles, loopIndexChains, options?.constrainedLoopIndexes)
        }

        const outerPolygon = outerLoop.map((sample) => sample.uv)
        const innerPolygons = innerLoops.map((loop) => loop.map((sample) => sample.uv))
        let indices = []
        for (const triangle of triangles) {
            if (triangle.some((index) => index >= samples.length) || PlanarDelaunay.#planarTriangleArea(geometryPositions, triangle) <= 1e-12) {
                continue
            }

            const centroid = PlanarDelaunay.#triangleCentroid(uvPositions, triangle)
            if (PlanarDelaunay.#pointInHoledPlanarDomain(centroid, outerPolygon, innerPolygons)) {
                PlanarDelaunay.#appendPositiveUvTriangle(indices, uvPositions, triangle)
            }
        }
        indices = PlanarDelaunay.#restoreMissingPlanarDomainFrontierStrips(indices, uvPositions, loopIndexChains, outerPolygon, innerPolygons)

        if (globalThis.process?.env?.TRACE_CAD_PLANAR_HOLED_DELAUNAY === '1') {
            console.error(
                'TRACE_PLANAR_HOLED_DELAUNAY',
                JSON.stringify({
                    faceId: options?.traceFaceId ?? null,
                    boundaryUvs: boundarySamples.map((sample) => sample.uv),
                    geometryPositions,
                    loopIndexChains,
                    constraintEdges: options?.constraintEdges ?? null,
                    geometryScale: options?.geometryScale ?? null,
                    triangles,
                    indices
                })
            )
        }

        if (indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return {
            positions: samples.map((sample) => sample.position),
            indices,
            touchingLoopCount: 0
        }
    }

    /**
     * Triangulates one simple planar loop through ordered Delaunay insertion.
     *
     * @param {{position: number[], uv: number[]}[]} loopSamples Counter-clockwise planar loop.
     * @param {{constrainLoop?: boolean, geometryScale?: object, interiorSamples?: {position: number[], uv: number[]}[]}} [options] Delaunay insertion options.
     * @returns {{positions: number[][], indices: number[]}} Loop triangulation.
     */
    static triangulateLoop(loopSamples, options = {}) {
        if ((loopSamples?.length ?? 0) < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const boundarySamples = PlanarDelaunay.#collectUniquePlanarLoopSamples([loopSamples])
        const samples = PlanarDelaunay.#appendUniquePlanarInteriorSamples(boundarySamples, options?.interiorSamples ?? [])
        const uvPositions = samples.map((sample) => WorkingUv.clone(sample.uv))
        const geometryPositions = PlanarDelaunay.#resolveHoledDelaunayGeometryPositions(uvPositions, options?.geometryScale)
        const allPoints = geometryPositions.map((uv) => uv.slice())
        const firstSuperIndex = PlanarDelaunay.#appendPlanarSuperTriangle(allPoints)
        let triangles = [[firstSuperIndex, firstSuperIndex + 1, firstSuperIndex + 2]]

        for (const pointIndex of resolveDelaunayInsertionOrder(geometryPositions, 0, 'sum')) {
            triangles = DelaunayTriangles.insertPoint(allPoints, triangles, pointIndex)
        }

        if (options?.constrainLoop === true) {
            triangles = PlanarConstraintRecovery.enforceLoopEdges(
                geometryPositions,
                triangles,
                PlanarDelaunay.#buildPlanarLoopIndexChains([loopSamples], boundarySamples),
                [0]
            )
        }

        const polygon = loopSamples.map((sample) => sample.uv)
        const indices = []
        for (const triangle of triangles) {
            if (triangle.some((index) => index >= samples.length) || PlanarDelaunay.#planarTriangleArea(geometryPositions, triangle) <= 1e-12) {
                continue
            }

            const centroid = PlanarDelaunay.#triangleCentroid(uvPositions, triangle)
            if (PlanarGeometry.pointInsidePolygon(centroid, polygon) || PlanarDelaunay.#pointOnPolygonBoundary(centroid, polygon)) {
                PlanarDelaunay.#appendPositiveUvTriangle(indices, uvPositions, triangle)
            }
        }

        return indices.length > 0
            ? {
                  positions: samples.map((sample) => sample.position),
                  indices
              }
            : PlanarGeometry.createEmptySample()
    }

    /**
     * Restores domain strips left outside the incremental Delaunay hull.
     *
     * The mesher adjusts the frontier after classifier filtering. In nearly collinear layouts, the initial
     * Delaunay hull can run through inner-wire tangent points instead of retaining a long outer
     * classifier edge. The missing region is bounded by that requested edge and the shorter path along
     * the current mesh frontier; triangulating this gap restores the face domain without adding nodes.
     *
     * @param {number[]} indices Filtered triangle indices.
     * @param {number[][]} positions Planar UV positions.
     * @param {number[][]} loopIndexChains Classifier-loop position indexes.
     * @param {number[][]} outerPolygon Outer classifier polygon.
     * @param {number[][][]} innerPolygons Inner classifier polygons.
     * @returns {number[]} Triangle indices with missing frontier strips restored.
     * @private
     */
    static #restoreMissingPlanarDomainFrontierStrips(indices, positions, loopIndexChains, outerPolygon, innerPolygons) {
        const restored = indices.slice()
        for (const loop of loopIndexChains) {
            for (let edgeIndex = 0; edgeIndex < loop.length; edgeIndex += 1) {
                const firstIndex = loop[edgeIndex]
                const secondIndex = loop[(edgeIndex + 1) % loop.length]
                const edgeUseCounts = PlanarDelaunay.#buildPlanarTriangleEdgeUseCounts(restored)
                if ((edgeUseCounts.get(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)) ?? 0) > 0) {
                    continue
                }

                const frontierPath = PlanarDelaunay.#resolveShortestPlanarFrontierPath(
                    positions,
                    edgeUseCounts,
                    firstIndex,
                    secondIndex
                )
                if (frontierPath.length < 3) {
                    continue
                }

                const gapTriangulation = PlanarMesher.triangulate(
                    frontierPath.map((positionIndex) => [positions[positionIndex][0], positions[positionIndex][1], 0])
                ).indices
                const tracedGapTriangles = []
                for (let triangleIndex = 0; triangleIndex < gapTriangulation.length; triangleIndex += 3) {
                    const triangle = [
                        frontierPath[gapTriangulation[triangleIndex]],
                        frontierPath[gapTriangulation[triangleIndex + 1]],
                        frontierPath[gapTriangulation[triangleIndex + 2]]
                    ]
                    if (PlanarDelaunay.#planarTriangleArea(positions, triangle) <= 1e-12) {
                        continue
                    }
                    const centroid = PlanarDelaunay.#triangleCentroid(positions, triangle)
                    const insideDomain = PlanarDelaunay.#pointInHoledPlanarDomain(centroid, outerPolygon, innerPolygons)
                    tracedGapTriangles.push({ triangle, centroid, insideDomain })
                    if (!insideDomain) {
                        continue
                    }
                    PlanarDelaunay.#appendPositiveUvTriangle(restored, positions, triangle)
                }
                if (globalThis.process?.env?.TRACE_CAD_PLANAR_HOLED_DELAUNAY === '1') {
                    console.error(
                        'TRACE_PLANAR_FRONTIER_STRIP',
                        JSON.stringify({ firstIndex, secondIndex, frontierPath, gapTriangulation, triangles: tracedGapTriangles })
                    )
                }
            }
        }
        return restored
    }

    /**
     * Counts triangle-edge uses in one planar mesh.
     *
     * @param {number[]} indices Flat triangle indices.
     * @returns {Map<string, number>} Edge-use counts.
     * @private
     */
    static #buildPlanarTriangleEdgeUseCounts(indices) {
        const edgeUseCounts = new Map()
        for (let index = 0; index < indices.length; index += 3) {
            for (const [firstIndex, secondIndex] of [
                [indices[index], indices[index + 1]],
                [indices[index + 1], indices[index + 2]],
                [indices[index + 2], indices[index]]
            ]) {
                const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                edgeUseCounts.set(key, (edgeUseCounts.get(key) ?? 0) + 1)
            }
        }
        return edgeUseCounts
    }

    /**
     * Finds the shortest current boundary path between the endpoints of a missing classifier edge.
     *
     * @param {number[][]} positions Planar UV positions.
     * @param {Map<string, number>} edgeUseCounts Triangle-edge use counts.
     * @param {number} firstIndex Missing-edge start index.
     * @param {number} secondIndex Missing-edge end index.
     * @returns {number[]} Frontier position indexes from start to end.
     * @private
     */
    static #resolveShortestPlanarFrontierPath(positions, edgeUseCounts, firstIndex, secondIndex) {
        const adjacency = new Map()
        for (const [key, useCount] of edgeUseCounts) {
            if (useCount !== 1) {
                continue
            }
            const [first, second] = key.split(',').map(Number)
            if (!adjacency.has(first)) {
                adjacency.set(first, [])
            }
            if (!adjacency.has(second)) {
                adjacency.set(second, [])
            }
            adjacency.get(first).push(second)
            adjacency.get(second).push(first)
        }

        const distances = new Map([[firstIndex, 0]])
        const previous = new Map()
        const pending = new Set(adjacency.keys())
        while (pending.size > 0) {
            let currentIndex = null
            let currentDistance = Number.POSITIVE_INFINITY
            for (const candidateIndex of pending) {
                const candidateDistance = distances.get(candidateIndex) ?? Number.POSITIVE_INFINITY
                if (candidateDistance < currentDistance) {
                    currentIndex = candidateIndex
                    currentDistance = candidateDistance
                }
            }
            if (currentIndex === null || !Number.isFinite(currentDistance)) {
                break
            }
            pending.delete(currentIndex)
            if (currentIndex === secondIndex) {
                break
            }

            for (const neighborIndex of adjacency.get(currentIndex) ?? []) {
                if (!pending.has(neighborIndex)) {
                    continue
                }
                const distance = currentDistance + Math.hypot(
                    positions[currentIndex][0] - positions[neighborIndex][0],
                    positions[currentIndex][1] - positions[neighborIndex][1]
                )
                if (distance < (distances.get(neighborIndex) ?? Number.POSITIVE_INFINITY)) {
                    distances.set(neighborIndex, distance)
                    previous.set(neighborIndex, currentIndex)
                }
            }
        }
        if (!distances.has(secondIndex)) {
            return []
        }

        const path = [secondIndex]
        while (path.at(-1) !== firstIndex) {
            const priorIndex = previous.get(path.at(-1))
            if (priorIndex == null || path.includes(priorIndex)) {
                return []
            }
            path.push(priorIndex)
        }
        return path.reverse()
    }

    /**
     * Appends interior Delaunay samples after boundary samples while preserving boundary indexes.
     *
     * @param {{position: number[], uv: number[]}[]} boundarySamples Unique boundary samples.
     * @param {{position: number[], uv: number[]}[]} interiorSamples Candidate interior samples.
     * @returns {{position: number[], uv: number[]}[]} Combined samples.
     * @private
     */
    static #appendUniquePlanarInteriorSamples(boundarySamples, interiorSamples) {
        const samples = boundarySamples.slice()
        const keys = new Set(boundarySamples.map((sample) => PlanarDelaunay.#planarSampleKey(sample.uv)))

        for (const sample of interiorSamples ?? []) {
            if (!Array.isArray(sample?.uv) || sample.uv.length < 2 || !Array.isArray(sample?.position)) {
                continue
            }

            const key = PlanarDelaunay.#planarSampleKey(sample.uv)
            if (keys.has(key)) {
                continue
            }

            keys.add(key)
            samples.push({
                position: sample.position.slice(),
                uv: WorkingUv.clone(sample.uv)
            })
        }

        return samples
    }

    /**
     * Builds per-loop sample index chains after global duplicate removal.
     *
     * @param {Array<{position: number[], uv: number[]}[]>} loops Planar boundary loops.
     * @param {{position: number[], uv: number[]}[]} samples Unique planar samples.
     * @returns {number[][]} Loop-local sample indexes into `samples`.
     * @private
     */
    static #buildPlanarLoopIndexChains(loops, samples) {
        const indexByKey = new Map(samples.map((sample, index) => [PlanarDelaunay.#planarSampleKey(sample.uv), index]))
        return loops.map((loop) => {
            const indexes = []
            for (const sample of loop ?? []) {
                const sampleIndex = indexByKey.get(PlanarDelaunay.#planarSampleKey(sample?.uv))
                if (sampleIndex == null || indexes.at(-1) === sampleIndex) {
                    continue
                }

                indexes.push(sampleIndex)
            }

            if (indexes.length > 1 && indexes[0] === indexes.at(-1)) {
                indexes.pop()
            }
            return indexes
        })
    }

    /**
     * Scales UV points into an ordered triangulation basis when requested.
     *
     * @param {number[][]} positions Raw UV coordinates.
     * @param {{rangeU?: number[], rangeV?: number[], deltaU?: number, deltaV?: number}|null|undefined} geometryScale Optional face-basis scale.
     * @returns {number[][]} Geometry coordinates used for Delaunay predicates.
     * @private
     */
    static #resolveHoledDelaunayGeometryPositions(positions, geometryScale) {
        return StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, geometryScale)
    }

    /**
     * Collects unique planar samples while preserving classifier-wire insertion order.
     *
     * @param {Array<{position: number[], uv: number[]}[]>} loops Planar boundary loops.
     * @returns {{position: number[], uv: number[]}[]} Unique samples.
     * @private
     */
    static #collectUniquePlanarLoopSamples(loops) {
        const samples = []
        const seenKeys = new Set()
        for (const loop of loops) {
            for (const sample of loop ?? []) {
                const key = PlanarDelaunay.#planarSampleKey(sample?.uv)
                if (!key || seenKeys.has(key)) {
                    continue
                }

                samples.push({
                    position: sample.position.slice(),
                    uv: WorkingUv.clone(sample.uv)
                })
                seenKeys.add(key)
            }
        }
        return samples
    }

    /**
     * Appends a large super triangle around the planar UV node set.
     *
     * @param {number[][]} allPoints Mutable UV point list.
     * @returns {number} Index of the first super-triangle point.
     * @private
     */
    static #appendPlanarSuperTriangle(allPoints) {
        const uValues = allPoints.map((uv) => uv[0])
        const vValues = allPoints.map((uv) => uv[1])
        const uMin = LongLists.minimum(uValues)
        const uMax = LongLists.maximum(uValues)
        const vMin = LongLists.minimum(vValues)
        const vMax = LongLists.maximum(vValues)
        const delta = Math.max(uMax - uMin, vMax - vMin, 1) * 20
        const midU = (uMin + uMax) / 2
        const midV = (vMin + vMax) / 2
        const firstSuperIndex = allPoints.length
        allPoints.push([midU - delta, midV - delta], [midU, midV + delta], [midU + delta, midV - delta])
        return firstSuperIndex
    }

    /**
     * Reports whether one point lies inside the outer loop and outside all holes.
     *
     * @param {number[]} point Candidate UV point.
     * @param {number[][]} outerPolygon Outer polygon UVs.
     * @param {number[][][]} innerPolygons Inner polygon UVs.
     * @returns {boolean} Whether the point is in the material domain.
     * @private
     */
    static #pointInHoledPlanarDomain(point, outerPolygon, innerPolygons) {
        if (!PlanarGeometry.pointInsidePolygon(point, outerPolygon) && !PlanarDelaunay.#pointOnPolygonBoundary(point, outerPolygon)) {
            return false
        }

        return innerPolygons.every((polygon) => !PlanarGeometry.pointInsidePolygon(point, polygon) || PlanarDelaunay.#pointOnPolygonBoundary(point, polygon))
    }

    /**
     * Computes one triangle centroid in UV space.
     *
     * @param {number[][]} positions UV positions.
     * @param {number[]} triangle Triangle vertex indexes.
     * @returns {number[]} Centroid UV.
     * @private
     */
    static #triangleCentroid(positions, triangle) {
        const first = positions[triangle[0]]
        const second = positions[triangle[1]]
        const third = positions[triangle[2]]
        return [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3]
    }

    /**
     * Computes one absolute UV triangle area.
     *
     * @param {number[][]} positions UV positions.
     * @param {number[]} triangle Triangle vertex indexes.
     * @returns {number} Absolute 2D area.
     * @private
     */
    static #planarTriangleArea(positions, triangle) {
        const first = positions[triangle[0]]
        const second = positions[triangle[1]]
        const third = positions[triangle[2]]
        return Math.abs((second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])) * 0.5
    }

    /**
     * Appends one triangle with positive UV orientation.
     *
     * @param {number[]} indices Output triangle index buffer.
     * @param {number[][]} positions UV positions.
     * @param {number[]} triangle Triangle vertex indexes.
     * @returns {void}
     * @private
     */
    static #appendPositiveUvTriangle(indices, positions, triangle) {
        const first = positions[triangle[0]]
        const second = positions[triangle[1]]
        const third = positions[triangle[2]]
        const signedArea = (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])
        if (signedArea >= 0) {
            indices.push(...triangle)
        } else {
            indices.push(triangle[0], triangle[2], triangle[1])
        }
    }

    /**
     * Reports whether one point lies on a polygon boundary.
     *
     * @param {number[]} point Candidate UV point.
     * @param {number[][]} polygon Polygon UV loop.
     * @returns {boolean} Whether the point lies on any edge.
     * @private
     */
    static #pointOnPolygonBoundary(point, polygon) {
        for (let index = 0; index < polygon.length; index += 1) {
            if (PlanarConstraintRecovery.pointOnSegment(point, polygon[index], polygon[(index + 1) % polygon.length])) {
                return true
            }
        }
        return false
    }

    /**
     * Builds a stable rounded UV key for one planar sample.
     *
     * @param {number[]|null|undefined} uv UV coordinate.
     * @returns {string|null} Stable key or `null`.
     * @private
     */
    static #planarSampleKey(uv) {
        return Array.isArray(uv) && uv.length >= 2 ? `${PlanarGeometry.roundedCoordinate(uv[0])},${PlanarGeometry.roundedCoordinate(uv[1])}` : null
    }
}
