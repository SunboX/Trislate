import { BoxSequence, PlanarOverlapRepair, WireIntersectionBounds, unionPlanarIntersectionVertices } from './intersection-repair.mjs'
import { PlanarAnalyticPcurve, buildPlanarBsplinePcurve } from '../geometry/pcurves.mjs'
import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { PlanarWireOrientation, buildPlanarWorkingWires, transferPlanarSplitRange } from '../wires/wire-transfer.mjs'
import { TransferredEdgeRange } from '../../transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { CircularCurveParameters } from '../../curves/curve-projection.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { transferPolyloopLine } from '../../curves/line-segments.mjs'
import {
    intersectPlanarCircles,
    intersectPlanarLineBspline,
    intersectPlanarLineCircle,
    intersectPlanarLines
} from './edge-intersections.mjs'
import { resolveTransferredLineDirection } from '../../transfer/step-meshing-scope.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'

/**
 * Splits intersecting analytic wires before
 * face orientation and meshing. Replacements retain original curve intervals
 * and are shared with other face owners through the topology replacement map.
 *
 * @param {object} face Planar face.
 * @param {object} options Working units and shared identity/replacement callbacks.
 * @returns {object} Face containing the analytic intersection splits.
 */
export function healPlanarAnalyticWireIntersections(face, options = {}) {
    if (face.surface?.type !== 'PLANE' || face.bounds.length < 2) {
        return face
    }
    const originalFace = face
    face = buildPlanarWorkingWires(face)
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const scale = options.lengthUnitScale ?? 1
    const vertices = new Map()
    let identity = -1
    const allocateIdentity = options.allocateIdentity ?? (() => identity--)
    /**
     * Resolves shared vertices in working millimetres.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(id, point) {
        if (!vertices.has(id)) {
            vertices.set(id, { id, point: WorkingPoint.read(point, scale) ?? point.map((value) => value * scale), tolerance: 1e-7 })
        }
        return vertices.get(id)
    }
    const wires = face.bounds.map((bound) =>
        bound.edges.map((edge) => {
            const polygon = transferPolyloopLine(edge, surface, scale)
            const source = polygon?.sourceCurve ?? AnalyticGeometry.describeCurve(edge.curve)
            const transfer = source?.type === 'bspline_curve' ? transferParametricEdge(edge, options) : null
            const projected =
                transfer &&
                buildPlanarBsplinePcurve(
                    transfer.curve,
                    { ...surface, origin: surface.origin.map((value) => value * scale) },
                    { adaptorBounds: transfer.range }
                )
            const pcurve =
                polygon?.pcurve ??
                (projected
                    ? { ...projected.pcurve, evaluateUv: projected.evaluateUv }
                    : PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(source, surface, { lengthUnitScale: scale }))
            if (!pcurve || !['line', 'circle', 'bspline_curve'].includes(source.type)) {
                return { sourceEdge: edge }
            }
            const curve = polygon?.curve ?? transfer?.curve ?? { ...source, origin: source.origin.map((value) => value * scale) }
            if (!polygon && source.type === 'line') {
                curve.direction = resolveTransferredLineDirection(source, scale)
            } else if (source.type === 'circle') {
                curve.radius *= scale
            }
            const edgeVertices = [vertex(edge.startVertexId, edge.start), vertex(edge.endVertexId, edge.end)]
            const reversed = polygon?.reversed ?? edge.curveMatchesEdgeOrientation === false
            const increasing = reversed ? edgeVertices.toReversed() : edgeVertices
            let range = transfer?.range ?? TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
            if (range && source.type === 'line') {
                range = range.map((parameter) => parameter * scale)
            }
            if (polygon) {
                range = polygon.range
            }
            if (!range) {
                range = increasing.map((entry) =>
                    source.type === 'line'
                        ? pcurve.projectParameter(entry.point.map((value) => value / scale))
                        : CircularCurveParameters.projectPointParameter(curve, entry.point)
                )
                if (source.type === 'circle') {
                    while (range[1] <= range[0]) {
                        range[1] += Math.PI * 2
                    }
                }
            }
            return {
                sourceEdge: edge,
                id: edge.id,
                curve,
                pcurve,
                range,
                // Topology replacement children already cleared this edge flag.
                sharedParameter: edge.sharedParameter !== false,
                vertices: edgeVertices,
                reversed
            }
        })
    )
    let maximumVertexTolerance = 0
    for (const vertex of vertices.values()) {
        maximumVertexTolerance = Math.max(maximumVertexTolerance, vertex.tolerance)
    }
    const pairs = new WirePairSearch(wires)
    let editCount = 0
    let searchedEditCount = 0
    const originals = wires.flat()
    const replacements = new Map()
    for (let firstWire = 0; firstWire < wires.length - 1; firstWire += 1) {
        // Intersecting wire repair holds this first wire box by value throughout its inner wire loop.
        const firstBox = pairs.wireBox(firstWire)
        // Wires, first edges and edge pairs that fail the cheap rejections run no code with side
        // effects: a wire pair without a candidate edge pair leaves editCount unchanged and skips the
        // box update. Jumping to the next candidate at each level therefore visits the same work in
        // the same order. The rejection scans run in small helpers with a single loop each, so this
        // function's per-iteration closure contexts are only created for candidate pairs, and an
        // on-stack-replaced inner loop does not deoptimize each time it returns to its outer loop.
        for (
            let secondWire = pairs.nextWire(firstBox, firstWire, firstWire + 1);
            secondWire < wires.length;
            secondWire = pairs.nextWire(firstBox, firstWire, secondWire + 1)
        ) {
            const previousEditCount = editCount
            let modifications = 0
            for (
                let firstIndex = nextFirstEdge(firstWire, secondWire, 0);
                firstIndex < wires[firstWire].length && modifications < 30;
                firstIndex = nextFirstEdge(firstWire, secondWire, firstIndex + 1)
            ) {
                const first = wires[firstWire][firstIndex]
                for (
                    let secondIndex = nextSecondEdge(first, firstWire, secondWire, 0);
                    secondIndex < wires[secondWire].length && modifications < 30;
                    secondIndex = nextSecondEdge(first, firstWire, secondWire, secondIndex + 1)
                ) {
                    const second = wires[secondWire][secondIndex]
                    const result = intersectPlanarWireEdges(first, second)
                    if (!result) {
                        continue
                    }
                    const { points: intersections, segments } = result
                    /**
                     * Applies the single-overlap branch after point processing.
                     * @returns {unknown} Value produced by the current operation.
                     */
                    const overlap = () => {
                        if (segments.length !== 1) {
                            return null
                        }
                        return PlanarOverlapRepair.repairPlanarOverlap(segments[0], first, second, {
                            pointOnEdge,
                            allocateIdentity,
                            firstWire: wires[firstWire],
                            secondWire: wires[secondWire],
                            firstIndex,
                            secondIndex,
                            splitAt: split,
                            /**
                             * Reads the tolerance after every previous replacement.
                             * @returns {number} Value.
                             */
                            maximumVertexTolerance() {
                                return maximumVertexTolerance
                            },
                            cutEdge,
                            replaceVertices,
                            /**
                             * Publishes one shared edge with its occurrence orientation.
                             * @param {unknown[]} wire Wire with edge occurrences in traversal order.
                             * @param {number} index Zero-based index in the current sequence.
                             * @param {object} old Input old supplying `vertices`.
                             * @param {object} source Input source supplying `vertices`, reversed.
                             * @returns {void}
                             */
                            shareEdge(wire, index, old, source) {
                                const reverse = source.vertices[0] !== old.vertices[0]
                                const copy = {
                                    ...source,
                                    reversed: source.reversed !== reverse,
                                    vertices: reverse ? source.vertices.toReversed() : source.vertices,
                                    sharedSource: source,
                                    sharedReversed: reverse
                                }
                                wire[index] = copy
                                replacements.set(old, [copy])
                                editCount += 1
                            },
                            /**
                             * Updates the running maximum vertex tolerance.
                             * @param {unknown} value Input value to evaluate or validate.
                             * @returns {void}
                             */
                            includeVertexTolerance(value) {
                                maximumVertexTolerance = Math.max(maximumVertexTolerance, value)
                            },
                            /**
                             * Splits the first wire occurrence in child order.
                             * @param {number} parameter Parameter on the input curve, in its own parameterization.
                             * @param {object} vertex Vertex used by the operation.
                             * @returns {boolean} Whether the operation succeeds.
                             */
                            splitFirst(parameter, vertex) {
                                return split(wires[firstWire], firstIndex, parameter, vertex)
                            },
                            /**
                             * Splits the second wire occurrence before retrying the pair.
                             * @param {number} parameter Parameter on the input curve, in its own parameterization.
                             * @param {object} vertex Vertex used by the operation.
                             * @returns {boolean} Whether the operation succeeds.
                             */
                            splitSecond(parameter, vertex) {
                                return split(wires[secondWire], secondIndex, parameter, vertex)
                            }
                        })
                    }
                    if (intersections.length === 0 || intersections.length >= 3) {
                        const result = overlap()
                        modifications += result?.modifications ?? 0
                        if (result?.splitSecond) {
                            modifications++
                            secondIndex--
                        } else if (result?.retrySecond) {
                            secondIndex--
                        }
                        if (result?.splitFirst) {
                            modifications++
                        }
                        if (result?.splitFirst || result?.retryFirst) {
                            firstIndex--
                            break
                        }
                        continue
                    }
                    intersections.sort(
                        (a, b) => (b[2] === 1 ? 1 : 0) + (b[3] === 1 ? 2 : 0) - ((a[2] === 1 ? 1 : 0) + (a[3] === 1 ? 2 : 0))
                    )
                    const crossing = intersections[0]
                    if (!crossing || (crossing[2] !== 1 && crossing[3] !== 1)) {
                        if (crossing) {
                            unionPlanarIntersectionVertices(first, wires[secondWire], secondIndex, replaceVertices)
                        }
                        const result = overlap()
                        modifications += result?.modifications ?? 0
                        if (result?.splitSecond) {
                            modifications++
                            secondIndex--
                        } else if (result?.retrySecond) {
                            secondIndex--
                        }
                        if (result?.splitFirst) {
                            modifications++
                        }
                        if (result?.splitFirst || result?.retryFirst) {
                            firstIndex--
                            break
                        }
                        continue
                    }
                    let shared
                    if (crossing[2] === 1 && crossing[3] === 1) {
                        const firstPoint = pointOnEdge(first, crossing[0])
                        const secondPoint = pointOnEdge(second, crossing[1])
                        shared = {
                            id: allocateIdentity(),
                            point: firstPoint.map((value, axis) => (value + secondPoint[axis]) / 2),
                            tolerance: Math.max((distance(firstPoint, secondPoint) / 2) * 1.00001, 1e-7)
                        }
                        maximumVertexTolerance = Math.max(maximumVertexTolerance, shared.tolerance)
                    } else {
                        const other = crossing[2] === 1 ? second : first
                        const candidate = crossing[2] === 1 ? first : second
                        const parameter = crossing[crossing[2] === 1 ? 0 : 1]
                        const point = pointOnEdge(candidate, parameter)
                        shared = other.vertices[distance(point, other.vertices[0].point) < distance(point, other.vertices[1].point) ? 0 : 1]
                    }
                    const splitSecond = split(wires[secondWire], secondIndex, crossing[1], shared)
                    if (splitSecond) {
                        modifications += 1
                        secondIndex -= 1
                    }
                    if (split(wires[firstWire], firstIndex, crossing[0], shared)) {
                        modifications += 1
                        firstIndex -= 1
                        break
                    }
                }
            }
            if (editCount !== previousEditCount) {
                pairs.updateBoxes(firstWire, secondWire)
                searchedEditCount = editCount
            }
        }
    }
    if (editCount === 0) {
        // Face repair runs wire orientation correction even when intersecting wire repair
        // made no replacements; keep its wire indexing for face partitioning.
        if (options.correctOrientation === false || wires.some((wire) => wire.some((edge) => !edge.pcurve))) {
            return originalFace
        }
        const retained = face.bounds.map((bound, index) => ({
            ...bound,
            edges: bound.edges.map((edge, position) => {
                const transferred = wires[index][position]
                return {
                    ...edge,
                    geometryTransfer: {
                        range: transferred.range,
                        reversed: transferred.reversed,
                        vertexTolerance: Math.max(
                            ...transferred.vertices.map((vertex) => vertex.tolerance),
                            (transferred.sourceEdge.vertexTolerance ?? 0) * scale
                        ),
                        edgeTolerance: Math.max(1e-7, (transferred.sourceEdge.healedEdgeTolerance ?? 0) * scale),
                        curve: transferred.pcurve,
                        curveType: transferred.pcurve.type,
                        radius: transferred.pcurve.majorRadius ?? transferred.curve.radius,
                        value2d: transferred.pcurve.evaluateUv
                    }
                }
            })
        }))
        const disposition = PlanarWireOrientation.resolveWireDisposition(retained)
        return {
            ...originalFace,
            planarWireGroups: disposition.groups,
            wireOrientationHealed: true,
            bounds: PlanarWireOrientation.orientWires(retained, disposition.reversed).map((bound, index) =>
                bound === retained[index]
                    ? originalFace.bounds[index]
                    : { ...bound, edges: bound.edges.map(({ geometryTransfer, ...edge }) => edge) }
            )
        }
    }
    for (const edge of originals) {
        if (replacements.has(edge)) {
            options.onEdgeReplacement?.(edge.sourceEdge, leaves(edge).map(serialize))
        }
    }
    let bounds = face.bounds.map((bound, index) => ({
        ...bound,
        edges: wires[index].flatMap(leaves).map((edge) => ({
            ...serialize(edge),
            geometryTransfer: edge.pcurve
                ? {
                      range: edge.range,
                      vertexTolerance: Math.max(
                          ...edge.vertices.map((vertex) => vertex.tolerance),
                          (edge.sourceEdge.vertexTolerance ?? 0) * scale
                      ),
                      edgeTolerance: Math.max(1e-7, (edge.sourceEdge.healedEdgeTolerance ?? 0) * scale),
                      curve: edge.pcurve,
                      curveType: edge.pcurve.type,
                      radius: edge.pcurve.majorRadius ?? edge.curve.radius,
                      value2d: edge.pcurve.evaluateUv
                  }
                : null
        }))
    }))
    let planarWireGroups
    if (bounds.every((bound) => bound.edges.every((edge) => edge.geometryTransfer)) && options.correctOrientation !== false) {
        const disposition = PlanarWireOrientation.resolveWireDisposition(bounds)
        planarWireGroups = disposition.groups
        bounds = PlanarWireOrientation.orientWires(bounds, disposition.reversed)
    }
    return {
        ...face,
        wireOrientationHealed: options.correctOrientation !== false,
        planarWireGroups,
        bounds: bounds.map((bound) => ({ ...bound, edges: bound.edges.map(({ geometryTransfer, ...edge }) => edge) }))
    }

    /**
     * Finds the next edge of the first wire to intersect, with the boxes of all edits so far.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @param {number} startIndex First edge index to test.
     * @returns {number} Index of the edge, or the length of the first wire.
     */
    function nextFirstEdge(firstWire, secondWire, startIndex) {
        readEdits(firstWire, secondWire)
        return pairs.nextFirstEdge(firstWire, secondWire, startIndex)
    }

    /**
     * Finds the next edge of the second wire to intersect, with the boxes of all edits so far.
     * @param {object} first Edge occurrence of the first wire.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @param {number} startIndex First edge index to test.
     * @returns {number} Index of the edge, or the length of the second wire.
     */
    function nextSecondEdge(first, firstWire, secondWire, startIndex) {
        readEdits(firstWire, secondWire)
        return pairs.nextSecondEdge(first, secondWire, startIndex)
    }

    /**
     * Discards the search data of two wires after a split, a replacement or a cut. Only the current pair can change.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @returns {void}
     */
    function readEdits(firstWire, secondWire) {
        if (searchedEditCount !== editCount) {
            pairs.changeEdges(firstWire, secondWire)
            searchedEditCount = editCount
        }
    }

    /**
     * Applies edge point evaluation after edge splitting clears shared parameterization.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `curve`, `sharedParameter`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    function pointOnEdge(edge, parameter) {
        if (edge.sharedParameter !== false) {
            return edge.curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(edge.curve, parameter, { clampParameter: false })
                : CurveGeometry.evaluatePoint(edge.curve, parameter)
        }
        // Intersecting wire repair constructs its 2D curve evaluator from the full
        // pcurve, independently of the edge's trimmed domain. Its interior point evaluation
        // must use the interior polynomial even when the query lies at an edge endpoint.
        const uv =
            edge.pcurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateAdaptorPoint(edge.pcurve, parameter, edge.pcurve.domain).slice(0, 2)
                : edge.pcurve.evaluateUv(parameter)
        // Edge point evaluation uses the surface adaptor when 3D curve and 2D curve no longer share parameters.
        // Preserve the order of products and sums in the transferred plane coordinates.
        return surface.origin.map((value, axis) => uv[0] * surface.xAxis[axis] + uv[1] * surface.yAxis[axis] + value * scale)
    }

    /**
     * Evaluates the pcurve directly at the split point, bypassing the full edge adaptor.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with pcurve, `sharedParameter`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    function pointForSplit(edge, parameter) {
        if (edge.sharedParameter !== false) {
            return pointOnEdge(edge, parameter)
        }
        const uv =
            edge.pcurve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(edge.pcurve, parameter, { clampParameter: false }).slice(0, 2)
                : edge.pcurve.evaluateUv(parameter)
        return surface.origin.map((value, axis) => uv[0] * surface.xAxis[axis] + uv[1] * surface.yAxis[axis] + value * scale)
    }

    /**
     * Retains increasing curve ranges and the occurrence's piece order.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {object} shared Input shared supplying `tolerance`, `point`.
     * @returns {boolean} Whether the operation succeeds.
     */
    function split(wire, index, parameter, shared) {
        const edge = wire[index]
        if (edge.vertices.includes(shared) || edge.range.some((endpoint) => Math.abs(endpoint - parameter) < 0.01 * shared.tolerance)) {
            return false
        }
        shared.tolerance = Math.max(shared.tolerance, distance(pointForSplit(edge, parameter), shared.point))
        const directed = edge.reversed ? edge.range.toReversed() : edge.range
        const pieces = [
            {
                ...edge,
                id: allocateIdentity(),
                sharedParameter: false,
                range: transferPlanarSplitRange(
                    edge,
                    [Math.min(directed[0], parameter), Math.max(directed[0], parameter)],
                    shared.tolerance,
                    surface,
                    scale
                ),
                vertices: [edge.vertices[0], shared]
            },
            {
                ...edge,
                id: allocateIdentity(),
                sharedParameter: false,
                range: transferPlanarSplitRange(
                    edge,
                    [Math.min(parameter, directed[1]), Math.max(parameter, directed[1])],
                    shared.tolerance,
                    surface,
                    scale
                ),
                vertices: [shared, edge.vertices[1]]
            }
        ]
        for (const piece of pieces) {
            piece.intersectionBox = WireIntersectionBounds.boundPlanarIntersectionEdge(piece)
        }
        wire.splice(index, 1, ...pieces)
        replacements.set(edge, pieces)
        editCount += 1
        return true
    }
    /**
     * Copies an edge with new vertices and records the replacement.
     * @param {unknown[]} wire Wire with edge occurrences in traversal order.
     * @param {number} index Zero-based index in the current sequence.
     * @param {unknown} vertices Vertices used by the operation.
     * @returns {void}
     */
    function replaceVertices(wire, index, vertices) {
        const old = wire[index],
            copy = { ...old, id: allocateIdentity(), vertices: [...vertices] }
        wire[index] = copy
        replacements.set(old, [copy])
        editCount += 1
    }
    /**
     * Applies edge trimming for the retained untrimmed pcurve forms.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `sharedParameter`, `modifiedRange`.
     * @param {number} keep Keep used by the operation.
     * @param {number} cut Cut used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    function cutEdge(edge, keep, cut) {
        const span = Math.abs(cut - keep)
        if (span < 1e-8 || edge.sharedParameter === false || Math.abs(Math.abs(edge.range[0] - edge.range[1]) - span) < 1e-9) {
            return false
        }
        edge.range = [Math.min(keep, cut), Math.max(keep, cut)]
        edge.modifiedRange = true
        editCount += 1
        return true
    }
    /**
     * Resolves shared topology replacements recursively.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `sharedSource`, `sharedReversed`.
     * @returns {unknown} Value produced by the current operation.
     */
    function leaves(edge) {
        if (replacements.has(edge)) {
            return replacements.get(edge).flatMap(leaves)
        }
        if (edge.sharedSource) {
            return leaves(edge.sharedSource).map((piece) => ({
                ...piece,
                reversed: piece.reversed !== edge.sharedReversed,
                vertices: edge.sharedReversed ? piece.vertices.toReversed() : piece.vertices,
                sharedSource: undefined
            }))
        }
        return [edge]
    }
    /**
     * Converts transferred geometry back into the source document's length unit.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `sourceEdge`, `vertices`, reversed.
     * @returns {unknown} Value produced by the current operation.
     */
    function serialize(edge) {
        if (
            !edge.pcurve ||
            (edge.id === edge.sourceEdge.id &&
                !edge.modifiedRange &&
                edge.reversed === (edge.sourceEdge.curveMatchesEdgeOrientation === false))
        ) {
            return edge.sourceEdge
        }
        return WorkingPoint.retainEdgeVertices(
            {
                ...edge.sourceEdge,
                id: edge.id,
                sourceEdgeId: edge.sourceEdge.sourceEdgeId ?? edge.sourceEdge.id,
                sharedParameter: edge.sharedParameter,
                curveMatchesEdgeOrientation: !edge.reversed,
                sameSense: edge.reversed ? edge.sourceEdge.curveSameSense === false : edge.sourceEdge.curveSameSense !== false,
                transferredParameterRange: edge.range.map((parameter) => (edge.curve.type === 'line' ? parameter / scale : parameter)),
                workingParameterRange: edge.range.slice(),
                workingParameterScale: scale,
                startVertexId: edge.vertices[0].id,
                endVertexId: edge.vertices[1].id,
                start: edge.vertices[0].point.map((value) => value / scale),
                end: edge.vertices[1].point.map((value) => value / scale),
                vertexTolerance: Math.max(...edge.vertices.map((entry) => entry.tolerance)) / scale,
                vertexTolerances: edge.vertices.map((entry) => entry.tolerance / scale)
            },
            edge.vertices.map((entry) => entry.point),
            scale
        )
    }
}

/**
 * Finds the edge pairs of different wires that intersecting wire repair has to intersect. It applies the cheap rejections
 * of the repair: disjoint UV bounding boxes, the same physical edge and a missing working pcurve. These tests only read
 * their operands, so skipping the rejected pairs changes neither the visited pairs nor their order.
 */
class WirePairSearch {
    #wires
    #wireBoxes
    #wireSequence
    // Sequence of the current edge boxes per wire, created when a pair needs it.
    #edgeSequences

    /**
     * Computes the boxes of all wires and their edges.
     * @param {object[][]} wires Working wires. Their edges receive `intersectionBox`.
     */
    constructor(wires) {
        this.#wires = wires
        this.#wireBoxes = wires.map(WireIntersectionBounds.boundPlanarIntersectionWire)
        this.#wireSequence = new BoxSequence(this.#wireBoxes, WireIntersectionBounds.PAIR_GAP)
        this.#edgeSequences = wires.map(() => null)
    }

    /**
     * Reads the box of a wire.
     * @param {number} wire Index of the wire.
     * @returns {{min: number[], max: number[]}|null} Box from the last complete pass over its edges, or null when an edge has no box.
     */
    wireBox(wire) {
        return this.#wireBoxes[wire]
    }

    /**
     * Discards the sequences of a changed pair of wires.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @returns {void}
     */
    changeEdges(firstWire, secondWire) {
        this.#edgeSequences[firstWire] = null
        this.#edgeSequences[secondWire] = null
    }

    /**
     * Computes the boxes of a changed pair again after its last edge pair.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @returns {void}
     */
    updateBoxes(firstWire, secondWire) {
        this.#wireBoxes[firstWire] = WireIntersectionBounds.boundPlanarIntersectionWire(this.#wires[firstWire])
        this.#wireBoxes[secondWire] = WireIntersectionBounds.boundPlanarIntersectionWire(this.#wires[secondWire])
        this.#wireSequence = new BoxSequence(this.#wireBoxes, WireIntersectionBounds.PAIR_GAP)
        this.changeEdges(firstWire, secondWire)
    }

    /**
     * Finds the next second wire with at least one edge pair to intersect.
     * @param {{min: number[], max: number[]}|null} firstBox First wire box captured before the inner wire loop.
     * @param {number} firstWire Index of the first wire.
     * @param {number} startWire First second-wire index to test.
     * @returns {number} Index of the wire, or the number of wires when no later pair remains.
     */
    nextWire(firstBox, firstWire, startWire) {
        const count = this.#wires.length
        for (
            let secondWire = this.#wireSequence.next(firstBox, startWire);
            secondWire < count;
            secondWire = this.#wireSequence.next(firstBox, secondWire + 1)
        ) {
            if (this.nextFirstEdge(firstWire, secondWire, 0) < this.#wires[firstWire].length) {
                return secondWire
            }
        }
        return count
    }

    /**
     * Finds the next edge of the first wire that has a pair in the second wire.
     * @param {number} firstWire Index of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @param {number} startIndex First edge index to test.
     * @returns {number} Index of the edge, or the length of the first wire.
     */
    nextFirstEdge(firstWire, secondWire, startIndex) {
        const edges = this.#wires[firstWire]
        const firstSequence = this.#edgeSequence(firstWire)
        const secondBounds = this.#edgeSequence(secondWire).bounds
        for (
            let index = firstSequence.next(secondBounds, startIndex);
            index < edges.length;
            index = firstSequence.next(secondBounds, index + 1)
        ) {
            if (this.nextSecondEdge(edges[index], secondWire, 0) < this.#wires[secondWire].length) {
                return index
            }
        }
        return edges.length
    }

    /**
     * Finds the next edge of the second wire that forms a pair with an edge of the first wire.
     * @param {object} first Edge occurrence of the first wire.
     * @param {number} secondWire Index of the second wire.
     * @param {number} startIndex First edge index to test.
     * @returns {number} Index of the edge, or the length of the second wire.
     */
    nextSecondEdge(first, secondWire, startIndex) {
        const edges = this.#wires[secondWire]
        if (!first.pcurve) {
            return edges.length
        }
        const sequence = this.#edgeSequence(secondWire)
        let index = sequence.next(first.intersectionBox, startIndex)
        while (index < edges.length && (first.id === edges[index].id || !edges[index].pcurve)) {
            index = sequence.next(first.intersectionBox, index + 1)
        }
        return index
    }

    /**
     * Gets the current edge boxes of a wire.
     * @param {number} wire Index of the wire.
     * @returns {BoxSequence} Boxes in the traversal order of the wire.
     */
    #edgeSequence(wire) {
        this.#edgeSequences[wire] ??= new BoxSequence(
            this.#wires[wire].map((edge) => edge.intersectionBox),
            WireIntersectionBounds.PAIR_GAP
        )
        return this.#edgeSequences[wire]
    }
}

/**
 * Dispatches 2D curve intersection to the transferred pcurve types in the original edge order.
 * Overlap repair consumes both intervals and the head, middle or end position of each crossing.
 * @param {object} first First operand with `range`, `parameters`, `curve`.
 * @param {object} second Second operand with `range`, pcurve, `curve`.
 * @returns {{ points: unknown, segments: unknown[] }|{ points: unknown[][], segments: unknown[][] }|null} Value, or null when unavailable.
 */
function intersectPlanarWireEdges(first, second) {
    const a = first.pcurve
    const b = second.pcurve
    if (a.type === 'circle' && b.type === 'circle') {
        const result = intersectPlanarCircles(a, first.range, b, second.range)
        return {
            points: result.points.map(({ parameters, transitions }) => [...parameters, transitions[0][0], transitions[1][0]]),
            segments: result.segments.map(({ first, last }) => [first.parameters[0], last.parameters[0], first.parameters[1], last.parameters[1]])
        }
    }
    if (a.type === 'line' && b.type === 'line') {
        return intersectPlanarLines(a, first.range, b, second.range)
    }

    const lineFirst = first.curve.type === 'line'
    const line = lineFirst ? first : second
    const curve = lineFirst ? second : first
    /**
     * Returns line-first intersector points in the original occurrence order.
     * @param {number[][]} points Points used by the operation.
     * @returns {{ points: unknown, segments: unknown[] }} Value.
     */
    function lineResult(points) {
        return { points: lineFirst ? points : points.map(([p, q, pa, pb]) => [q, p, pb, pa]), segments: [] }
    }
    if (line.pcurve.type === 'line' && curve.pcurve.type === 'bspline_curve') {
        const points = intersectPlanarLineBspline(line.pcurve, line.range, curve.pcurve, curve.range, { curveFirst: !lineFirst })
        if (points !== null) {
            return lineResult(points)
        }
    }
    if (a.type === 'bspline_curve' || a.type === 'ellipse' || b.type === 'bspline_curve' || b.type === 'ellipse') {
        return PlanarCurveIntersections.intersect(parametricAdaptor(a), first.range, parametricAdaptor(b), second.range)
    }
    if (first.curve.type === second.curve.type) {
        return null
    }
    return lineResult(intersectPlanarLineCircle(line.pcurve, line.range, curve.pcurve, curve.range))
}

/**
 * Exposes value and derivative adaptors for general 2D curve intersections.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `majorRadius`, `evaluateUv`, `domain`.
 * @returns {object} Value.
 */
function parametricAdaptor(pcurve) {
    return {
        ...pcurve,
        radius: pcurve.majorRadius,
        value:
            pcurve.type === 'bspline_curve'
                ? (parameter) => BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, pcurve.domain).slice(0, 2)
                : pcurve.evaluateUv,
        /**
         * Evaluates the retained line or B-spline derivative cache.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: unknown, d1: unknown, d2: number[] }} Value.
         */
        derivatives(parameter) {
            if (pcurve.type === 'line') {
                return { point: pcurve.evaluateUv(parameter), d1: pcurve.direction, d2: [0, 0] }
            }
            if (pcurve.type === 'circle' || pcurve.type === 'ellipse') {
                const cosine = Trigonometry.cos(parameter),
                    sine = Trigonometry.sin(parameter)
                return {
                    point: pcurve.evaluateUv(parameter),
                    d1: [0, 1].map(
                        (axis) => -pcurve.majorRadius * sine * pcurve.xAxis[axis] + pcurve.minorRadius * cosine * pcurve.yAxis[axis]
                    ),
                    d2: [0, 1].map(
                        (axis) => -pcurve.majorRadius * cosine * pcurve.xAxis[axis] - pcurve.minorRadius * sine * pcurve.yAxis[axis]
                    )
                }
            }
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: pcurve.domain
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

/**
 * Computes 3D point distance in operation order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
