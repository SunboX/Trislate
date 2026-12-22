import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { describeLineNotch } from '../../pcurves/straight-pcurve-notch.mjs'
import { transferPlanarFaceWires } from '../wires/wire-transfer.mjs'
import { combineOrderedVertices } from '../../topology/wires/connected-wire-vertices.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { resolveTransferredLineDirection } from '../../transfer/line-direction.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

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
