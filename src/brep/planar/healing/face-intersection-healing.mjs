import { PlanarWireIntersectionCuts } from './wire-intersection-cuts.mjs'
import { PlanarWireGraph } from '../wires/wire-graph.mjs'
import { PlanarWireOrder } from '../wires/wire-order.mjs'
import { PlanarWireOrientation } from '../wires/wire-orientation.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { buildPlanarWorkingWires } from '../wires/working-wires.mjs'
import { transferPlanarFaceWires } from '../wires/wire-transfer.mjs'
import { transferStoredPcurveFaceWires } from '../../pcurves/stored-pcurve-wire-transfer.mjs'

/** Splits intersecting face edges and reconnects their replacement graph. */
export class PlanarFaceIntersectionHealing {
    /**
     * Runs the planar nonadjacent intersection and loop-repair stages of face repair.
     * All geometric decisions use working millimetres; only the resulting
     * topology and retained curve ranges cross back into document coordinates.
     *
     * @param {object} face Source planar face.
     * @param {object} [options] STEP transfer units and precision.
     * @returns {object} Repaired face or the original descriptor when unchanged.
     */
    static healPlanarFaceIntersections(face, options = {}) {
        if (!face?.bounds?.some(PlanarFaceIntersectionHealing.#hasNonadjacentIntersectableEdges)) {
            return face
        }
        const originalFace = face
        face = buildPlanarWorkingWires(face)
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        const transferred =
            surface?.type === 'plane'
                ? transferPlanarFaceWires(face, options)
                : surface?.type === 'bspline_surface'
                  ? transferStoredPcurveFaceWires(face, surface, options)
                  : null
        if (!transferred) {
            return originalFace
        }
        const initialRanges = new Map(transferred.flat().map((edge) => [edge, edge.range.slice()]))
        const repaired = transferred.map((edges) => PlanarWireIntersectionCuts.fixPlanarWireIntersections(edges, options))
        if (!repaired.some((wire) => wire.changed)) {
            return originalFace
        }
        for (let wireIndex = 0; wireIndex < transferred.length; wireIndex += 1) {
            const wire = repaired[wireIndex]
            for (const original of transferred[wireIndex]) {
                if (wire.replacements.has(original) || original.range.some((value, index) => value !== initialRanges.get(original)[index])) {
                    const pieces = PlanarFaceIntersectionHealing.#collectReplacementPieces(original, wire).map(PlanarFaceIntersectionHealing.#createGraphEdge).map(PlanarFaceIntersectionHealing.#serializeGraphEdge)
                    options.onEdgeReplacement?.(original.sourceEdge, pieces)
                }
            }
        }
        let bounds = repaired.flatMap((wire, index) =>
            PlanarWireGraph.splitWireAtBranches(
                {
                    ...face.bounds[index],
                    sameSense: true,
                    edges: PlanarWireOrder.reorderPlanarWire(wire.edges.map(PlanarFaceIntersectionHealing.#createGraphEdge))
                },
                PlanarFaceIntersectionHealing.#isSmallTransferredEdge
            )
        )
        if (repaired.some((wire) => wire.removedSegments)) {
            const split = bounds.flatMap((bound) => PlanarWireGraph.splitWireAfterRemovedSegments(bound, PlanarFaceIntersectionHealing.#isClosedInPlane))
            // Face repair applies the replacement only if the number of wires grew.
            if (split.length > bounds.length) {
                bounds = split
            }
        }
        const correctOrientation = options.correctOrientation !== false && !(options.deferMultiwireOrientation && surface.type === 'plane' && bounds.length > 1)
        let planarWireGroups
        if (correctOrientation) {
            const disposition = PlanarWireOrientation.resolveWireDisposition(bounds)
            planarWireGroups = disposition.groups
            bounds = PlanarWireOrientation.orientWires(bounds, disposition.reversed)
        }
        return {
            ...face,
            wireOrientationHealed: correctOrientation,
            planarWireGroups,
            bounds: bounds.map((bound) => ({
                ...bound,
                isClosed: bound.edges.length > 0 && bound.edges[0].startVertexId === bound.edges.at(-1).endVertexId,
                edges: bound.edges.map(PlanarFaceIntersectionHealing.#serializeGraphEdge)
            }))
        }
    }

    /**
     * Resolves shared edge and vertex replacements, including locally removed segments.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertices`.
     * @param {{ edges: object[], removedSegments: boolean, replacements: Map<unknown, unknown>, vertexReplacements: Map<unknown, unknown>, changed: boolean }} wire Wire with edge occurrences in traversal order with `replacements`, `vertexReplacements`.
     * @returns {unknown} Value produced by the current replacement pieces.
     */
    static #collectReplacementPieces(edge, wire) {
        if (wire.replacements.has(edge)) {
            return wire.replacements.get(edge).flatMap((piece) => PlanarFaceIntersectionHealing.#collectReplacementPieces(piece, wire))
        }
        return [
            {
                ...edge,
                vertices: edge.vertices.map((vertex) => {
                    const visited = new Set()
                    while (wire.vertexReplacements.has(vertex) && !visited.has(vertex)) {
                        visited.add(vertex)
                        vertex = wire.vertexReplacements.get(vertex)
                    }
                    return vertex
                })
            }
        ]
    }

    /**
     * Identifies the general parametric edge pairs handled by the polygon intersector.
     * @param {object} bound Input bound supplying `edges`.
     * @returns {boolean} Whether the input meets the nonadjacent intersectable edges condition.
     */
    static #hasNonadjacentIntersectableEdges(bound) {
        return bound.edges.some(
            (first, firstIndex) =>
                (first.curveType?.includes('B_SPLINE') || first.curveType === 'LINE') &&
                bound.edges.some(
                    (second, secondIndex) =>
                        secondIndex >= firstIndex + 2 &&
                        !(firstIndex === 0 && secondIndex === bound.edges.length - 1) &&
                        (second.curveType === 'LINE' || second.curveType?.includes('B_SPLINE'))
                )
        )
    }

    /**
     * Adds graph endpoint fields while preserving the edge geometry during repair.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertices`, `sourceEdge`, `id`.
     * @returns {object} Graph edge.
     */
    static #createGraphEdge(edge) {
        return {
            ...edge.sourceEdge,
            id: edge.id,
            geometryTransfer: edge,
            curveMatchesEdgeOrientation: !edge.reversed,
            startVertexId: edge.vertices[0].id,
            endVertexId: edge.vertices[1].id,
            start: edge.vertices[0].point,
            end: edge.vertices[1].point
        }
    }

    /**
     * Tests the midpoint distance of a short edge against its repeated endpoint tolerance.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `geometryTransfer`.
     * @returns {boolean} Whether the input meets the small transferred edge condition.
     */
    static #isSmallTransferredEdge(edge) {
        const transferred = edge.geometryTransfer
        const point = transferred.value3d((transferred.range[0] + transferred.range[1]) / 2)
        return transferred.vertices.every((vertex) => PlanarFaceIntersectionHealing.#squaredDistance(point, vertex.point) <= vertex.tolerance * vertex.tolerance)
    }

    /**
     * Tests wire splitting's squared pcurve distance against twice the planar resolution.
     * @param {object} first First operand with `geometryTransfer`, `curveMatchesEdgeOrientation`.
     * @param {object} last Last operand with `geometryTransfer`, `curveMatchesEdgeOrientation`.
     * @returns {boolean} Whether the input meets the closed in plane condition.
     */
    static #isClosedInPlane(first, last) {
        const firstTransfer = first.geometryTransfer
        const lastTransfer = last.geometryTransfer
        const start = firstTransfer.value3d(firstTransfer.range[first.curveMatchesEdgeOrientation ? 0 : 1])
        const end = lastTransfer.value3d(lastTransfer.range[last.curveMatchesEdgeOrientation ? 1 : 0])
        const tolerance = Math.max(...[...firstTransfer.vertices, ...lastTransfer.vertices].map((vertex) => vertex.tolerance))
        return PlanarFaceIntersectionHealing.#squaredDistance(start, end) < 2 * tolerance
    }

    /**
     * Removes intermediate evaluation closures while preserving the transferred parameter range.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `end`, `startVertexId`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #serializeGraphEdge(edge) {
        const { geometryTransfer, ...result } = edge
        const scale = geometryTransfer.scale
        return WorkingPoint.retainEdgeVertices(
            {
                ...result,
                sourceEdgeId: geometryTransfer.sourceEdge.sourceEdgeId ?? geometryTransfer.sourceEdge.id,
                sharedParameter: geometryTransfer.sharedParameter,
                transferredParameterRange: geometryTransfer.range.map((parameter) =>
                    geometryTransfer.curveType === 'line' ? parameter / scale : parameter
                ),
                workingParameterRange: geometryTransfer.range.slice(),
                workingParameterScale: scale,
                start: edge.start.map((value) => value / scale),
                end: edge.end.map((value) => value / scale),
                vertexTolerance: Math.max(...geometryTransfer.vertices.map((vertex) => vertex.tolerance)) / scale,
                vertexTolerances: [edge.startVertexId, edge.endVertexId].map(
                    (id) => geometryTransfer.vertices.find((vertex) => vertex.id === id).tolerance / scale
                )
            },
            [edge.start, edge.end],
            scale
        )
    }

    /**
     * Computes squared Euclidean distance without a square-root round trip.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        return first.reduce((sum, value, axis) => sum + (value - second[axis]) * (value - second[axis]), 0)
    }
}
