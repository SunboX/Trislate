import { PlanarWireGraph } from '../wires/wire-graph.mjs'
import { TransferredEdgeRange } from '../../transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../transfer/line-direction.mjs'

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
