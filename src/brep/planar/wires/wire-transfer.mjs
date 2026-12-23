import { BsplineCurveProjection } from '../../surfaces/bspline/projection/curve-projection.mjs'
import { StepEdgeParameters } from '../../transfer/edge-parameter.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircularCurveParameters } from '../../curves/curve-projection.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-bounds.mjs'
import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { PlanarAnalyticPcurve, buildPlanarBsplinePcurve } from '../geometry/pcurves.mjs'
import { StepMeshingScope } from '../../transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { transferPolyloopLine } from '../../curves/line-segments.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { resolveFaceWireDisposition } from '../../topology/faces/face-bounds.mjs'

/** Resolves and applies planar wire reversal with the owner orientation taken into account. */
export class PlanarWireReversal {
    /**
     * Resolves the local wire orientation visited on a forward generated meshing face.
     * STEP face transfer composes raw EDGE_LOOP sense with its face; ordered wire data
     * later publishes a forward wire containing already oriented occurrences.
     * Shape traversal visits that rebuilt wire on a forward face, so its
     * original STEP face sense must not be composed a second time.
     * @param {object} face Source face and its original STEP sense.
     * @param {object} bound Source bound or a rebuilt local wire.
     * @returns {boolean} Whether meshing reverses the stored occurrence sequence.
     */
    static resolveWireReversal(face, bound) {
        if (bound.localWireOrientation === 'forward') {
            return false
        }
        if (bound.localWireOrientation === 'reversed') {
            return true
        }
        return (face.sameSense !== false) !== (bound.sameSense !== false)
    }

    /**
     * Reverses a local wire occurrence while retaining its stored edge identities.
     * Topology repair orientation repair changes the working traversal independently of
     * the original STEP bound flag; both forms must retain that same reversal.
     * @param {object} bound Original bound or rebuilt local wire occurrence.
     * @returns {object} Bound with reversed source and local working orientation.
     */
    static reverseWireOrientation(bound) {
        return {
            ...bound,
            sameSense: bound.sameSense === false,
            ...(bound.localWireOrientation === 'forward'
                ? { localWireOrientation: 'reversed' }
                : bound.localWireOrientation === 'reversed'
                  ? { localWireOrientation: 'forward' }
                  : {})
        }
    }

    /**
     * Resolves the same forward meshing wire after ownership is recorded by mesh repair.
     * @param {object} owner Shared face/edge owner containing retained wire metadata.
     * @param {number} index Source bound index.
     * @returns {boolean} Whether to reverse the stored occurrence sequence.
     */
    static resolvePlanarOwnerWireReversal(owner, index) {
        const orientation = owner.faceBoundLocalWireOrientations?.[index]
        if (orientation === 'forward') {
            return false
        }
        if (orientation === 'reversed') {
            return true
        }
        return ((owner.faceSameSense === false) !== owner.faceBoundSameSenses?.[index]) === false
    }
}

/**
 * Applies projected edge range transfer for a planar split.
 * Its linear interval is reconstructed through alpha/beta even when the old 2D
 * and 3D ranges agree. 2D curve endpoint values use a fresh trimmed adaptor.
 * @param {object} edge Transferred edge with independent spatial geometry.
 * @param {number[]} range Proposed pcurve child interval.
 * @param {number} tolerance Split precision.
 * @param {object} surface Plane in source coordinates.
 * @param {number} scale Working units per source unit.
 * @returns {number[]} Retained child interval.
 */
export function transferPlanarSplitRange(edge, range, tolerance, surface, scale) {
    const curve = edge.spatialCurve ?? edge.curve
    const pcurve = edge.pcurve
    const adaptor = pcurve.type === 'bspline_curve' ? createPlanarBsplineAdaptor(pcurve, edge.range) : null
    const precision = Math.max(1e-7, (edge.sourceEdge.healedEdgeTolerance ?? 0) * scale)
    const span = edge.range[1] - edge.range[0]
    const fractions = range.map((parameter) => (parameter - edge.range[0]) / span)
    const linear = fractions.map((fraction) => edge.range[0] + fraction * (edge.range[1] - edge.range[0]))
    // The base parameter interval transfer delegates to edge range copy with
    // alpha/beta too. Returning the unrounded input bypasses arithmetic.
    if (edge.sharedParameter !== false && precision < tolerance) {
        return linear
    }
    const points = range.map((parameter) => {
        const uv = adaptor ? adaptor.value(parameter) : (pcurve.evaluateUv ?? edge.value2d)(parameter)
        return surface.origin.map((coordinate, axis) => uv[0] * surface.xAxis[axis] + uv[1] * surface.yAxis[axis] + coordinate * scale)
    })
    const projections = []
    const projected = points.map((point, index) => {
        if (curve.type === 'bspline_curve') {
            // Parameter range transfer uses seeded curve projection on the existing bounded 3D curve adaptor.
            // Try its seeded local curve distance search before the bounded Project fallback;
            // the STEP 3D curve projector would extend the interval again.
            const local = BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, linear[index], edge.range, precision, edge.range)
            const fallback = local ? null : StepEdgeParameters.projectBoundedBsplineAdaptor({ ...curve, domain: edge.range }, point, precision)
            projections[index] = local ? Math.sqrt(local.distance) : fallback?.distance
            return local?.parameter ?? fallback?.parameter ?? null
        }
        return curve.type === 'line'
            ? Vector3.dot(
                  curve.direction,
                  point.map((value, axis) => value - curve.origin[axis])
              )
            : CircularCurveParameters.projectPointParameterInRange(curve, point, ...edge.range)
    })
    // Parameter range transfer uses parameter tolerance for collapsed intervals and
    // relative endpoint flags, and linear tolerance for 3D acceptance.
    const useLinear = projected.every((parameter) => parameter !== null) && Math.abs(projected[0] - projected[1]) < 1e-9
    return projected
        .map((parameter, index) => {
            if (parameter === null || useLinear || (index === 0 ? fractions[0] < 1e-9 : 1 - fractions[1] < 1e-9)) {
                return linear[index]
            }
            const linearPoint =
                curve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(curve, linear[index], { clampParameter: false })
                    : CurveGeometry.evaluatePoint(curve, linear[index])
            const linearDistance = distance(linearPoint, points[index])
            const projectedDistance = projections[index] ?? distance(CurveGeometry.evaluatePoint(curve, parameter), points[index])
            return linearDistance <= projectedDistance || (linearDistance < precision && linearDistance <= 2 * projectedDistance)
                ? linear[index]
                : parameter
        })
        .sort((first, last) => first - last)
}

/**
 * Computes 3D point distance in coordinate order.
 * @param {number[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}

/** Splits planar wires at graph branches or removed segments. */
export class PlanarWireGraph {
    /**
     * Splits planar wires at branch vertices with wire loop detection and
     * Wire loop repair traversal. Edge identities, rather than coincident
     * coordinates, determine connectivity after an intersection repair.
     *
     * @param {object} bound Face bound with ordered edge descriptors.
     * @param {(edge: object) => boolean} [isSmallEdge] Midpoint/tolerance small-edge predicate.
     * @param {number} [sourceScale] Working units per document unit for untransferred endpoint coordinates.
     * @returns {object[]} Original bound or the loop/open-chain decomposition.
     */
    static splitWireAtBranches(bound, isSmallEdge = (edge) => Boolean(edge.small), sourceScale) {
        const edges = bound.edges ?? []
        if (edges.length < 2 || edges.some((edge) => edge.startVertexId == null || edge.endVertexId == null)) {
            return [bound]
        }
        const adjacency = new Map()
        const branchVertices = new Set()
        const multiplicity = new Map()
        for (const edge of edges) {
            multiplicity.set(edge.id, (multiplicity.get(edge.id) ?? 0) + 1)
        }
        const smallEdges = new Set(edges.filter((edge) => edge.degenerated || edge.startVertexId === edge.endVertexId && isSmallEdge(edge)).map((edge) => edge.id))
        const seamEdges = new Set([...multiplicity].filter(([_id, count]) => count > 1).map(([id]) => id))
        for (const edge of edges) {
            for (const vertex of [edge.startVertexId, edge.endVertexId]) {
                const incident = adjacency.get(vertex) ?? []
                incident.push(edge)
                adjacency.set(vertex, incident)
                if (incident.filter((candidate) => !smallEdges.has(candidate.id) && !seamEdges.has(candidate.id)).length > 2) {
                    branchVertices.add(vertex)
                }
            }
        }
        if (branchVertices.size === 0) {
            return [bound]
        }
        const used = new Set()
        const closed = []
        const open = []
        for (const vertex of branchVertices) {
            for (const edge of adjacency.get(vertex)) {
                if (used.has(edge.id)) {
                    continue
                }
                const chain = []
                PlanarWireGraph.#appendEdge(chain, edge, used, seamEdges)
                let currentVertex = vertex
                let currentEdge = edge
                while (true) {
                    const nextVertex = currentEdge.startVertexId === currentVertex
                        ? currentEdge.endVertexId
                        : currentEdge.startVertexId
                    if (nextVertex === currentVertex && !smallEdges.has(currentEdge.id) || nextVertex !== currentVertex && branchVertices.has(nextVertex)) {
                        break
                    }
                    const nextEdge = adjacency.get(nextVertex)?.find((candidate) => !used.has(candidate.id))
                    if (!nextEdge) {
                        break
                    }
                    PlanarWireGraph.#appendEdge(chain, nextEdge, used, seamEdges)
                    currentVertex = nextVertex
                    currentEdge = nextEdge
                }
                if (chain.length === 1 && smallEdges.has(chain[0].id)) {
                    continue
                }
                const endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                if (endpoints[0] === endpoints[1]) {
                    closed.push(PlanarWireGraph.#reorderConnectedWire(chain, sourceScale))
                } else {
                    open.push(chain)
                }
            }
        }
        if (open.length === 1) {
            closed.push(open[0])
        } else {
            // The solver first joins paths having both endpoints in common, then joins
            // paths having one common endpoint only when at least three remain.
            for (let index = 0; index < open.length; index += 1) {
                const endpoints = PlanarWireGraph.#findChainEndpoints(open[index])
                for (let other = index + 1; other < open.length; other += 1) {
                    const otherEndpoints = PlanarWireGraph.#findChainEndpoints(open[other])
                    if (endpoints.every((vertex) => otherEndpoints.includes(vertex))) {
                        closed.push(PlanarWireGraph.#reorderConnectedWire([...open[index], ...open[other]], sourceScale))
                        open.splice(other, 1)
                        open.splice(index, 1)
                        index -= 1
                        break
                    }
                }
            }
            if (open.length < 3) {
                closed.push(...open)
            } else {
                for (let index = 0; index < open.length; index += 1) {
                    let chain = open[index]
                    let endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                    for (let other = index + 1; other < open.length; other += 1) {
                        if (PlanarWireGraph.#findChainEndpoints(open[other]).some((vertex) => endpoints.includes(vertex))) {
                            chain = PlanarWireGraph.#reorderConnectedWire([...chain, ...open[other]], sourceScale)
                            endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                            open.splice(other, 1)
                            other -= 1
                        }
                    }
                    closed.push(chain)
                }
            }
        }
        return closed.length ? closed.map((chain) => ({ ...bound, edges: chain })) : [bound]
    }

    /**
     * Applies face repair's directed wire splitting pass after a segment was removed.
     * The solver appends a path when it closes or its directed continuation fails. A
     * path that consumes the complete input without either event is not emitted.
     *
     * @param {object} bound Repaired face bound.
     * @param {(first: object, last: object) => boolean} isClosed2d Pcurve closure predicate.
     * @returns {object[]} Emitted connected wires.
     */
    static splitWireAfterRemovedSegments(bound, isClosed2d) {
        const edges = bound.edges ?? []
        const used = new Set()
        const wires = []
        for (let index = 0; index < edges.length; index += 1) {
            if (used.has(index)) {
                continue
            }
            const first = edges[index]
            const chain = [first]
            used.add(index)
            let last = first
            for (let step = 1; step < edges.length; step += 1) {
                const nextIndex = edges.findIndex((edge, candidate) => candidate >= 1 && !used.has(candidate) && edge.startVertexId === last.endVertexId)
                if (nextIndex === -1) {
                    wires.push({ ...bound, edges: chain })
                    break
                }
                last = edges[nextIndex]
                chain.push(last)
                used.add(nextIndex)
                if (last.endVertexId === first.startVertexId && isClosed2d(first, last)) {
                    wires.push({ ...bound, edges: chain })
                    break
                }
            }
            if (used.size === edges.length) {
                break
            }
        }
        return wires
    }

    /**
     * Appends one topological edge and its second seam occurrence.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {Set<unknown>} used Used used by the operation.
     * @param {Set<unknown>} seamEdges Seam edges used by the operation.
     * @returns {void}
     */
    static #appendEdge(chain, edge, used, seamEdges) {
        chain.push(edge)
        if (seamEdges.has(edge.id)) {
            chain.push(PlanarWireGraph.#reverseEdge(edge))
        }
        used.add(edge.id)
    }

    /**
     * Finds the two singly used vertices of a connected chain, or its shared closure vertex.
     * @param {object[]} edges Edges used by the operation.
     * @returns {unknown} Value produced by the current chain endpoints.
     */
    static #findChainEndpoints(edges) {
        const uses = new Map()
        for (const edge of edges) {
            for (const vertex of [edge.startVertexId, edge.endVertexId]) {
                uses.set(vertex, (uses.get(vertex) ?? 0) + 1)
            }
        }
        const endpoints = [...uses].filter(([_vertex, count]) => count === 1).map(([vertex]) => vertex)
        return endpoints.length >= 2 ? endpoints : [edges[0].startVertexId, edges[0].startVertexId]
    }

    /**
     * Applies wire loop repair's wire reordering on the collected occurrences.
     * @param {object[]} edges Edges used by the operation.
     * @param {number|undefined} sourceScale Source scale used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #reorderConnectedWire(edges, sourceScale) {
        // Wire intersection repair supplies physical coordinates. Earlier graph splits still
        // carry document coordinates and may have retained a healed working vertex.
        const order = PcurveWireOrder.resolveSpatialWireOrder(
            edges.map((edge) => PlanarWireGraph.#workingVertex(edge.start, sourceScale)),
            edges.map((edge) => PlanarWireGraph.#workingVertex(edge.end, sourceScale))
        )
        if (order.length !== edges.length) {
            return edges
        }
        return order.map((index) => (index > 0 ? edges[index - 1] : PlanarWireGraph.#reverseEdge(edges[-index - 1])))
    }

    /**
     * Returns the wire order check vertex in the transfer's working length unit.
     * @param {number[]} point XYZ position in document coordinates, possibly with a retained working point.
     * @param {number|undefined} scale Document-to-working length factor. An undefined factor uses document coordinates.
     * @returns {number[]} XYZ coordinates in the space used by wire order check.
     */
    static #workingVertex(point, scale) {
        if (scale === undefined) {
            return point
        }
        // Reuse the working-space vertex when it is available. Rescaling the
        // document point can introduce a second rounding step before wire order check.
        return WorkingPoint.read(point, scale) ?? (scale === 1 ? point : point.map((value) => value * scale))
    }

    /**
     * Reverses the topological occurrence without changing the underlying curve.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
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
}

/**
 * Creates transferred planar edge adaptors in working units before topology repair.
 * STEP edge sense establishes the ordered projection vertices; 3D edge parameter adjustment can
 * then change their curve interval without changing those topology vertices.
 *
 * @param {object} face Planar topology face.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options] Document transfer units.
 * @param {boolean} [areaOnly=false] Whether signed wire area is the only consumer.
 * @returns {object[][]} Oriented wire edge adaptors with shared vertex objects.
 */
export function transferPlanarFaceWires(face, options = {}, areaOnly = false) {
    const scale = options.lengthUnitScale ?? 1
    const plane = AnalyticGeometry.describeSurface(face.surface.entity)
    const computedPlane = { ...plane, origin: plane.origin.map((value) => value * scale) }
    const vertices = options.transferVertices ?? new Map()
    /**
     * Gets one shared vertex in working units.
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
    return face.bounds.map((bound) => {
        const occurrences = bound.sameSense === false ? bound.edges.toReversed().map(reverseOccurrence) : bound.edges
        return occurrences.map((edge) => {
            const polygon = transferPolyloopLine(edge, plane, scale)
            const { sourceCurve, curve, range, value3d } = polygon ?? transferParametricEdge(edge, options)
            const reversed = polygon?.reversed ?? !edge.curveMatchesEdgeOrientation
            // When the edge and pcurve share their parameterization, evaluate the 3D curve
            // directly. This evaluation is independent of the adaptor's cached polynomial.
            /** Evaluates the unadapted 3D curve support for shared parameterization intersection points. */
            const directValue3d =
                curve?.type === 'bspline_curve'
                    ? (parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
                    : value3d
            let orderedVertices, projectionVertices
            if (!areaOnly) {
                orderedVertices = [vertex(edge.startVertexId, edge.start), vertex(edge.endVertexId, edge.end)]
                // Topology repair has already repaired shared owner pcurve endpoints before
                // this later planar intersection stage constructs its local adaptors.
                for (const [index, vertex] of orderedVertices.entries()) {
                    vertex.tolerance = Math.max(vertex.tolerance, (edge.vertexTolerances?.[index] ?? 0) * scale)
                }
                projectionVertices = reversed ? orderedVertices.toReversed() : orderedVertices
            }
            // Geometric projection first projects the 3D poles onto the plane, then
            // Curve projection converts those poles to UV. Omitting the first operation
            // perturbs near-tangent intersection parameters even for coplanar input.
            const projection =
                curve?.type === 'bspline_curve'
                    ? buildPlanarBsplinePcurve(
                          curve,
                          computedPlane,
                          { adaptorBounds: range },
                          StepMeshingScope.capturePrivateStepGeometryInput(sourceCurve)
                      )
                    : null
            // Planar pcurve projection projects the complete analytic curve before
            // evaluating its pcurve. Projecting individual 3D samples loses that
            // retained conic's parameterization and coefficient arithmetic.
            const analyticProjection =
                polygon?.pcurve ?? PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(sourceCurve, plane, { lengthUnitScale: scale }, { adaptorBounds: range })
            const projected = projection?.pcurve ?? (analyticProjection?.type === 'bspline_curve' ? analyticProjection : null)
            const value2d =
                projection?.evaluateUv ?? analyticProjection?.evaluateUv ?? ((parameter) => AnalyticGeometry.projectToSurface(computedPlane, directValue3d(parameter)))
            // Outer boundary test uses signed wire area on a single wire.
            // Its local 2D curve adaptor needs the range and pcurve, without a
            // vertex-tolerance pass or 3D endpoints for the wire explorer.
            if (areaOnly) {
                return { curve: projected, curveType: curve?.type ?? 'line', radius: curve?.radius, range, value2d, reversed }
            }
            const adaptor = projected
                ? {
                      ...projected,
                      value: projection?.evaluateUv ?? analyticProjection.evaluateUv,
                      /**
                       * Computes derivatives for wire transfer.
                       * @param {number} parameter Parameter on the input curve, in its own parameterization.
                       * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
                       */
                      derivatives: (parameter) => {
                          // Second derivative uses local adaptor boundaries and permits extrapolation.
                          const [point, d1, d2] = BsplineCurve.evaluateDerivatives(projected, parameter, 2, {
                              clampParameter: false,
                              adaptorBounds: range
                          })
                          return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                      }
                  }
                : null
            for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                const projectedPoint = directValue3d(range[endpoint])
                const vertex = projectionVertices[endpoint]
                vertex.tolerance = Math.max(
                    vertex.tolerance,
                    Math.hypot(...projectedPoint.map((value, axis) => value - vertex.point[axis])) * 1.000001
                )
            }
            return {
                id: edge.id,
                sourceEdge: edge,
                spatialCurve: curve,
                sourcePlane: plane,
                curve:
                    adaptor ??
                    (analyticProjection?.type === 'line'
                        ? {
                              ...analyticProjection,
                              value: analyticProjection.evaluateUv,
                              /**
                               * Evaluates the exact derivatives of the retained planar line.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {{ point: unknown, d1: unknown, d2: number[] }} Value.
                               */
                              derivatives(parameter) {
                                  return { point: analyticProjection.evaluateUv(parameter), d1: analyticProjection.direction, d2: [0, 0] }
                              }
                          }
                        : null),
                pcurve: adaptor ?? analyticProjection,
                curveType: curve?.type ?? 'line',
                radius: curve?.radius,
                range,
                value3d: directValue3d,
                value2d,
                vertices: orderedVertices,
                reversed,
                sharedParameter: edge.sharedParameter !== false,
                scale
            }
        })
    })
}

/**
 * Reverses a STEP bound occurrence into the forward face traversal.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseOccurrence(edge) {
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

const LINEAR_COINCIDENCE_TOLERANCE = 1e-7

/**
 * Retains STEP's confused vertices and removes collapsed planar curve edges.
 * STEP edge loop transfer binds coincident vertices before constructing its edges.
 * Edge construction marks a closed interval degenerate when its midpoint is also
 * within linear tolerance. Planar transfer removes supplied pcurves; topology repair removes
 * these degenerate edges without a pcurve before the mesh visitor sees the wire.
 * @param {object[]} faces Faces in transfer order sharing vertex/edge identities.
 * @param {object} [options={}] Working scale and projection precision.
 * @returns {object[]} Faces with transferred vertex identities and retained edges.
 */
export function transferPlanarDegenerateEdges(faces, options = {}) {
    const scale = options.lengthUnitScale ?? 1
    const vertices = new Map()
    const aliases = new Map()
    const removed = new Set()
    const retainedRanges = new Map()
    const translatedEdges = new Set()
    /**
     * Resolves the vertex currently bound by topology transfer context.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    function canonical(id) {
        while (aliases.has(id)) {
            id = aliases.get(id)
        }
        return id
    }
    for (const face of faces) {
        if (AnalyticGeometry.describeSurface(face.surface?.entity)?.type !== 'plane') {
            continue
        }
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                // Polygon loop transfer has its own point/edge construction path.
                if (!edge.curve || ![edge.startVertexId, edge.endVertexId].every(Number.isFinite)) {
                    continue
                }
                const ids =
                    edge.curveMatchesEdgeOrientation === false
                        ? [edge.endVertexId, edge.startVertexId]
                        : [edge.startVertexId, edge.endVertexId]
                const points = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                const firstBound = vertices.has(ids[0])
                const lastBound = vertices.has(ids[1])
                ids.forEach((id, index) => {
                    if (!vertices.has(id)) {
                        vertices.set(id, points[index])
                    }
                })
                const first = canonical(ids[0])
                const last = canonical(ids[1])
                if (workingDistance(vertices.get(first), vertices.get(last), scale) > LINEAR_COINCIDENCE_TOLERANCE) {
                    continue
                }
                if (first !== last) {
                    // STEP edge loop transfer keeps an already translated endpoint when
                    // only one was bound; with both bound it rebinds Vend to Vstart.
                    if (!lastBound || firstBound) {
                        aliases.set(last, first)
                    } else {
                        aliases.set(first, last)
                    }
                }
                const transfer = transferParametricEdge(edge, options)
                if (!transfer.curve) {
                    continue
                }
                const [lower, upper] = transfer.range
                const firstPoint = transfer.value3d(lower)
                const lastPoint = transfer.value3d(upper)
                const midpoint = transfer.value3d((lower + upper) / 2)
                if (
                    workingDistance(firstPoint, lastPoint) <= LINEAR_COINCIDENCE_TOLERANCE &&
                    workingDistance(firstPoint, midpoint) < LINEAR_COINCIDENCE_TOLERANCE
                ) {
                    removed.add(edge.id)
                } else if (ids[0] !== ids[1]) {
                    // Edge construction from a 3D curve uses the original STEP Cartesian points
                    // when the translated vertices are the same. Keep that range
                    // independently of the canonical topology point.
                    const dimensional = ['line', 'parabola'].includes(AnalyticGeometry.describeCurve(edge.curve)?.type)
                    retainedRanges.set(
                        edge.id,
                        transfer.range.map((value) => (dimensional ? value / scale : value))
                    )
                }
            }
            // STEP edge loop transfer's second pass joins confused adjacent vertices
            // before any edge of this wire is constructed. Unlike wire connectivity repair,
            // this rebinds to an existing endpoint without averaging its position.
            for (let index = 0; index < bound.edges.length; index += 1) {
                const previous = bound.edges[index]
                const next = bound.edges[(index + 1) % bound.edges.length]
                if ([previous.startVertexId, previous.endVertexId].some((id) => [next.startVertexId, next.endVertexId].includes(id))) {
                    continue
                }
                const first = canonical(previous.endVertexId),
                    last = canonical(next.startVertexId)
                if (first === last) {
                    continue
                }
                if (!vertices.has(first) || !vertices.has(last)) {
                    continue
                }
                if (
                    workingDistance(vertices.get(first), vertices.get(last), scale) >
                    Math.max(LINEAR_COINCIDENCE_TOLERANCE, (options.modelPrecision ?? 0) * scale)
                ) {
                    continue
                }
                if (!translatedEdges.has(previous.id)) {
                    aliases.set(first, last)
                } else if (!translatedEdges.has(next.id)) {
                    aliases.set(last, first)
                }
            }
            for (const edge of bound.edges) {
                translatedEdges.add(edge.id)
            }
        }
    }
    if (!aliases.size && !removed.size) {
        return faces
    }
    return faces.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            ...(AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'cone' && bound.edges.length === 1 && removed.has(bound.edges[0].id)
                ? { loopType: 'vertex', vertex: bound.edges[0].start, vertexId: bound.edges[0].startVertexId }
                : {}),
            edges: bound.edges
                .filter((edge) => !removed.has(edge.id))
                .map((edge) => {
                    const startVertexId = canonical(edge.startVertexId)
                    const endVertexId = canonical(edge.endVertexId)
                    const range = retainedRanges.get(edge.id)
                    if (startVertexId === edge.startVertexId && endVertexId === edge.endVertexId && !range) {
                        return edge
                    }
                    return {
                        ...edge,
                        startVertexId,
                        endVertexId,
                        start: vertices.get(startVertexId) ?? edge.start,
                        end: vertices.get(endVertexId) ?? edge.end,
                        ...(range ? { transferredParameterRange: range } : {})
                    }
                })
        }))
    }))
}

/**
 * Computes 3D distance after the actual coordinate transfer, before subtraction.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} last Last sequence in the calculation.
 * @param {number} [scale=1] Multiplier between the source and working coordinate spaces.
 * @returns {number} Value.
 */
function workingDistance(first, last, scale = 1) {
    const delta = first.map((value, axis) => value * scale - last[axis] * scale)
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}

/** Orders planar wire segments by connected endpoints. */
export class PlanarWireOrder {
    static #SQUARED_COINCIDENCE_TOLERANCE = 1e-14

    /**
     * Reorders planar edge occurrences by 3D endpoint proximity.
     * The solver compares four possible joins, closes nearer loops, then inserts those
     * loops into one traversal using their endpoint gaps. Ties retain scan order.
     *
     * @param {object[]} edges Ordered graph edges with working-unit start/end points.
     * @returns {object[]} Reordered and, where required, reversed occurrences.
     */
    static reorderPlanarWire(edges) {
        if (edges.length < 2) {
            return edges
        }
        const used = new Set([0])
        const loops = []
        let sequence = [1]
        let first = edges[0].start
        let last = edges[0].end
        while (used.size < edges.length) {
            let selected = null
            for (let index = 0; index < edges.length; index += 1) {
                if (used.has(index)) {
                    continue
                }
                const edge = edges[index]
                const gaps = [PlanarWireOrder.#distanceSquared(last, edge.start), PlanarWireOrder.#distanceSquared(first, edge.end),
                    PlanarWireOrder.#distanceSquared(last, edge.end), PlanarWireOrder.#distanceSquared(first, edge.start)]
                const tail = gaps[0] <= gaps[2] ? 0 : 2
                const head = gaps[1] <= gaps[3] ? 1 : 3
                const join = Math.abs(gaps[tail] - gaps[head]) < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE
                    ? Math.min(tail, head)
                    : gaps[tail] <= gaps[head] ? tail : head
                if (!selected || (selected.distance > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE || join < selected.join) &&
                    (gaps[join] < selected.distance || (gaps[join] === selected.distance || gaps[join] < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) && join < selected.join)) {
                    selected = { index, join, distance: gaps[join] }
                }
            }
            const { index, join, distance } = selected
            const edge = edges[index]
            if (distance <= 2.2250738585072014e-308 || distance < PlanarWireOrder.#distanceSquared(first, last)) {
                if (join === 0 || join === 2) {
                    sequence.push((index + 1) * (join === 0 ? 1 : -1))
                    last = join === 0 ? edge.end : edge.start
                } else {
                    sequence.unshift((index + 1) * (join === 1 ? 1 : -1))
                    first = join === 1 ? edge.start : edge.end
                }
            } else {
                loops.push(sequence)
                sequence = [index + 1]
                first = edge.start
                last = edge.end
            }
            used.add(index)
        }
        loops.push(sequence)
        const order = PlanarWireOrder.#joinLoops(loops, edges)
        return order.map((index) => index > 0 ? edges[index - 1] : PlanarWireOrder.#reverseEdge(edges[-index - 1]))
    }

    /**
     * Inserts each remaining loop at the closest ordered pair of gaps.
     * @param {number[][]} loops Input loops supplying `shift`, `splice`.
     * @param {unknown} edges Edges used by the operation.
     * @returns {number[]|undefined} Value produced by the current operation.
     */
    static #joinLoops(loops, edges) {
        const main = loops.shift()
        while (loops.length) {
            let selected = null
            for (let loopIndex = 0; loopIndex < loops.length; loopIndex += 1) {
                const loop = loops[loopIndex]
                let loopChoice = null
                for (let current = 0; current < loop.length; current += 1) {
                    const start = PlanarWireOrder.#endpoint(loop[current], false, edges)
                    const end = PlanarWireOrder.#endpoint(loop[(current + loop.length - 1) % loop.length], true, edges)
                    let edgeChoice = null
                    for (let target = 0; target < main.length && edgeChoice?.distance !== 0; target += 1) {
                        const mainStart = PlanarWireOrder.#endpoint(main[target], true, edges)
                        const mainEnd = PlanarWireOrder.#endpoint(main[(target + 1) % main.length], false, edges)
                        const directDistance = PlanarWireOrder.#distanceSquared(start, mainStart) + PlanarWireOrder.#distanceSquared(end, mainEnd)
                        let reverseDistance = PlanarWireOrder.#distanceSquared(start, mainEnd) + PlanarWireOrder.#distanceSquared(end, mainStart)
                        if (directDistance < PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE || directDistance < 2 * reverseDistance) {
                            reverseDistance = directDistance
                        }
                        const distance = Math.min(directDistance, reverseDistance)
                        if (!edgeChoice || distance < edgeChoice.distance && Math.abs(edgeChoice.distance - distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                            edgeChoice = { distance, direct: directDistance <= reverseDistance, target }
                        }
                    }
                    if (!loopChoice || edgeChoice.distance < loopChoice.distance && Math.abs(loopChoice.distance - edgeChoice.distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                        loopChoice = { ...edgeChoice, current }
                    }
                }
                if (!selected || loopChoice.distance < selected.distance && Math.abs(selected.distance - loopChoice.distance) > PlanarWireOrder.#SQUARED_COINCIDENCE_TOLERANCE) {
                    selected = { ...loopChoice, loopIndex }
                }
            }
            const loop = loops.splice(selected.loopIndex, 1)[0]
            const insertion = loop.map((_edge, index) => loop[(selected.current + index) % loop.length] * (selected.direct ? 1 : -1))
            main.splice(selected.target + 1, 0, ...insertion)
        }
        return main
    }

    /**
     * Resolves an endpoint of one signed, one-based edge occurrence.
     * @param {number} index Zero-based index in the current sequence.
     * @param {boolean} last Last flag in the calculation.
     * @param {object[]} edges Edges used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #endpoint(index, last, edges) {
        const edge = edges[Math.abs(index) - 1]
        return last === (index > 0) ? edge.end : edge.start
    }

    /**
     * Reverses one topological occurrence without altering the retained source curve range.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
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
     * Computes squared point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #distanceSquared(first, second) {
        return first.reduce((sum, value, axis) => sum + (value - second[axis]) * (value - second[axis]), 0)
    }
}

/** Classifies and orients wire groups for planar faces. */
export class PlanarWireOrientation {
    /**
     * Classifies containment and material side to orient a face with multiple wires.
     * Each other wire is classified by its edge midpoints; disjoint wire boxes are
     * skipped. Both infinite-point classification and reverse containment matter.
     *
     * @param {object[]} bounds Graph bounds containing intermediate edge adaptors.
     * @param {boolean[]} [reversals] Face-relative reversals from this wire orientation correction call.
     * @returns {object[]} Oriented graph bounds in original wire order.
     */
    static orientWires(bounds, reversals = PlanarWireOrientation.resolveWireDisposition(bounds).reversed) {
        return bounds.map((bound, index) => (reversals[index] ? { ...bound, edges: bound.edges.toReversed().map(PlanarWireOrientation.#reverseEdge) } : bound))
    }

    /**
     * Classify the current working bounds once. Wire orientation correction
     * chooses their orientations and fills wire indexing for the later face partitioning.
     * @param {object[]} bounds Wire occurrences with curve adaptors.
     * @returns {{groups: number[][], reversed: boolean[]}} Face partitions and the orientation of each wire.
     */
    static resolveWireDisposition(bounds) {
        const wires = bounds.map((bound) =>
            bound.edges.map((edge) => ({
                ...edge.geometryTransfer,
                id: edge.id,
                startVertexId: edge.startVertexId,
                endVertexId: edge.endVertexId,
                reversed: edge.geometryTransfer?.reversed ?? !edge.curveMatchesEdgeOrientation
            }))
        )
        return resolveFaceWireDisposition(wires)
    }

    /**
     * Reverses the occurrence without changing its physical curve or vertex identities.
     * Tolerances belong to those vertices, so both endpoint snapshots follow the swap.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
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
}

/**
 * Builds an oriented traversal without publishing a rebuilt wire.
 * Topology repair retains the original occurrence storage when a repair makes no changes.
 * @param {object} face Source face and original STEP orientation.
 * @returns {object} Private forward working-wire view, or unchanged nonplanar face.
 */
export function buildPlanarWorkingWires(face) {
    if (face.surface?.type !== 'PLANE') {
        return face
    }
    return {
        ...face,
        pcurveTransferBounds: face.pcurveTransferBounds ?? face.bounds,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            sameSense: true,
            localWireOrientation: 'forward',
            edges: PlanarWireReversal.resolveWireReversal(face, bound) ? bound.edges.toReversed().map(reverseEdge) : bound.edges
        }))
    }
}

/**
 * Composes one edge occurrence into the local forward wire.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseEdge(edge) {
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
