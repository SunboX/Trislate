import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { BoxSequence, WireIntersectionBounds } from './intersection-repair.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { transferPlanarSplitRange, transferPlanarFaceWires } from '../wires/wire-transfer.mjs'
import { intersectPlanarLines } from './edge-intersections.mjs'
import { PolygonInterference } from '../../topology/faces/polygon-interference.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-bounds.mjs'
import { prepareSelfIntersectionPolygon } from '../../intersections/curve-polygons.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { transferCurveGeometry } from '../../transfer/parametric-edge-transfer.mjs'
import { trimMatchingDomainPcurve } from '../../../mesh/sampler/pcurves/shared-parameters.mjs'

/** Selects and applies parametric cuts when wire edges intersect. */
export class PlanarWireIntersectionCuts {
    /**
     * Repairs point and segment intersections between nonadjacent edges.
     * Edges retain shared mutable vertex objects, so tolerance changes and vertex
     * replacements have the same graph consequences as transferred topology handles.
     *
     * @param {object[]} input Oriented transferred edges with range, vertices and curve adaptors.
     * @param {{maxTolerance?: number, allocateIdentity?: () => number|string, prepareGeometry?: () => void}} [options] Working-unit tolerances and shared topology identity allocator.
     * @returns {{edges: object[], removedSegments: boolean, replacements: Map, vertexReplacements: Map, changed: boolean}} Repaired wire and shared edge replacements.
     */
    static fixPlanarWireIntersections(input, options = {}) {
        const edges = input.slice()
        const replacements = new Map()
        const vertexReplacements = new Map()
        let prepareGeometry = options.prepareGeometry
        const maximumTolerance = prepareGeometry ? undefined : PlanarWireIntersectionCuts.#maximumWireVertexTolerance(edges, options.maxTolerance)
        let nextIdentity = -1
        const allocateIdentity = options.allocateIdentity ?? (() => nextIdentity--)
        // UV bounding box construction binds the last occurrence of each physical edge. Its box survives
        // an in-place trim. Splitting the edge replaces that entry with boxes for the two new shapes.
        const boxes = new Map()
        if (edges.length >= 4) {
            for (const edge of edges) {
                boxes.set(edge.id, PlanarWireIntersectionCuts.#intersectionBox(edge))
            }
        }
        const state = {
            edges,
            replacements,
            vertexReplacements,
            maximumTolerance,
            splits: 0,
            cuts: 0,
            removed: 0,
            allocateIdentity,
            boxes,
            boxSequence: null
        }
        for (let firstIndex = 0; firstIndex < edges.length - 1 && state.splits < 30; firstIndex += 1) {
            // The rejected pairs have no side effects, so jumping to the next accepted pair visits the
            // same pairs in the same order. The long rejection scan runs in a small single-loop helper
            // instead of re-entering OSR code for this inner loop once per first edge.
            for (
                let secondIndex = PlanarWireIntersectionCuts.#findNextCandidate(state, firstIndex, firstIndex + 2);
                secondIndex < edges.length && state.splits < 30;
                secondIndex = PlanarWireIntersectionCuts.#findNextCandidate(state, firstIndex, secondIndex + 1)
            ) {
                const first = edges[firstIndex]
                const second = edges[secondIndex]
                const intersections =
                    first.curve.type === 'line' && second.curve.type === 'line'
                        ? intersectPlanarLines(first.curve, first.range, second.curve, second.range)
                        : PlanarCurveIntersections.intersect(first.curve, first.range, second.curve, second.range)
                // A point/segment repair is the first operation that needs the 3D curves,
                // shared vertex handles and maximum vertex tolerance from wire intersection repair.
                if (prepareGeometry && (intersections.points.length > 0 || intersections.segments.length === 1)) {
                    prepareGeometry()
                    state.maximumTolerance = PlanarWireIntersectionCuts.#maximumWireVertexTolerance(input, options.maxTolerance)
                    prepareGeometry = null
                }
                if (intersections.points.length > 0 && intersections.points.length < 3) {
                    const point = PlanarWireIntersectionCuts.#selectIntersectionPoint(intersections.points)
                    if (point[2] === 1 && point[3] === 1) {
                        const firstCut = PlanarWireIntersectionCuts.#cutNearIntersectionVertex(state, first, point[0])
                        const secondCut = PlanarWireIntersectionCuts.#cutNearIntersectionVertex(state, second, point[1])
                        if (firstCut && !secondCut && PlanarWireIntersectionCuts.#splitEdge(state, secondIndex, point[1], firstCut)) {
                            secondIndex -= 1
                            continue
                        }
                        if (!firstCut && secondCut && PlanarWireIntersectionCuts.#splitEdge(state, firstIndex, point[0], secondCut)) {
                            firstIndex -= 1
                            break
                        }
                        if (!firstCut && !secondCut) {
                            const firstPoint = PlanarWireIntersectionCuts.#pointOnEdge(first, point[0])
                            const secondPoint = PlanarWireIntersectionCuts.#pointOnEdge(second, point[1])
                            const vertex = PlanarWireIntersectionCuts.#createVertex(
                                state,
                                PlanarWireIntersectionCuts.#midpoint(firstPoint, secondPoint),
                                Math.max((PlanarWireIntersectionCuts.#distance(firstPoint, secondPoint) / 2) * 1.00001, 1e-7)
                            )
                            const splitSecond = PlanarWireIntersectionCuts.#splitEdge(state, secondIndex, point[1], vertex)
                            if (splitSecond) {
                                secondIndex -= 1
                            }
                            if (PlanarWireIntersectionCuts.#splitEdge(state, firstIndex, point[0], vertex)) {
                                firstIndex -= 1
                                break
                            }
                            if (splitSecond) {
                                continue
                            }
                        }
                    } else if (point[2] === 1 || point[3] === 1) {
                        const firstIsMiddle = point[2] === 1
                        const edge = firstIsMiddle ? first : second
                        const other = firstIsMiddle ? second : first
                        const parameter = point[firstIsMiddle ? 0 : 1]
                        const projected = PlanarWireIntersectionCuts.#pointOnEdge(edge, parameter)
                        const vertex = other.vertices.reduce((nearest, current) =>
                            PlanarWireIntersectionCuts.#distance(projected, current.point) < PlanarWireIntersectionCuts.#distance(projected, nearest.point) ? current : nearest
                        )
                        const tolerance = Math.max((PlanarWireIntersectionCuts.#distance(projected, vertex.point) / 2) * 1.00001, vertex.tolerance)
                        if (PlanarWireIntersectionCuts.#splitEdge(state, firstIsMiddle ? firstIndex : secondIndex, parameter, vertex, tolerance)) {
                            vertex.tolerance = Math.max(vertex.tolerance, tolerance)
                            state.maximumTolerance = Math.max(state.maximumTolerance, tolerance)
                            if (firstIsMiddle) {
                                firstIndex -= 1
                                break
                            }
                            secondIndex -= 1
                            continue
                        }
                    }
                }
                if (intersections.segments.length === 1) {
                    const [firstStart, firstEnd, secondStart, secondEnd] = intersections.segments[0]
                    const firstPoints = [PlanarWireIntersectionCuts.#pointOnEdge(first, firstStart), PlanarWireIntersectionCuts.#pointOnEdge(first, firstEnd)]
                    const secondPoints = [PlanarWireIntersectionCuts.#pointOnEdge(second, secondStart), PlanarWireIntersectionCuts.#pointOnEdge(second, secondEnd)]
                    if (firstPoints.some((point, index) => PlanarWireIntersectionCuts.#distance(point, secondPoints[index]) > state.maximumTolerance)) {
                        continue
                    }
                    const firstCut = PlanarWireIntersectionCuts.#cutSmallIntersectionSegment(state, first, [firstStart, firstEnd], firstPoints)
                    const secondCut = PlanarWireIntersectionCuts.#cutSmallIntersectionSegment(state, second, [secondStart, secondEnd], secondPoints)
                    if (firstCut && !secondCut && PlanarWireIntersectionCuts.#splitEdgeAroundSegment(state, secondIndex, [secondStart, secondEnd], firstCut)) {
                        secondIndex -= 1
                        continue
                    }
                    if (!firstCut && secondCut && PlanarWireIntersectionCuts.#splitEdgeAroundSegment(state, firstIndex, [firstStart, firstEnd], secondCut)) {
                        firstIndex -= 1
                        break
                    }
                    if (!firstCut && !secondCut) {
                        const firstMidpoint = PlanarWireIntersectionCuts.#pointOnEdge(first, (firstStart + firstEnd) / 2)
                        const secondMidpoint = PlanarWireIntersectionCuts.#pointOnEdge(second, (secondStart + secondEnd) / 2)
                        const center = PlanarWireIntersectionCuts.#midpoint(firstMidpoint, secondMidpoint)
                        const tolerance =
                            Math.max(
                                ...firstPoints.map((point) => PlanarWireIntersectionCuts.#distance(point, center)),
                                ...secondPoints.map((point) => PlanarWireIntersectionCuts.#distance(point, center)),
                                PlanarWireIntersectionCuts.#distance(firstMidpoint, secondMidpoint)
                            ) * 1.00001
                        if (tolerance < state.maximumTolerance) {
                            const vertex = PlanarWireIntersectionCuts.#createVertex(state, firstMidpoint, tolerance)
                            if (PlanarWireIntersectionCuts.#splitEdgeAroundSegment(state, secondIndex, [secondStart, secondEnd], vertex)) {
                                secondIndex -= 1
                            }
                            if (PlanarWireIntersectionCuts.#splitEdgeAroundSegment(state, firstIndex, [firstStart, firstEnd], vertex)) {
                                firstIndex -= 1
                                break
                            }
                        } else {
                            PlanarWireIntersectionCuts.#removeLargeIntersectionSegment(
                                state,
                                firstIndex,
                                secondIndex,
                                [firstStart, firstEnd],
                                [secondStart, secondEnd],
                                firstPoints,
                                secondPoints
                            )
                        }
                    }
                }
            }
        }
        return {
            edges,
            replacements,
            vertexReplacements,
            removedSegments: state.removed > 0,
            changed: state.splits > 0 || state.cuts > 0 || state.removed > 0
        }
    }

    /**
     * Finds the next pair that intersecting wire repair passes to 2D curve intersection, applying its cheap rejections in
     * their original order: the closing pair of the first and last edge, a missing curve, a curve other
     * than a line or B-spline (the solver dispatches two general parametric curves through polyline intersection;
     * analytic conics use a separate intersector), the same physical edge and disjoint
     * UV bounding boxes. Every test only reads its operands, so the skipped pairs leave no trace.
     * @param {object} state Current wire. Receives the sequence of its boxes after a change of the wire.
     * @param {object[]} state.edges Edge occurrences.
     * @param {Map<unknown, {min: number[], max: number[]}|null>} state.boxes UV bounding boxes by physical edge identity.
     * @param {BoxSequence|null} state.boxSequence Boxes in the order of the wire, or null after a change.
     * @param {number} firstIndex Index of the first edge of every pair.
     * @param {number} startIndex First second-edge index to test.
     * @returns {number} Index of the next accepted second edge, or `edges.length` when no later pair remains.
     */
    static #findNextCandidate(state, firstIndex, startIndex) {
        const { edges } = state
        const first = edges[firstIndex]
        if (startIndex >= edges.length || !first.curve || !PlanarWireIntersectionCuts.#isParametricIntersectionCurve(first.curve.type)) {
            return edges.length
        }
        state.boxSequence ??= new BoxSequence(
            edges.map((edge) => state.boxes.get(edge.id)),
            WireIntersectionBounds.PAIR_GAP
        )
        const box = state.boxes.get(first.id)
        for (
            let secondIndex = state.boxSequence.next(box, startIndex);
            secondIndex < edges.length;
            secondIndex = state.boxSequence.next(box, secondIndex + 1)
        ) {
            const second = edges[secondIndex]
            if (
                (firstIndex === 0 && secondIndex === edges.length - 1) ||
                !second.curve ||
                !PlanarWireIntersectionCuts.#isParametricIntersectionCurve(second.curve.type) ||
                first.id === second.id
            ) {
                continue
            }
            return secondIndex
        }
        return edges.length
    }

    /**
     * Reports whether polyline intersection intersects this curve type. Strict equality with the two type
     * names gives the same answer as membership in `['line', 'bspline_curve']` for every value.
     * @param {unknown} type Curve type tag.
     * @returns {boolean} Whether the type is line or `bspline_curve`.
     */
    static #isParametricIntersectionCurve(type) {
        return type === 'line' || type === 'bspline_curve'
    }

    /**
     * Bounds the same retained 2D adaptor that 2D curve intersection will intersect, when its geometric range is available.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`, pcurve, `range`.
     * @returns {{ min: number[], max: number[] }|null} Value, or null when unavailable.
     */
    static #intersectionBox(edge) {
        if (!edge.curve) {
            return null
        }
        const pcurve = edge.pcurve ?? edge.curve
        if (pcurve.type === 'bspline_curve') {
            if (!Array.isArray(pcurve.knotVector) || !Array.isArray(pcurve.controlPoints)) {
                return null
            }
        } else if (pcurve.type !== 'line' || typeof pcurve.evaluateUv !== 'function') {
            return null
        }
        return WireIntersectionBounds.boundPlanarIntersectionEdge({ range: edge.range, pcurve })
    }

    /**
     * Calculates topology repair's maximum vertex tolerance in working units before the first topology edit.
     * @param {unknown} edges Edges used by the operation.
     * @param {number|undefined} maximum Maximum used by the operation.
     * @returns {number} Value.
     */
    static #maximumWireVertexTolerance(edges, maximum) {
        let tolerance = -Infinity
        for (const edge of edges) {
            for (const vertex of edge.vertices) {
                tolerance = Math.max(tolerance, vertex.tolerance)
            }
        }
        return Math.min(tolerance, maximum ?? 1)
    }

    /**
     * Chooses a crossing using transition priority when two intersections exist.
     * @param {number[][]} points Points used by the operation.
     * @returns {number[]} Value produced by the current intersection point.
     */
    static #selectIntersectionPoint(points) {
        return points.reduce((selected, point) =>
            Number(point[2] === 1) + 2 * Number(point[3] === 1) > Number(selected[2] === 1) + 2 * Number(selected[3] === 1) ? point : selected
        )
    }

    /**
     * Cuts a point intersection that falls inside the maximum tolerance of an endpoint.
     * @param {object|undefined} state Working state shared by this operation with `maximumTolerance`.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `vertices`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static #cutNearIntersectionVertex(state, edge, parameter) {
        const point = PlanarWireIntersectionCuts.#pointOnEdge(edge, parameter)
        const distances = edge.vertices.map((vertex) => PlanarWireIntersectionCuts.#distance(point, vertex.point))
        const minimum = Math.min(...distances)
        if (distances[0] === distances[1] || minimum >= state.maximumTolerance) {
            return null
        }
        const vertex = edge.vertices[distances[0] < distances[1] ? 0 : 1]
        vertex.tolerance = Math.max(vertex.tolerance, minimum * 1.00001)
        const keep = Math.abs(edge.range[0] - parameter) > Math.abs(edge.range[1] - parameter) ? edge.range[0] : edge.range[1]
        return PlanarWireIntersectionCuts.#cutEdge(state, edge, keep, parameter) || minimum < 1e-7 ? vertex : null
    }

    /**
     * Applies the endpoint-distance or one-percent parameter-span criterion to an overlap.
     * @param {object|undefined} state Working state shared by this operation with `maximumTolerance`.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `vertices`, reversed.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {number[][]} points Points used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #cutSmallIntersectionSegment(state, edge, parameters, points) {
        let selected = null
        let tolerance = 0
        for (let endpoint = 0; endpoint < 2; endpoint += 1) {
            const vertex = edge.vertices[endpoint]
            const maximumDistance = Math.max(...points.map((point) => PlanarWireIntersectionCuts.#distance(point, vertex.point)))
            const orientedParameter = edge.range[edge.reversed ? 1 - endpoint : endpoint]
            const parameterDistance = Math.max(...parameters.map((parameter) => Math.abs(orientedParameter - parameter)))
            if (
                (maximumDistance < state.maximumTolerance || parameterDistance < Math.abs(edge.range[1] - edge.range[0]) * 0.01) &&
                (!selected || maximumDistance < tolerance)
            ) {
                selected = vertex
                tolerance = maximumDistance
            }
        }
        if (!selected) {
            return null
        }
        const firstDistance = parameters.reduce((sum, parameter) => sum + Math.abs(edge.range[0] - parameter), 0)
        const lastDistance = parameters.reduce((sum, parameter) => sum + Math.abs(edge.range[1] - parameter), 0)
        const keep = firstDistance > lastDistance ? edge.range[0] : edge.range[1]
        const cut = Math.abs(keep - parameters[0]) > Math.abs(keep - parameters[1]) ? parameters[1] : parameters[0]
        PlanarWireIntersectionCuts.#cutEdge(state, edge, keep, cut)
        selected.tolerance = Math.max(selected.tolerance, tolerance)
        return selected
    }

    /**
     * Trims the same-parameter curve while retaining its original topology vertices.
     * @param {object} state Working state shared by this operation with `cuts`.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `sharedParameter`, `curve`.
     * @param {number} keep Keep used by the operation.
     * @param {number} cut Cut used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #cutEdge(state, edge, keep, cut) {
        if (edge.sharedParameter === false && edge.curve.type !== 'line') {
            return false
        }
        const span = Math.abs(cut - keep)
        if (span < 1e-8 || Math.abs(edge.range[1] - edge.range[0] - span) < 1e-9) {
            return false
        }
        edge.range = [Math.min(keep, cut), Math.max(keep, cut)]
        state.cuts += 1
        return true
    }

    /**
     * Splits an edge occurrence, preserving reversed-edge piece order and shared replacement ancestry.
     * @param {object|undefined} state Working state shared by this operation with `boxes`, `edges`, `allocateIdentity`.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {{ id: unknown, point: unknown, tolerance: unknown }} vertex Input vertex supplying `tolerance`, `point`.
     * @param {number} [precision] precision threshold in the current coordinate space.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #splitEdge(state, index, parameter, vertex, precision = vertex.tolerance) {
        const edge = state.edges[index]
        if (edge.vertices.includes(vertex) || edge.range.some((endpoint) => Math.abs(endpoint - parameter) < 0.01 * precision)) {
            return false
        }
        vertex.tolerance = Math.max(vertex.tolerance, PlanarWireIntersectionCuts.#distance(PlanarWireIntersectionCuts.#pointOnEdge(edge, parameter, true), vertex.point))
        const directed = edge.reversed ? edge.range.toReversed() : edge.range
        const first = {
            ...edge,
            id: state.allocateIdentity(),
            range: edge.spatialCurve
                ? transferPlanarSplitRange(
                      edge,
                      [Math.min(directed[0], parameter), Math.max(directed[0], parameter)],
                      precision,
                      edge.sourcePlane,
                      edge.scale
                  )
                : [Math.min(directed[0], parameter), Math.max(directed[0], parameter)],
            vertices: [edge.vertices[0], vertex],
            sharedParameter: false
        }
        const last = {
            ...edge,
            id: state.allocateIdentity(),
            range: edge.spatialCurve
                ? transferPlanarSplitRange(
                      edge,
                      [Math.min(parameter, directed[1]), Math.max(parameter, directed[1])],
                      precision,
                      edge.sourcePlane,
                      edge.scale
                  )
                : [Math.min(parameter, directed[1]), Math.max(parameter, directed[1])],
            vertices: [vertex, edge.vertices[1]],
            sharedParameter: false
        }
        state.edges.splice(index, 1, first, last)
        state.boxes.delete(edge.id)
        state.boxes.set(first.id, PlanarWireIntersectionCuts.#intersectionBox(first))
        state.boxes.set(last.id, PlanarWireIntersectionCuts.#intersectionBox(last))
        state.boxSequence = null
        state.replacements.set(edge, [first, last])
        state.splits += 1
        return true
    }

    /**
     * Splits at an overlap midpoint and trims the two surviving pieces to its endpoints.
     * @param {object|undefined} state Working state shared by this operation with `edges`.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {{ id: unknown, point: unknown, tolerance: unknown }} vertex Vertex used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #splitEdgeAroundSegment(state, index, parameters, vertex) {
        const parameter = (parameters[0] + parameters[1]) / 2
        if (!PlanarWireIntersectionCuts.#splitEdge(state, index, parameter, vertex)) {
            return false
        }
        const first = state.edges[index]
        const second = state.edges[index + 1]
        const sorted = parameters.slice().sort((a, b) => a - b)
        PlanarWireIntersectionCuts.#cutEdge(state, first, first.reversed ? first.range[1] : first.range[0], sorted[first.reversed ? 1 : 0])
        PlanarWireIntersectionCuts.#cutEdge(state, second, second.reversed ? second.range[0] : second.range[1], sorted[second.reversed ? 0 : 1])
        return true
    }

    /**
     * Removes a large common interval using the tolerance-based endpoint ownership tests.
     * @param {object|undefined} state Working state shared by this operation with `edges`, `maximumTolerance`, `removed`.
     * @param {number} firstIndex Index or identity for first.
     * @param {number} secondIndex Index or identity for second.
     * @param {number[]} firstParameters First parameters used by the operation.
     * @param {number[]} secondParameters Second parameters used by the operation.
     * @param {number[][]} firstPoints First points used by the operation.
     * @param {number[][]} secondPoints Second points used by the operation.
     * @returns {void} Updates the supplied state.
     */
    static #removeLargeIntersectionSegment(state, firstIndex, secondIndex, firstParameters, secondParameters, firstPoints, secondPoints) {
        const first = state.edges[firstIndex]
        const second = state.edges[secondIndex]
        const points = firstPoints.map((point, index) => PlanarWireIntersectionCuts.#midpoint(point, secondPoints[index]))
        const tolerances = points.map(
            (point, index) => Math.max(PlanarWireIntersectionCuts.#distance(firstPoints[index], point), PlanarWireIntersectionCuts.#distance(secondPoints[index], point), 1e-7) * 1.00001
        )
        if (tolerances.some((tolerance) => tolerance > state.maximumTolerance)) {
            return
        }
        const matches = points.map((point, index) =>
            first.vertices.filter((vertex) => PlanarWireIntersectionCuts.#distance(point, vertex.point) < Math.max(tolerances[index], vertex.tolerance))
        )
        if (matches.some((vertices) => vertices.length > 1)) {
            return
        }
        const vertices = points.map((point, index) =>
            PlanarWireIntersectionCuts.#createVertex(state, matches[index][0]?.point ?? point, Math.max(tolerances[index], matches[index][0]?.tolerance ?? 0))
        )
        const firstSegment = PlanarWireIntersectionCuts.#isolateIntersectionSegment(
            state,
            firstIndex,
            firstParameters,
            vertices,
            matches.map((vertices) => vertices.length),
            tolerances
        )
        secondIndex = state.edges.indexOf(second)
        const secondMatches = [0, 0]
        for (let endpoint = 0; endpoint < 2; endpoint += 1) {
            for (let vertexIndex = 0; vertexIndex < 2; vertexIndex += 1) {
                const old = second.vertices[vertexIndex]
                const gap = PlanarWireIntersectionCuts.#distance(points[endpoint], old.point)
                if (gap < tolerances[endpoint]) {
                    tolerances[endpoint] += gap
                    vertices[endpoint].tolerance = Math.max(vertices[endpoint].tolerance, tolerances[endpoint])
                    PlanarWireIntersectionCuts.#replaceVertex(state, old, vertices[endpoint])
                    secondMatches[endpoint] = vertexIndex + 1
                }
            }
        }
        const secondSegment = PlanarWireIntersectionCuts.#isolateIntersectionSegment(state, secondIndex, secondParameters, vertices, secondMatches, tolerances)
        for (const segment of [secondSegment, firstSegment]) {
            const index = state.edges.indexOf(segment)
            if (index >= 0) {
                state.edges.splice(index, 1)
                state.boxSequence = null
                state.removed += 1
            }
        }
    }

    /**
     * Splits only overlap endpoints that the solver did not already assign to an endpoint vertex.
     * @param {object} state Working state shared by this operation with `edges`.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {object[]} vertices Vertices used by the operation.
     * @param {number[]} matches Matches used by the operation.
     * @param {unknown[]} tolerances Tolerances used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #isolateIntersectionSegment(state, index, parameters, vertices, matches, tolerances) {
        let candidates = [state.edges[index]]
        for (let endpoint = 0; endpoint < 2; endpoint += 1) {
            if (matches[endpoint]) {
                continue
            }
            const candidate = candidates.find((edge) => parameters[endpoint] >= edge.range[0] && parameters[endpoint] <= edge.range[1])
            if (!candidate) {
                continue
            }
            const candidateIndex = state.edges.indexOf(candidate)
            if (PlanarWireIntersectionCuts.#splitEdge(state, candidateIndex, parameters[endpoint], vertices[endpoint], tolerances[endpoint])) {
                candidates = candidates.flatMap((edge) => (edge === candidate ? state.edges.slice(candidateIndex, candidateIndex + 2) : [edge]))
            }
        }
        const midpointParameter = (parameters[0] + parameters[1]) / 2
        return candidates.find((edge) => midpointParameter >= edge.range[0] && midpointParameter <= edge.range[1]) ?? candidates[0]
    }

    /**
     * Updates every active occurrence of a shared vertex.
     * @param {object} state Working state shared by this operation with `vertexReplacements`, `edges`.
     * @param {unknown} original Original used by the operation.
     * @param {unknown} replacement Replacement used by the operation.
     * @returns {void} Updates the supplied state.
     */
    static #replaceVertex(state, original, replacement) {
        state.vertexReplacements.set(original, replacement)
        for (const edge of state.edges) {
            edge.vertices = edge.vertices.map((vertex) => (vertex === original ? replacement : vertex))
        }
    }

    /**
     * Creates an ordered independent vertex even when its point equals an existing vertex.
     * @param {object|undefined} state Working state shared by this operation with `allocateIdentity`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {{ id: unknown, point: unknown, tolerance: unknown }} Vertex.
     */
    static #createVertex(state, point, tolerance) {
        return { id: state.allocateIdentity(), point: point.slice(), tolerance }
    }

    /**
     * Computes a three-dimensional point midpoint.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #midpoint(first, second) {
        return first.map((value, axis) => (value + second[axis]) / 2)
    }

    /**
     * Computes 3D point distance arithmetic.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return Math.sqrt(delta.reduce((sum, value) => sum + value * value, 0))
    }

    /**
     * Chooses between evaluating the 3D curve and lifting its 2D representation through the surface.
     * Edge splitting evaluates the pcurve directly for the tolerance check.
     * @param {object} edge Transferred edge with shared parameterization state.
     * @param {number} parameter Intersection parameter.
     * @param {boolean} [direct=false] Whether edge splitting requests direct 2D curve Value.
     * @returns {number[]} Working-coordinate point.
     */
    static #pointOnEdge(edge, parameter, direct = false) {
        if (edge.sharedParameter !== false || !edge.sourcePlane) {
            return edge.value3d(parameter)
        }
        const pcurve = edge.pcurve
        const uv =
            pcurve.type === 'bspline_curve'
                ? direct
                    ? BsplineCurve.evaluateParametricPosition(pcurve, parameter, { clampParameter: false })
                    : BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, pcurve.domain)
                : (pcurve.evaluateUv ?? edge.value2d)(parameter)
        const surface = edge.sourcePlane,
            scale = edge.scale
        return surface.origin.map((value, axis) => uv[0] * surface.xAxis[axis] + uv[1] * surface.yAxis[axis] + value * scale)
    }
}

/**
 * Finds isolated self-intersections of one planar pcurve.
 * Tangency zones require the separate recursive branch and return null.
 * @param {object} curve Stateful pcurve adaptor.
 * @param {number[]} range Original retained edge domain.
 * @returns {number[][]|null} Self-intersection parameters, or unsupported tangency.
 */
export function findPlanarSelfIntersectionParameters(curve, range) {
    const adaptor = createPlanarBsplineAdaptor(curve, curve.domain)
    curve = {
        ...curve,
        /**
         * Evaluates the pcurve using its retained polynomial span.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        value(parameter) {
            return adaptor.value(parameter).slice(0, 2)
        },
        /**
         * Evaluates Newton and root acceptance through first derivative, independently of point evaluation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: unknown, d1: unknown }} Value.
         */
        derivatives(parameter) {
            const [point, d1] = adaptor.derivatives(parameter, 1)
            return { point: point.slice(0, 2), d1: d1.slice(0, 2) }
        }
    }
    const polygon = prepareSelfIntersectionPolygon(curve, range)
    const points = polygon.points
    const reference = [points[1][0] - points[0][0], points[1][1] - points[0][1]]
    if (!points.slice(2).some((point, index) =>
        (point[0] - points[index + 1][0]) * reference[0] + (point[1] - points[index + 1][1]) * reference[1] < 0)) {
        return []
    }
    const interference = PolygonInterference.compute(polygon)
    if (interference.tangentZones.length) {
        return null
    }
    const ordered = interference.sectionPoints.toSorted(
        (a, b) => a.first.segmentIndex - b.first.segmentIndex || a.second.segmentIndex - b.second.segmentIndex
    )
    const result = []
    const status = {}
    for (let index = 0; index < ordered.length; index += 1) {
        const point = ordered[index], next = ordered[index + 1]
        if (next && point.first.segmentIndex === next.first.segmentIndex && point.second.segmentIndex === next.second.segmentIndex) {
            continue
        }
        if (Math.abs(point.first.segmentIndex - point.second.segmentIndex) <= 1) {
            continue
        }
        const root = PlanarCurveIntersections.refineSectionPoint(curve, polygon, point.first, curve, polygon, point.second, 1e-10, status)
        if (!root || Math.abs(root[0] - root[1]) <= 1e-9) {
            continue
        }
        const first = curve.derivatives(root[0]).point, second = curve.derivatives(root[1]).point
        const dx = first[0] - second[0], dy = first[1] - second[1]
        if (Math.sqrt(dx * dx + dy * dy) > 1e-10) {
            continue
        }
        if (result.some((other) => Math.abs(other[0] - root[0]) <= 1e-9 && Math.abs(other[1] - root[1]) <= 1e-9)) {
            continue
        }
        result.push(root)
    }
    return result.toSorted((a, b) => a[0] - b[0])
}

/** Removes the solver-rejected loops in planar spline edges. */
export class PlanarSplineLoopRepair {
    /**
     * Applies wire loop removal for nonrational spline edges on planes.
     * The solver retains the original parameter interval and replaces the loop by a
     * straight B-spline patch between trimmed curve pieces, in both 2D curve and 3D curve.
     * @param {object[]} faces Transferred faces sharing physical edge identities.
     * @param {object} options The solver read precision and working units.
     * @returns {object[]} Faces with repaired 3D curve geometry.
     */
    static removePlanarSplineLoops(faces, options = {}) {
        const repaired = new Map()
        const scale = Number(options.lengthUnitScale) || 1
        for (const face of faces) {
            if (
                face.surface?.type !== 'PLANE' ||
                !face.bounds.some((bound) => bound.edges.some((edge) => edge.curveType?.includes('B_SPLINE')))
            ) {
                continue
            }
            for (const edge of transferPlanarFaceWires(face, options).flat()) {
                if (repaired.has(edge.id) || edge.curve?.type !== 'bspline_curve') {
                    continue
                }
                const source = AnalyticGeometry.describeCurve(edge.sourceEdge.curve)
                if (
                    source?.type !== 'bspline_curve' ||
                    source.periodic ||
                    source.parameterPeriodic ||
                    source.weights?.some((weight) => weight !== source.weights[0])
                ) {
                    continue
                }
                const working = transferCurveGeometry(source, scale)
                const cuts = findPlanarSelfIntersectionParameters(edge.curve, edge.range) ?? PlanarSplineLoopRepair.#findSelfIntersections(edge.curve, edge.range)
                for (const [first, last] of cuts) {
                    const point = edge.value3d(first)
                    const distances = edge.vertices.map((vertex) => PlanarSplineLoopRepair.#distance(point, vertex.point))
                    if (distances.some((value, index) => value < edge.vertices[index].tolerance)) {
                        continue
                    }
                    const precision = Math.min(1, Math.max(1.001 * Math.min(...distances), (options.modelPrecision ?? 1e-3 / scale) * scale))
                    // Loop removal expands the cut by 0.1 * curve parameter resolution.
                    const offset = 0.1 * precision * PlanarSplineLoopRepair.#inverseDerivativeBound(working)
                    const limits = [first - offset, last + offset]
                    if (limits[0] <= edge.range[0] || limits[1] >= edge.range[1]) {
                        continue
                    }
                    const curve = PlanarSplineLoopRepair.#bridgeRemovedLoop(working, edge.range, limits)
                    repaired.set(edge.id, {
                        ...curve,
                        controlPoints: curve.controlPoints.map((pole) => pole.map((value) => value / scale))
                    })
                    break
                }
            }
        }
        for (const face of faces) {
            for (const bound of face.bounds ?? []) {
                for (const edge of bound.edges ?? []) {
                    const curve = repaired.get(edge.id)
                    if (!curve) {
                        continue
                    }
                    edge.curve = { ...edge.curve, repairedBsplineCurve: curve }
                    if (edge.curveDescriptor) {
                        edge.curveDescriptor = curve
                    }
                }
            }
        }
        return faces
    }

    /**
     * Finds distinct roots between the spline's polynomial knot spans.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knotVector`, `controlPoints`, `degree`.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @returns {number[][]} Self intersections.
     */
    static #findSelfIntersections(curve, range) {
        const knots = [range[0], ...new Set(curve.knotVector.filter((value) => value > range[0] && value < range[1])), range[1]]
        const boxes = knots.slice(0, -1).map((first, index) => {
            const middle = (first + knots[index + 1]) / 2
            const span = curve.knotVector.findLastIndex((value) => value <= middle)
            const poles = curve.controlPoints.slice(span - curve.degree, span + 1)
            return {
                min: [0, 1].map((axis) => Math.min(...poles.map((pole) => pole[axis])) - 1e-10),
                max: [0, 1].map((axis) => Math.max(...poles.map((pole) => pole[axis])) + 1e-10)
            }
        })
        const result = []
        for (let first = 0; first + 2 < knots.length; first += 1) {
            for (let second = first + 1; second + 1 < knots.length; second += 1) {
                // The nonrational spline's active-pole hull bounds each polynomial
                // span. Reject disjoint hulls before polygon interference.
                if (boxes[first].min.some((value, axis) => value > boxes[second].max[axis] || boxes[first].max[axis] < boxes[second].min[axis])) {
                    continue
                }
                const intersections = PlanarCurveIntersections.intersect(curve, knots.slice(first, first + 2), curve, knots.slice(second, second + 2))
                for (const point of intersections.points) {
                    if (Math.abs(point[0] - point[1]) > 1e-9) {
                        result.push([Math.min(point[0], point[1]), Math.max(point[0], point[1])])
                    }
                }
            }
        }
        return result
    }

    /**
     * Bounds the derivative of a nonrational B-spline using the L1 norm.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `knotVector`, `degree`.
     * @returns {number} Value.
     */
    static #inverseDerivativeBound(curve) {
        let maximum = 0
        for (let index = 1; index < curve.controlPoints.length; index += 1) {
            const inverse = 1 / (curve.knotVector[index + curve.degree] - curve.knotVector[index])
            let value = 0
            for (let axis = 0; axis < 3; axis += 1) {
                value += Math.abs(curve.controlPoints[index][axis] - curve.controlPoints[index - 1][axis])
            }
            maximum = Math.max(maximum, value * inverse)
        }
        maximum *= curve.degree
        return 1 / Math.max(maximum, 2.2250738585072014e-308)
    }

    /**
     * Concatenates exact trimmed pieces with a degree-elevated straight parameter patch.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `degree`.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {number[]} limits Limits used by the operation.
     * @returns {object} Value.
     */
    static #bridgeRemovedLoop(curve, range, limits) {
        const first = trimMatchingDomainPcurve(curve, [range[0], limits[0]], [range[0], limits[0]])
        const last = trimMatchingDomainPcurve(curve, [limits[1], range[1]], [limits[1], range[1]])
        const start = first.controlPoints.at(-1),
            end = last.controlPoints[0]
        const patch = Array.from({ length: curve.degree }, (unused, index) =>
            start.map((value, axis) => value + ((index + 1) * (end[axis] - value)) / curve.degree)
        )
        return {
            ...curve,
            domain: range.slice(),
            weights: null,
            controlPoints: [...first.controlPoints, ...patch, ...last.controlPoints.slice(1)],
            knotVector: [...first.knotVector.slice(0, -1), ...Array(curve.degree).fill(limits[1]), ...last.knotVector.slice(curve.degree + 1)]
        }
    }

    /**
     * Computes three-dimensional point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
    }
}
