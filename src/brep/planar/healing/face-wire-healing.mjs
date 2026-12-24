import {
    PlanarWireGraph,
    PlanarWireOrder,
    PlanarWireOrientation,
    buildPlanarWorkingWires,
    transferPlanarFaceWires
} from '../wires/wire-transfer.mjs'
import { TransferredEdgeRange } from '../../transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { MeshingProgress, resolveTransferredLineDirection } from '../../transfer/step-meshing-scope.mjs'
import { PlanarWireIntersectionCuts, PlanarSplineLoopRepair } from './wire-intersection-cuts.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { transferStoredPcurveFaceWires, describeLineNotch } from '../../pcurves/pcurve-wire-repair.mjs'
import { combineOrderedVertices, healConnectedWireVertices } from '../../topology/wires/wire-vertices.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { NumericOrder } from '../../../runtime/data-utils.mjs'
import { PlanarWirePublication } from '../wires/wire-publication.mjs'
import { applySharedReplacements } from '../../placement/shared-edge-replacements.mjs'
import { healPlanarAnalyticWireIntersections } from './analytic-wire-intersection-healing.mjs'

/** Splits independent wires and resolves their planar classifier order. */
export class PlanarFaceWireHealing {
    /**
     * Separates independent planar outer wires during orientation repair and face partitioning.
     *
     * STEP bound labels do not establish containment. The solver classifies the midpoint of every
     * other wire's pcurve edges against each wire before creating one face per outer wire.
     * Projection onto a plane is affine, so projecting evaluated 3D curves gives the same
     * geometry as the planar pcurves without introducing a meshing dependency here.
     *
     * @param {object} face Extracted face descriptor.
     * @returns {object[]} Healed faces in original outer-wire traversal order.
     */
    static splitIndependentPlanarFaceWires(face) {
        if (face?.planarWireGroups) {
            const groups = face.planarWireGroups
            // Face partitioning rejects the entire operation if any proposed outer wire is open.
            // Face partitioning rejects a partition whose emitted wire count differs
            // from the input face, including duplicated or omitted contained wires.
            if (
                groups.length < 2 ||
                groups.flat().length !== face.bounds.length ||
                groups.some(([outer]) => {
                    const edges = face.bounds[outer].edges
                    return edges.length && edges[0].startVertexId !== edges.at(-1).endVertexId
                })
            ) {
                return [face]
            }
            return groups.map((group, splitFaceIndex) => ({
                ...face,
                splitFaceIndex,
                bounds: group.map((index, offset) => ({ ...face.bounds[index], type: offset === 0 ? 'outer' : 'inner' }))
            }))
        }
        if (face?.surface?.type !== 'PLANE') {
            return [face]
        }
        const bounds = face.bounds.flatMap((bound) => PlanarFaceWireHealing.#splitComposedPlanarWire(bound, face.surface.entity?.faceTransferLengthScale ?? 1))
        if (bounds.some((bound, index) => bound !== face.bounds[index])) {
            face = { ...face, bounds }
        }
        if (bounds.length < 2) {
            return [face]
        }
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const wires = face.bounds.map((bound) => PlanarFaceWireHealing.#samplePlanarClassifierWire(bound, surface))
        if (wires.some((wire) => !wire || wire.points.length < 3)) {
            return [face]
        }

        const parents = wires.map(() => -1)
        for (let inner = 0; inner < wires.length; inner += 1) {
            const containers = []
            for (let outer = 0; outer < wires.length; outer += 1) {
                if (inner === outer) {
                    continue
                }
                const states = wires[inner].midpoints.map((point) => PlanarFaceWireHealing.#classifyPointInWire(point, wires[outer]))
                const definiteStates = new Set(states.filter((state) => state !== 0))
                // The solver first heals intersecting wires. Until their intersection topology is
                // available, mixed classifications must not manufacture independent faces.
                if (definiteStates.size !== 1) {
                    return [face]
                }
                if (definiteStates.has(1)) {
                    containers.push(outer)
                }
            }
            containers.sort((a, b) => Math.abs(wires[a].area) - Math.abs(wires[b].area))
            parents[inner] = containers[0] ?? -1
        }

        const depths = parents.map((_parent, index) => {
            const visited = new Set([index])
            let depth = 0
            for (let parent = parents[index]; parent !== -1; parent = parents[parent]) {
                if (visited.has(parent)) {
                    return -1
                }
                visited.add(parent)
                depth += 1
            }
            return depth
        })
        if (depths.includes(-1)) {
            return [face]
        }
        const outerIndices = depths.flatMap((depth, index) => (depth % 2 === 0 ? [index] : []))
        if (outerIndices.length < 2) {
            return [face]
        }
        return outerIndices.map((outer, splitFaceIndex) => ({
            ...face,
            splitFaceIndex,
            bounds: [
                { ...face.bounds[outer], type: 'outer' },
                ...face.bounds.flatMap((bound, index) => (parents[index] === outer ? [{ ...bound, type: 'inner' }] : []))
            ]
        }))
    }

    /**
     * Splits branching planar wires before intersecting-wire repair.
     * Face repair runs wire loop repair before intersecting wire repair. Retain
     * the original transfer bounds because STEP pcurves were created before both.
     * @param {object} face Extracted face descriptor with transferred edge occurrences.
     * @returns {object} Original face or a copy containing the split loop wires.
     */
    static splitPlanarFaceLoopWires(face) {
        if (face?.surface?.type !== 'PLANE') {
            return face
        }
        let changed = false
        const bounds = face.bounds.flatMap((bound) => {
            // STEP face transfer sets EDGE_LOOP orientation explicitly. For POLY_LOOP it adds the
            // wire to an already oriented face, and child shape insertion stores the relative
            // orientation. Loop repair reads the wire without composing the parent orientation.
            const faceReversed =
                face.sameSense === false &&
                bound.loopType !== 'vertex' &&
                (bound.sourceLoopId !== undefined || bound.edges.some((edge) => edge.sourceCurveType === 'POLY_LOOP'))
            const reversed = (bound.sameSense === false) !== faceReversed
            const working = reversed
                ? { ...bound, sameSense: true, edges: bound.edges.toReversed().map(PlanarFaceWireHealing.#reversePlanarEdge) }
                : bound.sameSense === false
                  ? { ...bound, sameSense: true }
                  : bound
            const split = PlanarWireGraph.splitWireAtBranches(working, PlanarFaceWireHealing.#isSmallPlanarLoopEdge, face.surface.entity?.faceTransferLengthScale ?? 1)
            if (split.length !== 1 || split[0] !== working) {
                changed = true
            }
            return split
        })
        if (!changed) {
            return face
        }
        // Wire loop repair commits the rebuilt face, including the working order of
        // unsplit co-owner wires produced by ordered wire data in that same pass.
        return {
            ...face,
            pcurveTransferBounds: face.pcurveTransferBounds ?? face.bounds,
            bounds: bounds.map((bound) => ({ ...bound, localWireOrientation: 'forward' }))
        }
    }

    /**
     * Traverses a reversed bound in reverse storage order before detecting wire loops.
     * Wire loop repair starts its paths at branch vertices in that composed edge order;
     * reversing the completed paths later chooses a different first physical edge.
     * Unsplit bounds retain their original occurrence representation.
     * @param {object} bound Input bound supplying `sameSense`, `edges`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current operation.
     */
    static #splitComposedPlanarWire(bound, scale) {
        const working =
            bound.sameSense === false ? { ...bound, sameSense: true, edges: bound.edges.toReversed().map(PlanarFaceWireHealing.#reversePlanarEdge) } : bound
        const split = PlanarWireGraph.splitWireAtBranches(working, PlanarFaceWireHealing.#isSmallPlanarLoopEdge, scale)
        return split.length === 1 && split[0] === working ? [bound] : split
    }

    /**
     * Reverses an occurrence while retaining its authoritative underlying curve.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reversePlanarEdge(edge) {
        return {
            ...edge,
            sameSense: !edge.sameSense,
            curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
            startVertexId: edge.endVertexId,
            endVertexId: edge.startVertexId,
            start: edge.end,
            end: edge.start,
            ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
            ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
        }
    }

    /**
     * Samples one wire using the initial UV face classifier discretization rule.
     *
     * @param {object} bound Ordered face bound.
     * @param {object} surface Described plane.
     * @returns {{points: number[][], midpoints: number[][], area: number, min: number[], max: number[]}|null} Projected wire.
     * @private
     */
    static #samplePlanarClassifierWire(bound, surface) {
        const points = []
        const midpoints = []
        for (const edge of bound.edges ?? []) {
            let curve = edge.curve ? AnalyticGeometry.describeCurve(edge.curve) : null
            // A STEP line uses only the direction of its VECTOR. Retained line
            // ranges therefore measure distance along its unit direction.
            if (curve?.type === 'line') {
                curve = { ...curve, direction: resolveTransferredLineDirection(curve, 1) }
            }
            if (!curve && edge.curveType !== 'LINE') {
                return null
            }
            // Topology repair classifies the retained pcurve interval. Reprojecting a
            // tolerance-closed spline vertex can select the other periodic branch.
            const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge)
            let first = retained?.[0] ?? (curve ? CurveGeometry.findClosestParameter(curve, edge.start) : 0)
            let last = retained?.[1] ?? (curve ? CurveGeometry.findClosestParameter(curve, edge.end) : 1)
            if (curve?.type === 'circle' || curve?.type === 'ellipse') {
                const direction = edge.curveMatchesEdgeOrientation ? 1 : -1
                while (direction * (last - first) <= 1e-12) {
                    last += direction * Math.PI * 2
                }
            }
            if (!Number.isFinite(first) || !Number.isFinite(last)) {
                return null
            }
            const count = PlanarFaceWireHealing.#resolveClassifierSampleCount(curve, first, last)
            /**
             * Evaluates one edge parameter before its affine plane projection.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Value.
             */
            function pointAt(parameter) {
                const point = curve
                    ? CurveGeometry.evaluatePoint(curve, parameter)
                    : edge.start.map((value, axis) => value + parameter * (edge.end[axis] - value))
                return AnalyticGeometry.projectToSurface(surface, point)
            }
            for (let index = points.length === 0 ? 0 : 1; index < count; index += 1) {
                points.push(pointAt(first + ((last - first) * index) / (count - 1)))
            }
            midpoints.push(pointAt((first + last) / 2))
        }
        if (!points.every((point) => point.every(Number.isFinite))) {
            return null
        }
        let area = 0
        const min = [Infinity, Infinity]
        const max = [-Infinity, -Infinity]
        for (let index = 0; index < points.length; index += 1) {
            const a = points[index]
            const b = points[(index + 1) % points.length]
            area += a[0] * b[1] - b[0] * a[1]
            for (let axis = 0; axis < 2; axis += 1) {
                min[axis] = Math.min(min[axis], a[axis])
                max[axis] = Math.max(max[axis], a[axis])
            }
        }
        return { points, midpoints, area: area / 2, min, max }
    }

    /**
     * Computes 2D curve sample count and the classifier's fourfold sampling.
     *
     * @param {object|null} curve Described source curve.
     * @param {number} first First edge parameter.
     * @param {number} last Last edge parameter.
     * @returns {number} Initial classifier sample count.
     * @private
     */
    static #resolveClassifierSampleCount(curve, first, last) {
        if (!curve || curve.type === 'line') {
            return 2
        }
        let count = 20
        if (curve.type === 'bspline_curve') {
            count = Math.max(2, Math.min(300, new Set(curve.knotVector).size * curve.degree))
        } else if (curve.type === 'circle' && curve.radius > 1) {
            count = Math.max(count, Math.trunc(Math.abs(last - first) / 0.283079))
        }
        return count > 2 ? count * 4 : count
    }

    /**
     * Classifies a point as inside, outside, or on a closed planar wire.
     *
     * @param {number[]} point UV point.
     * @param {object} wire Sampled UV polygon and bounds.
     * @returns {number} One inside, minus one outside, zero on the boundary.
     * @private
     */
    static #classifyPointInWire(point, wire) {
        if (point.some((value, axis) => value < wire.min[axis] - 1e-9 || value > wire.max[axis] + 1e-9)) {
            return -1
        }
        let inside = false
        for (let index = 0; index < wire.points.length; index += 1) {
            const a = wire.points[index]
            const b = wire.points[(index + 1) % wire.points.length]
            const dx = b[0] - a[0]
            const dy = b[1] - a[1]
            const lengthSquared = dx * dx + dy * dy
            const fraction = lengthSquared > 0 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSquared)) : 0
            if (Math.hypot(point[0] - a[0] - fraction * dx, point[1] - a[1] - fraction * dy) <= 1e-9) {
                return 0
            }
            if (a[1] > point[1] !== b[1] > point[1] && point[0] < a[0] + ((point[1] - a[1]) * dx) / dy) {
                inside = !inside
            }
        }
        return inside ? 1 : -1
    }

    /**
     * Tests the curve midpoint when both ends of an edge share a vertex.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `curve`, `end`.
     * @returns {boolean} Whether the input meets the small planar loop edge condition.
     */
    static #isSmallPlanarLoopEdge(edge) {
        const tolerance = edge.vertexTolerance ?? 1e-7
        const curve = edge.curve ? AnalyticGeometry.describeCurve(edge.curve) : null
        let midpoint = edge.start.map((value, axis) => (value + edge.end[axis]) / 2)
        if (curve?.type === 'circle' || curve?.type === 'ellipse') {
            midpoint = CurveGeometry.evaluatePoint(curve, CurveGeometry.findClosestParameter(curve, edge.start) + Math.PI)
        } else if (curve?.domain) {
            midpoint = CurveGeometry.evaluatePoint(curve, (curve.domain[0] + curve.domain[1]) / 2)
        }
        return [edge.start, edge.end].every((point) => Math.hypot(...point.map((value, axis) => value - midpoint[axis])) <= tolerance)
    }
}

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

// A notch turns back by at most 0.1 rad between two straight pcurves. A line keeps a straight pcurve only when its
// projection onto the plane shortens the unit direction by less than 1e-7. It then leaves the plane by less than
// 4.5e-4 rad, so two such lines enclose at most 0.101 rad in space, whose cosine is 0.9949.
const RETRACING_COSINE = 0.99

/**
 * Detects and repairs notches along straight planar pcurves.
 * Check the angle against 0.1 and evaluate 23 projection probes with separate
 * tolerances for geometric distance and curve parameters.
 * Shared owners retain both physical split children through the topology replacement context.
 * @param {object[]} faces Shape faces with transferred and connected vertices.
 * @param {object} options Working units and transfer precision.
 * @returns {object[]} Faces with partial retracing notches removed.
 */
export function healPlanarLineNotches(faces, options = {}) {
    const scale = options.lengthUnitScale ?? 1
    let identity = -1
    for (const face of faces) {
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                for (const id of [edge.id, edge.startVertexId, edge.endVertexId]) {
                    if (Number.isFinite(id)) {
                        identity = Math.min(identity, id - 1)
                    }
                }
            }
        }
    }
    const replacements = new Map()
    const vertices = new Map()
    let changed = false
    const toleranceState = options.wireFixToleranceState ?? { minimumTolerance: 1e-7 }
    /**
     * Applies physical edge replacements in an occurrence's traversal order.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`, `curveMatchesEdgeOrientation`.
     * @returns {unknown} Value produced by the current operation.
     */
    function expand(edge) {
        const replacement = replacements.get(edge.id)
        if (!replacement) {
            return [edge]
        }
        const pieces =
            replacement.original.curveMatchesEdgeOrientation === edge.curveMatchesEdgeOrientation
                ? replacement.pieces
                : replacement.pieces.toReversed().map(reverseEdge)
        return pieces.flatMap(expand)
    }
    const repaired = faces.map((face) => {
        const tolerance = toleranceState.minimumTolerance
        const hasTransferPrecision = Object.hasOwn(face, 'representationPrecision')
        const transferPrecision = hasTransferPrecision
            ? Number(face.representationPrecision) || 1e-3 / scale
            : Number(options.repairPrecision ?? options.modelPrecision) || 1e-7 / scale
        const computedPrecision = hasTransferPrecision
            ? Number((transferPrecision * scale).toPrecision(6))
            : Number(options.workingBaseRepairPrecision) ||
              Number(options.workingRepairPrecision) ||
              Number((transferPrecision * scale).toPrecision(6))
        // Face repair restores its saved precision after each face. The shared
        // Repair precision setting lowers its minimum when that precision is smaller.
        toleranceState.minimumTolerance = Math.min(toleranceState.minimumTolerance, computedPrecision)
        if (face.surface?.type !== 'PLANE') {
            return face
        }
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale) }
        const bounds = face.bounds.map((bound) => {
            let edges = bound.edges.flatMap(expand)
            if (
                edges.length < 3 ||
                !edges.some((edge, index) => edge.curveType === 'LINE' && edges[(index + 1) % edges.length].curveType === 'LINE') ||
                !edges.some((edge, index) => mayRetrace(edge, edges[(index + 1) % edges.length], scale))
            ) {
                return { ...bound, edges }
            }
            let touched = false
            // STEP face transfer reverses a bound's wire when the
            // planar face sense is reversed. Repair the wire in that order.
            const reversedFace = face.sameSense === false
            const oriented = reversedFace ? edges.toReversed().map(reverseEdge) : edges
            let working = transferPlanarFaceWires({ ...face, bounds: [{ ...bound, edges: oriented }] }, options)[0]
            for (let index = 0; index < edges.length && edges.length > 2; index += 1) {
                const previousIndex = (index + working.length - 1) % working.length
                const first = working[previousIndex],
                    second = working[index]
                const notch = describeLineNotch(first, second, tolerance)
                if (!notch) {
                    continue
                }
                const long = notch.shortSecond ? first : second
                const short = notch.shortSecond ? second : first
                const cut = notch.parameter
                // An interior projection creates a partial notch. Endpoint
                // projections belong to spurious seam repair's complete-seam branch.
                if (long.range.some((value) => Math.abs(value - cut) <= 1e-9)) {
                    continue
                }
                const uv = long.value2d(cut)
                const point = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
                const free = short.vertices[notch.shortSecond ? 1 : 0]
                const sphere = combineOrderedVertices(
                    { point, tolerance: 1e-7 },
                    free,
                    Math.hypot(...point.map((v, i) => v - free.point[i]))
                )
                const shared = { id: identity--, ...sphere }
                if (globalThis.process?.env?.TRACE_CAD_PLANAR_NOTCHES === '1') {
                    console.error('TRACE_PLANAR_NOTCH', JSON.stringify({ faceId: face.id, cut, uv, point, free, shared }))
                }
                vertices.set(free.id, shared)
                const forwardCut = !long.reversed
                const startParameter = long.range[forwardCut ? 0 : 1]
                const endParameter = long.range[forwardCut ? 1 : 0]
                const keptRange = notch.shortSecond ? [startParameter, cut] : [cut, endParameter]
                const overlapRange = notch.shortSecond ? [cut, endParameter] : [startParameter, cut]
                const kept = makePiece(long, keptRange, notch.shortSecond ? [long.vertices[0], shared] : [shared, long.vertices[1]])
                const overlap = makePiece(long, overlapRange, notch.shortSecond ? [shared, long.vertices[1]] : [long.vertices[0], shared])
                replacements.set(long.id, { original: long.sourceEdge, pieces: notch.shortSecond ? [kept, overlap] : [overlap, kept] })
                replacements.set(short.id, { original: short.sourceEdge, pieces: [reverseEdge(overlap)] })
                // Remove the two coincident seam occurrences in this wire while
                // retaining their physical replacement for other face owners.
                const remove = notch.shortSecond ? index : previousIndex
                const replace = notch.shortSecond ? previousIndex : index
                edges = working.map((edge, i) => (i === replace ? kept : edge.sourceEdge)).filter((unused, i) => i !== remove)
                touched = changed = true
                working = transferPlanarFaceWires({ ...face, bounds: [{ ...bound, sameSense: true, edges }] }, options)[0]
                index = -1
            }
            return touched
                ? { ...bound, sameSense: true, edges: reversedFace ? edges.toReversed().map(reverseEdge) : edges }
                : { ...bound, edges }
        })
        return { ...face, bounds }
    })
    if (!changed) {
        return faces
    }
    return repaired.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            edges: bound.edges.flatMap(expand).map((edge) => {
                /**
                 * Resolves the final shared topology vertex after successive notches.
                 * @param {unknown} id Identity used to look up or register this item.
                 * @param {number[]} point Point used for this evaluation or geometric test.
                 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
                 * @returns {{ id: unknown, point: unknown, tolerance: number }} Value.
                 */
                function resolve(id, point, tolerance) {
                    let vertex = { id, point: point.map((v) => v * scale), tolerance: (tolerance ?? 1e-7 / scale) * scale }
                    while (vertices.has(vertex.id)) {
                        vertex = vertices.get(vertex.id)
                    }
                    return vertex
                }
                const first = resolve(edge.startVertexId, edge.start, edge.vertexTolerances?.[0])
                const last = resolve(edge.endVertexId, edge.end, edge.vertexTolerances?.[1])
                const result = {
                    ...edge,
                    startVertexId: first.id,
                    endVertexId: last.id,
                    start: first.point.map((v) => v / scale),
                    end: last.point.map((v) => v / scale),
                    vertexTolerances: [first.tolerance / scale, last.tolerance / scale]
                }
                if (first.id !== edge.startVertexId || last.id !== edge.endVertexId) {
                    // Edge copy with replacement vertices preserves the neighboring 3D curve interval.
                    // Reprojecting a combined vertex changes endpoint parameters,
                    // especially after conversion to another document unit.
                    const transfer = transferParametricEdge(edge, options)
                    const dimensional = ['line', 'parabola'].includes(transfer.curve?.type)
                    result.transferredParameterRange = transfer.range.map((value) => (dimensional ? value / scale : value))
                    result.workingParameterRange = transfer.range.slice()
                    result.workingParameterScale = scale
                }
                WorkingPoint.retainEdgeVertices(result, [first.point, last.point], scale)
                return result
            })
        }))
    }))

    /**
     * Retains a physical straight-curve interval with independent topology vertices.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `sourceEdge`, `id`.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number[]} endpoints Endpoints used by the operation.
     * @returns {unknown} Value produced by the current piece.
     */
    function makePiece(edge, range, endpoints) {
        const sorted = NumericOrder.ascending(range)
        const piece = {
            ...edge.sourceEdge,
            id: identity--,
            sourceEdgeId: edge.sourceEdge.sourceEdgeId ?? edge.id,
            curveMatchesEdgeOrientation: range[0] < range[1],
            startVertexId: endpoints[0].id,
            endVertexId: endpoints[1].id,
            start: endpoints[0].point.map((v) => v / scale),
            end: endpoints[1].point.map((v) => v / scale),
            transferredParameterRange: sorted.map((v) => v / scale),
            workingParameterRange: sorted,
            workingParameterScale: scale,
            vertexTolerances: endpoints.map((v) => v.tolerance / scale)
        }
        piece.physicalEdgeIdentity = piece.id
        WorkingPoint.retainEdgeVertices(
            piece,
            endpoints.map((v) => v.point),
            scale
        )
        return piece
    }
}

/**
 * Tests from the 3D lines alone whether two consecutive edges can retrace each other in the plane.
 * The answer is the same for the reversed wire, so it does not depend on the senses of the bound and the face.
 * @param {object} first Edge occurrence that ends at the joint.
 * @param {object} second Edge occurrence that starts at the joint.
 * @param {number} scale Document length-to-working-millimetre factor.
 * @returns {boolean} False only when the joint cannot be a notch, whatever the vertices and tolerances are.
 */
function mayRetrace(first, second, scale) {
    if (!first.curve || !second.curve) {
        // The segment of a polyloop takes its direction from the projected vertices.
        return true
    }
    const incoming = AnalyticGeometry.describeCurve(first.curve)
    const outgoing = AnalyticGeometry.describeCurve(second.curve)
    if (incoming?.type !== 'line' || outgoing?.type !== 'line') {
        return false
    }
    const firstDirection = resolveTransferredLineDirection(incoming, scale)
    const secondDirection = resolveTransferredLineDirection(outgoing, scale)
    if (!firstDirection || !secondDirection) {
        return true
    }
    const cosine = firstDirection[0] * secondDirection[0] + firstDirection[1] * secondDirection[1] + firstDirection[2] * secondDirection[2]
    // A notch leaves the joint in the direction from which the first edge arrived. The negated comparison keeps
    // invalid directions for the complete check.
    const sameSense = !first.curveMatchesEdgeOrientation === !second.curveMatchesEdgeOrientation
    return !((sameSense ? -cosine : cosine) < RETRACING_COSINE)
}

/**
 * Reverses one occurrence without changing its physical curve interval.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `transferredVertexTolerances`, `curveMatchesEdgeOrientation`, `endVertexId`.
 * @returns {object} Value.
 */
function reverseEdge(edge) {
    return {
        ...edge,
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        start: edge.end,
        end: edge.start,
        vertexTolerances: edge.vertexTolerances?.toReversed(),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}

/**
 * Repairs planar faces using a shared map of edge replacements.
 * Split segments removed from one wire remain available to every other owner.
 *
 * @param {object[]} faces Source faces belonging to one transferred topology item.
 * @param {object} [options] Transfer units, precision and optional stage controls.
 * @returns {object[]} Faces containing the retained shared edge replacements.
 */
export function healPlanarShellIntersections(faces, options = {}) {
    if (options.fixPlanarIntersections === false) {
        return faces
    }
    faces = PlanarWirePublication.publishVertexToleranceWires(faces, options)
    faces = healConnectedWireVertices(faces, options)
    faces = healPlanarLineNotches(faces, options)
    faces = PlanarSplineLoopRepair.removePlanarSplineLoops(faces, options)
    // Face repair repairs branching loops before wires can intersect.
    faces = faces.map(PlanarFaceWireHealing.splitPlanarFaceLoopWires)
    const replacements = new Map()
    let identity
    /**
     * Allocates below the original shape's identities when topology repair first splits an edge.
     * @returns {number} Value.
     */
    function allocateIdentity() {
        if (identity === undefined) {
            identity = 0
            for (const face of faces) {
                for (const bound of face.bounds) {
                    for (const edge of bound.edges) {
                        for (const id of [edge.id, edge.startVertexId, edge.endVertexId]) {
                            if (Number.isFinite(id)) {
                                identity = Math.min(identity, id)
                            }
                        }
                    }
                }
            }
            identity--
        }
        return identity--
    }
    /**
     * Retains the occurrence orientation used when the original edge was replaced.
     * @param {object} original Input original supplying `id`, `curveMatchesEdgeOrientation`.
     * @param {unknown} pieces Pieces used by the operation.
     * @returns {void}
     */
    function onEdgeReplacement(original, pieces) {
        replacements.set(original.id, { forward: original.curveMatchesEdgeOrientation, pieces })
    }
    const healed = faces.map((face) => {
        MeshingProgress.advance(0.2)
        return healPlanarAnalyticWireIntersections(
            PlanarFaceIntersectionHealing.healPlanarFaceIntersections(applySharedReplacements(face, replacements), {
                ...options,
                // Face repair orients after all wire-to-wire intersections.
                deferMultiwireOrientation: true,
                allocateIdentity,
                onEdgeReplacement
            }),
            { ...options, allocateIdentity, onEdgeReplacement }
        )
    })
    return healed.map((face) => applySharedReplacements(face, replacements))
}
