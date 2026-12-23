import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { intersectPlanarLineResult, intersectPlanarLineCircle, intersectPlanarLineConic } from './edge-intersections.mjs'
import { intersectMonotonePcurveWithLine } from '../../pcurves/retained-owner-pcurve.mjs'
import { CurvePolygonLatticeCache } from '../../intersections/curve-polygons.mjs'

/**
 * Proves that neighbouring wire edges cross at most within the tolerance of their shared vertex.
 *
 * Almost all neighbours only touch at that vertex, so the wire repair can skip their complete curve
 * intersection. The test looks for a straight UV line through the joint that keeps the two pcurves on
 * opposite sides. A clamped B-spline starts at its first control point. If the second control point has
 * the distance D from the line and no later one is closer, the curve has at least the distance
 * D * (1 - B) there, where B is the first basis function. B only decreases with the distance from the
 * joint, so its value at a probe parameter next to the vertex bounds the complete rest of the curve. If
 * that bound exceeds the gap at the joint and the error of a computed crossing, every crossing lies
 * between vertex and probe.
 */
export class SharedVertexSeparation {
    // The probe is placed about half the permitted 3D deviation away from the vertex. Both ends of the
    // probed interval must stay clearly inside that deviation.
    static #PROBE_FRACTION = 0.5
    static #PERMITTED_FRACTION = 0.9
    // Edges whose ends are not farther apart than this multiple of the deviation may be nearly closed.
    // The distance of their ends then says nothing about the length of the probed interval.
    static #SMALLEST_CHORD = 10
    // The intersectors accept curve points up to 1e-10 apart and roots with a parameter error of 1e-10.
    // The distance includes a margin for the endpoints of short tangent intervals.
    static #CROSSING_DISTANCE = 3e-10
    static #CROSSING_PARAMETER = 1e-10
    // The wire repair accepts crossings up to this distance beyond the ends of a line.
    static #LINE_EXTENSION = 1e-9

    /**
     * Tests whether a pair needs the complete intersection of a B-spline pcurve with a line or another B-spline.
     * Lines meet other lines and circles in closed form, and the repair does not intersect any other pair.
     * @param {{pcurve?: {type?: string}}} first Edge that ends at the joint.
     * @param {{pcurve?: {type?: string}}} second Edge that starts at the joint.
     * @returns {boolean} Whether `isIsolated` can replace the intersection of this pair.
     */
    static supports(first, second) {
        const firstType = first.pcurve?.type
        const secondType = second.pcurve?.type
        return firstType === 'bspline_curve'
            ? secondType === 'bspline_curve' || secondType === 'line'
            : firstType === 'line' && secondType === 'bspline_curve'
    }

    /**
     * Tests whether all crossings of two neighbouring pcurves lie within a 3D distance of their shared vertex.
     * @param {object} first Edge that ends at the joint, with `pcurve`, `range`, `vertices`, `value2d` and `value3d`.
     * @param {number} end Parameter of the joint on the first edge.
     * @param {object} second Edge that starts at the joint, with the same fields.
     * @param {number} start Parameter of the joint on the second edge.
     * @param {number[]} vertex Working XYZ position of the shared vertex.
     * @param {number} deviation Permitted distance of a crossing from the vertex, in working units.
     * @returns {boolean} True only when no crossing can lie farther away. False leaves the question open.
     */
    static isIsolated(first, end, second, start, vertex, deviation) {
        const a = SharedVertexSeparation.#probe(first, end, deviation)
        if (a === null) {
            return false
        }
        const b = SharedVertexSeparation.#probe(second, start, deviation)
        // The pcurves alone decide about the separation. Only a separated pair needs points of its 3D curves.
        return (
            b !== null &&
            SharedVertexSeparation.#areSeparated(a, b) &&
            SharedVertexSeparation.#staysNear(first, end, a.parameter, vertex, deviation) &&
            SharedVertexSeparation.#staysNear(second, start, b.parameter, vertex, deviation)
        )
    }

    /**
     * Tests whether a line through the joint separates two edges from their probe parameters on.
     * @param {import('./types.mjs').VertexProbe} a Description of the first edge.
     * @param {import('./types.mjs').VertexProbe} b Description of the second edge.
     * @returns {boolean} Whether every crossing of the pcurves lies between joint and probe on both edges.
     */
    static #areSeparated(a, b) {
        const gapU = a.u - b.u
        const gapV = a.v - b.v
        const error =
            Math.sqrt(gapU * gapU + gapV * gapV) +
            SharedVertexSeparation.#CROSSING_DISTANCE +
            SharedVertexSeparation.#CROSSING_PARAMETER * Math.max(a.speed, b.speed)
        if (a.spline === null || b.spline === null) {
            const line = a.spline === null ? a : b
            const spline = a.spline === null ? b : a
            // The normal of the line, pointing to the side of the spline. An extension of the line stays on it.
            const sine = line.directionU * spline.directionV - line.directionV * spline.directionU
            const u = sine < 0 ? line.directionV : -line.directionV
            const v = sine < 0 ? -line.directionU : line.directionU
            if (SharedVertexSeparation.#staysBeyond(spline, u, v, error, line.distance - error)) {
                return true
            }
        }
        // The difference of the two unit directions separates a corner evenly and also a smooth joint.
        const u = a.directionU - b.directionU
        const v = a.directionV - b.directionV
        const length = Math.sqrt(u * u + v * v)
        const extended = a.spline === null || b.spline === null ? error + SharedVertexSeparation.#LINE_EXTENSION : error
        return (
            length > 0 &&
            SharedVertexSeparation.#staysBeyond(a, u / length, v / length, extended, Infinity) &&
            SharedVertexSeparation.#staysBeyond(b, -u / length, -v / length, extended, Infinity)
        )
    }

    /**
     * Tests whether joint and probe are clearly within the permitted 3D distance of the shared vertex.
     * @param {object} edge Edge occurrence with `value3d`.
     * @param {number} joint Parameter of the shared vertex.
     * @param {number} parameter Probe parameter.
     * @param {number[]} vertex Working XYZ position of the shared vertex.
     * @param {number} deviation Permitted distance from the vertex, in working units.
     * @returns {boolean} Whether both curve points lie within the reduced distance.
     */
    static #staysNear(edge, joint, parameter, vertex, deviation) {
        const limit = SharedVertexSeparation.#PERMITTED_FRACTION * deviation
        return (
            SharedVertexSeparation.#squaredDistance(edge.value3d(joint), vertex) <= limit * limit &&
            SharedVertexSeparation.#squaredDistance(edge.value3d(parameter), vertex) <= limit * limit
        )
    }

    /**
     * Describes one edge at the joint and at a probe parameter shortly beyond it.
     * @param {object} edge Edge occurrence with `pcurve`, `range`, `vertices` and `value2d`.
     * @param {number} joint Parameter of the shared vertex, one of the two range limits.
     * @param {number} deviation Permitted distance from the vertex, in working units.
     * @returns {import('./types.mjs').VertexProbe|null} Description, or null when the edge does not allow the test.
     */
    static #probe(edge, joint, deviation) {
        const { pcurve, range, vertices } = edge
        const chord = Math.sqrt(SharedVertexSeparation.#squaredDistance(vertices[0].point, vertices[1].point))
        if (!(chord > SharedVertexSeparation.#SMALLEST_CHORD * deviation)) {
            return null
        }
        const forward = joint === range[0]
        const step = (SharedVertexSeparation.#PROBE_FRACTION * deviation * (range[1] - range[0])) / chord
        const parameter = forward ? joint + step : joint - step
        if (pcurve.type !== 'line') {
            return SharedVertexSeparation.#probeSpline(edge, forward, joint, parameter, step)
        }
        const [u, v] = edge.value2d(joint)
        const point = edge.value2d(parameter)
        const distance = Math.sqrt((point[0] - u) * (point[0] - u) + (point[1] - v) * (point[1] - v))
        // The stored direction is exact along the whole line, unlike the difference of two close points.
        const [directionU, directionV] = pcurve.direction
        const length = Math.sqrt(directionU * directionU + directionV * directionV)
        const divisor = forward ? length : -length
        return distance > 0 && length > 0
            ? {
                  spline: null,
                  forward,
                  parameter,
                  u,
                  v,
                  directionU: directionU / divisor,
                  directionV: directionV / divisor,
                  distance,
                  share: 1,
                  speed: distance / step
              }
            : null
    }

    /**
     * Describes the end of a B-spline from its first two control points and its first basis function.
     * @param {object} edge Edge occurrence with `value2d` and a `pcurve` that has `controlPoints`, `knotVector`, `degree` and optional `weights`.
     * @param {boolean} forward Whether the joint is the lower limit of the edge range.
     * @param {number} joint Parameter of the shared vertex.
     * @param {number} parameter Probe parameter.
     * @param {number} step Parameter distance between joint and probe.
     * @returns {import('./types.mjs').VertexProbe|null} Description, or null when the convex hull property does not apply to this end.
     */
    static #probeSpline(edge, forward, joint, parameter, step) {
        const spline = edge.pcurve
        const { controlPoints, knotVector, degree, weights } = spline
        const lastKnot = knotVector.length - 1
        // Only at a clamped domain limit does the curve start at a control point.
        if (joint !== knotVector[forward ? 0 : lastKnot] || joint !== knotVector[forward ? degree : lastKnot - degree]) {
            return null
        }
        const span = Math.abs(knotVector[forward ? degree + 1 : lastKnot - degree - 1] - joint)
        const lastPoint = controlPoints.length - 1
        const origin = controlPoints[forward ? 0 : lastPoint]
        const next = controlPoints[forward ? 1 : lastPoint - 1]
        const legU = next[0] - origin[0]
        const legV = next[1] - origin[1]
        const distance = Math.sqrt(legU * legU + legV * legV)
        if (!(span > 0) || !(distance > 0)) {
            return null
        }
        // In the first knot span the first basis function is a power of the remaining fraction. It is zero afterwards.
        const remaining = Math.max(0, 1 - step / span)
        let basis = 1
        for (let index = 0; index < degree; index += 1) {
            basis *= remaining
        }
        let share = 1 - basis
        let speed = (degree * distance) / span
        if (weights) {
            const own = weights[forward ? 0 : lastPoint]
            let smallest = Infinity
            for (let index = forward ? 1 : 0; index < (forward ? lastPoint + 1 : lastPoint); index += 1) {
                smallest = Math.min(smallest, weights[index])
            }
            if (!(own > 0) || !(smallest > 0)) {
                return null
            }
            // The smallest weight of all other control points gives the largest rational value of that function.
            share = (smallest * share) / (own * basis + smallest * share)
            speed *= weights[forward ? 1 : lastPoint - 1] / own
        }
        const [u, v] = edge.value2d(joint)
        return { spline, forward, parameter, u, v, directionU: legU / distance, directionV: legV / distance, distance, share, speed }
    }

    /**
     * Tests whether an edge can only meet the separating line between joint and probe.
     * @param {import('./types.mjs').VertexProbe} probe Description of the edge.
     * @param {number} u First component of the unit normal, pointing to the side of this edge.
     * @param {number} v Second component of that normal.
     * @param {number} error Distance that a computed crossing may have from the separating line.
     * @param {number} reach Permitted distance along the separating line between the joint and a point of the
     *     edge no farther than `error` from that line. Infinity when it does not matter.
     * @returns {boolean} Whether the edge crosses nothing on the other side of the line beyond its probe parameter.
     */
    static #staysBeyond(probe, u, v, error, reach) {
        const nearest = probe.distance * (probe.directionU * u + probe.directionV * v)
        if (!(nearest * probe.share > error)) {
            return false
        }
        if (probe.spline === null) {
            return true
        }
        // A curve point is a weighted mean of the control points. If no control point is displaced along the line
        // by more than a multiple of its distance from the line, the same multiple bounds every curve point.
        const { controlPoints } = probe.spline
        const last = controlPoints.length - 1
        const origin = controlPoints[probe.forward ? 0 : last]
        for (let index = 1; index <= last; index += 1) {
            const point = controlPoints[probe.forward ? index : last - index]
            const deltaU = point[0] - origin[0]
            const deltaV = point[1] - origin[1]
            const distance = index === 1 ? nearest : u * deltaU + v * deltaV
            if (!(distance >= nearest) || !(Math.abs(u * deltaV - v * deltaU) * error <= reach * distance)) {
                return false
            }
        }
        return true
    }

    /**
     * Computes the squared distance of two XYZ points.
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Squared distance.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}

/** Updates vertex tolerances when adjacent planar wires meet. */
export class AdjacentPlanarWireHealing {
    /**
     * Checks adjacent planar edges for intersections and repairs
     * their shared vertex by adjusting its tolerance on the retained 2D and 3D curves.
     * All geometry and vertex tolerances use working units; shared maps use source units.
     * @param {object[][]} wires Forward working wires after endpoint tolerance checks.
     * @param {{repairPrecision?: number, modelPrecision?: number}} settings repair precision in source units.
     * @param {{scale: number, edgeToleranceById: Map<number, number>, vertexToleranceById: Map<number, number>,
     *     replacedVertexIds?: Set<number>}} state
     *     Shared source-unit tolerance maps, updated in place, and the conversion to working units.
     * @param {function(number): number} [lackingTolerance] Maps working tolerance to a UV gap on the first valid crossing.
     *     Defaults to twice the tolerance.
     * @returns {Set<number>} Bounds whose working wire was rebuilt.
     */
    static healPlanarAdjacentWireTolerances(wires, settings, state, lackingTolerance = (tolerance) => 2 * tolerance) {
        const changed = new Set()
        const scale = state.scale
        const precision = (settings.repairPrecision ?? settings.modelPrecision ?? 1e-3 / scale) * scale
        // Every edge meets its predecessor and its successor. This pass updates only tolerances,
        // so each retained 2D curve adaptor and its uniform intersection lattice serve both pairs.
        const intersector = { adaptors: new Map(), lattices: new CurvePolygonLatticeCache() }
        /**
         * Reads the current tolerance in working units, including any earlier repair in this pass.
         * @param {{id: number}} edge Occurrence of the shared edge in the current wire.
         * @returns {number} Working edge tolerance bounded below by linear tolerance.
         */
        const edgeTolerance = (edge) => Math.max(1e-7, (state.edgeToleranceById.get(edge.id) ?? 0) * scale)
        /**
         * Resolves the distance from the shared vertex below which a crossing needs no repair.
         * @param {object} first Edge that ends at the joint.
         * @param {object} second Edge that starts at the joint.
         * @param {number} tolerance Larger tolerance of the two vertex records at the joint.
         * @returns {number} Permitted deviation in working units.
         */
        const permittedDeviation = (first, second, tolerance) =>
            Math.min(
                tolerance,
                Math.max(
                    first.sharedParameter === false ? tolerance : edgeTolerance(first),
                    second.sharedParameter === false ? tolerance : edgeTolerance(second),
                    precision
                )
            )
        /**
         * Tests whether the two pcurve ends at a joint leave a gap.
         * @param {object} first Edge that ends at the joint.
         * @param {number} end Joint parameter on the first edge.
         * @param {object} second Edge that starts at the joint.
         * @param {number} start Joint parameter on the second edge.
         * @param {number} tolerance Larger tolerance of the two vertex records at the joint.
         * @returns {boolean} Whether the UV distance reaches the gap limit of this support.
         */
        const lacksConnection = (first, end, second, start, tolerance) => {
            const tolerance2d = lackingTolerance(tolerance)
            return AdjacentPlanarWireHealing.#squaredDistance(first.value2d(end), second.value2d(start)) >= tolerance2d * tolerance2d
        }
        for (const [boundIndex, wire] of wires.entries()) {
            if (wire.length < 2) {
                continue
            }
            let previousFirst = null
            let previousSecond = null
            let crossings
            for (let index = 0; index < wire.length; index += 1) {
                const first = wire[(index + wire.length - 1) % wire.length]
                const second = wire[index]
                const [oppositeFirst, vertex] = first.vertices
                const [otherVertex, oppositeLast] = second.vertices
                if (
                    !AdjacentPlanarWireHealing.#compareVertices(vertex, otherVertex) ||
                    [first, second].some((edge) => edge.range[1] - edge.range[0] <= 1e-9)
                ) {
                    continue
                }
                const end = first.range[first.reversed ? 0 : 1]
                const start = second.range[second.reversed ? 1 : 0]
                if (SharedVertexSeparation.supports(first, second)) {
                    // A connected pair whose crossings all stay within the permitted deviation passes
                    // the checks below without any change, so its intersections are not needed.
                    const tolerance = Math.max(vertex.tolerance, otherVertex.tolerance)
                    if (
                        SharedVertexSeparation.isIsolated(
                            first,
                            end,
                            second,
                            start,
                            vertex.point,
                            permittedDeviation(first, second, tolerance)
                        ) &&
                        !lacksConnection(first, end, second, start, tolerance)
                    ) {
                        continue
                    }
                }
                let lacking
                let threshold
                let previousRanges = [Infinity, Infinity]
                // Edge intersection check calls 2D curve intersection in wire
                // order, even at the closing joint. The next joint can therefore request the
                // very same ordered pair. This pass only changes tolerances, so the two trims,
                // pcurves and fixed intersector precision remain valid across the two calls.
                const closing = index === 0
                const orderedFirst = closing ? second : first
                const orderedSecond = closing ? first : second
                if (orderedFirst !== previousFirst || orderedSecond !== previousSecond) {
                    crossings = AdjacentPlanarWireHealing.#intersections(orderedFirst, orderedSecond, intersector)
                    previousFirst = orderedFirst
                    previousSecond = orderedSecond
                }
                // Each joint still tests its own vertices and reads the updated tolerances.
                for (const crossing of crossings) {
                    if (crossing[2] !== 1 && crossing[3] !== 1) {
                        continue
                    }
                    const parameters = closing ? [crossing[1], crossing[0]] : [crossing[0], crossing[1]]
                    if (
                        parameters.some(
                            (parameter, axis) =>
                                parameter < [first, second][axis].range[0] - 1e-9 || parameter > [first, second][axis].range[1] + 1e-9
                        )
                    ) {
                        continue
                    }
                    const points = [first.value3d(parameters[0]), second.value3d(parameters[1])]
                    const intersection = points[0].map((value, axis) => 0.5 * (value + points[1][axis]))
                    const deviation = Math.max(
                        AdjacentPlanarWireHealing.#squaredDistance(points[0], vertex.point),
                        AdjacentPlanarWireHealing.#squaredDistance(points[1], vertex.point)
                    )
                    // Check for a gap once per adjacent pair, after
                    // the first in-range middle crossing. Endpoint contacts need no surface resolutions.
                    if (lacking === undefined) {
                        const tolerance = Math.max(vertex.tolerance, otherVertex.tolerance)
                        threshold = permittedDeviation(first, second, tolerance)
                        lacking = lacksConnection(first, end, second, start, tolerance)
                    }
                    if (
                        !(deviation > threshold * threshold || lacking) ||
                        (AdjacentPlanarWireHealing.#compareVertices(oppositeFirst, oppositeLast) &&
                            deviation >= AdjacentPlanarWireHealing.#squaredDistance(intersection, oppositeFirst.point))
                    ) {
                        continue
                    }
                    const ranges = [
                        Math.abs(first.range[first.reversed ? 1 : 0] - parameters[0]),
                        Math.abs(second.range[second.reversed ? 0 : 1] - parameters[1])
                    ]
                    if (ranges.every((range, axis) => range > previousRanges[axis])) {
                        continue
                    }
                    const radius = 0.5 * Math.sqrt(AdjacentPlanarWireHealing.#squaredDistance(points[0], points[1]))
                    let target = 1.0001 * (Math.sqrt(AdjacentPlanarWireHealing.#squaredDistance(vertex.point, intersection)) + radius)
                    if (target > vertex.tolerance) {
                        const local = [
                            radius + AdjacentPlanarWireHealing.#localDeviation(first, intersection, vertex.point, parameters[0], end),
                            radius + AdjacentPlanarWireHealing.#localDeviation(second, intersection, vertex.point, start, parameters[1])
                        ]
                        const maximum = Math.max(...local)
                        if (globalThis.process?.env?.TRACE_CAD_ADJACENT_WIRE_REPAIRS === '1') {
                            console.error(
                                'TRACE_ADJACENT_WIRE_REPAIR',
                                JSON.stringify({
                                    edges: [first.id, second.id],
                                    parameters,
                                    edgeEnds: [end, start],
                                    intersection,
                                    radius,
                                    oldTolerance: vertex.tolerance,
                                    newTolerance: target,
                                    edgeTolerances: local
                                })
                            )
                        }
                        // The default maximum repair tolerance is one working unit.
                        if (maximum < 1 && maximum < target) {
                            if ([first, second].some((edge, axis) => edgeTolerance(edge) < local[axis])) {
                                for (const [axis, edge] of [first, second].entries()) {
                                    const tolerance = 1.000001 * local[axis]
                                    state.edgeToleranceById.set(edge.id, Math.max(edgeTolerance(edge), tolerance) / scale)
                                    for (const endpoint of edge.vertices) {
                                        AdjacentPlanarWireHealing.#updateVertex(endpoint, tolerance, state)
                                    }
                                }
                                changed.add(boundIndex)
                            }
                            target = 1.000001 * maximum
                        }
                    }
                    if (target <= 1) {
                        previousRanges = ranges
                        if (vertex.tolerance < target) {
                            AdjacentPlanarWireHealing.#updateVertex(vertex, target, state)
                            AdjacentPlanarWireHealing.#updateVertex(otherVertex, target, state)
                            changed.add(boundIndex)
                        }
                    }
                }
            }
        }
        return changed
    }

    /**
     * Selects the conic or general parametric intersector in its ordered argument direction.
     * @param {object} first First operand with pcurve, `range`.
     * @param {object} second Second operand with pcurve, `range`.
     * @param {{adaptors: Map<object, object>, lattices: CurvePolygonLatticeCache}} intersector Adaptors and polygon lattices
     * of the current wire pass, keyed by its edge occurrences; extended here.
     * @returns {number[][]} Parameter pairs followed by both 2D intersection results positions, in intersector argument order.
     */
    static #intersections(first, second, intersector) {
        const line = first.pcurve?.type === 'line' ? first : second.pcurve?.type === 'line' ? second : null
        const other = line === first ? second : first
        let result
        if (first.pcurve?.type === 'line' && second.pcurve?.type === 'line') {
            const result = intersectPlanarLineResult(first.pcurve, first.range, second.pcurve, second.range)
            if (!result) {
                return []
            }
            // Wire analysis selects the last endpoint of an overlap when its
            // first endpoint lies in the middle of either participating curve.
            const selected = result.kind === 'segment' && (result.pos1 === 1 || result.pos2 === 1) ? result.last : result
            return [[selected.u1, selected.u2, selected.pos1, selected.pos2]]
        }
        if (line && other.pcurve?.type === 'bspline_curve') {
            const roots = intersectMonotonePcurveWithLine(other.pcurve, other.range, line.pcurve)
            if (roots !== null) {
                result = roots
                    .map((parameter) => {
                        const uv = AdjacentPlanarWireHealing.#parametricAdaptor(other).value(parameter)
                        const projected =
                            (uv[0] - line.pcurve.origin[0]) * line.pcurve.direction[0] +
                            (uv[1] - line.pcurve.origin[1]) * line.pcurve.direction[1]
                        return [
                            projected,
                            parameter,
                            AdjacentPlanarWireHealing.#position(projected, line.range),
                            AdjacentPlanarWireHealing.#position(parameter, other.range)
                        ]
                    })
                    .filter(([parameter]) => parameter >= line.range[0] - 1e-9 && parameter <= line.range[1] + 1e-9)
                return line === first ? result : result.map(([a, b, pa, pb]) => [b, a, pb, pa])
            }
        }
        if (line && other.pcurve?.type === 'circle') {
            result = intersectPlanarLineCircle(line.pcurve, line.range, other.pcurve, other.range)
        } else if (line && ['hyperbola', 'parabola'].includes(other.pcurve?.type)) {
            result = intersectPlanarLineConic(line.pcurve, line.range, other.pcurve, other.range).map(([a, b]) => [
                a,
                b,
                AdjacentPlanarWireHealing.#position(a, line.range),
                AdjacentPlanarWireHealing.#position(b, other.range)
            ])
        } else if (
            [first, second].every((edge) => ['line', 'bspline_curve'].includes(edge.pcurve?.type)) &&
            [first, second].some((edge) => edge.pcurve.type === 'bspline_curve')
        ) {
            let bounded = null
            const { points } = PlanarCurveIntersections.intersect(
                AdjacentPlanarWireHealing.#retainedAdaptor(first, intersector.adaptors),
                first.range,
                AdjacentPlanarWireHealing.#retainedAdaptor(second, intersector.adaptors),
                second.range,
                {
                    polygonLattices: intersector.lattices,
                    /**
                     * Wire analysis reads segments after isolated points, considering one endpoint per segment.
                     * @param {unknown[]} start Start used by the operation.
                     * @param {unknown} end End used by the operation.
                     * @returns {void}
                     */
                    onSegmentEndpoints(start, end) {
                        bounded ??= []
                        bounded.push(start[2] === 1 || start[3] === 1 ? end : start)
                    }
                }
            )
            return bounded ? points.concat(bounded) : points
        } else {
            return []
        }
        return line === first ? result : result.map(([a, b, pa, pb]) => [b, a, pb, pa])
    }

    /**
     * Reuses one parametric adaptor per edge occurrence for the whole wire pass. A stable adaptor
     * identity lets both adjacent pairs share the edge's polygon lattice; the adaptor is never written.
     * @param {object} edge Edge occurrence of the current wire pass.
     * @param {Map<object, object>} adaptors Adaptors created earlier in this pass, keyed by occurrence; extended here.
     * @returns {object} The edge's retained curve adaptor or its line adaptor.
     */
    static #retainedAdaptor(edge, adaptors) {
        let adaptor = adaptors.get(edge)
        if (adaptor === undefined) {
            adaptor = AdjacentPlanarWireHealing.#parametricAdaptor(edge)
            adaptors.set(edge, adaptor)
        }
        return adaptor
    }

    /**
     * Adapts an exact line to the existing polygon/root intersector.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`, pcurve, `value2d`.
     * @returns {object} Value.
     */
    static #parametricAdaptor(edge) {
        if (edge.curve) {
            return edge.curve
        }
        return {
            ...edge.pcurve,
            value: edge.value2d,
            /**
             * Evaluates a retained line's exact derivatives.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: unknown, d1: unknown, d2: number[] }} Value.
             */
            derivatives(parameter) {
                return { point: edge.value2d(parameter), d1: edge.pcurve.direction, d2: [0, 0] }
            }
        }
    }

    /**
     * Classifies a conic intersection's endpoint transition.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @returns {number} Value.
     */
    static #position(parameter, range) {
        return Math.abs(parameter - range[0]) <= 1e-10 ? 0 : Math.abs(parameter - range[1]) <= 1e-10 ? 2 : 1
    }

    /**
     * Accepts identical vertices or points within either vertex tolerance.
     * @param {object} first First operand with `id`, `point`, `tolerance`.
     * @param {object} second Second operand with `id`, `point`, `tolerance`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #compareVertices(first, second) {
        return (
            first.id === second.id ||
            AdjacentPlanarWireHealing.#squaredDistance(first.point, second.point) <= Math.max(first.tolerance, second.tolerance) ** 2
        )
    }

    /**
     * Enlarges the shared transferred vertex and its source-unit topology repair context.
     * @param {object} vertex Input vertex supplying `id`, `tolerance`.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {object} state Working state shared by this operation with `vertexToleranceById`, `replacedVertexIds`, `scale`.
     * @returns {void} Updates the supplied state.
     */
    static #updateVertex(vertex, tolerance, state) {
        state.replacedVertexIds?.add(vertex.id)
        vertex.tolerance = Math.max(vertex.tolerance, tolerance)
        state.vertexToleranceById.set(vertex.id, Math.max(state.vertexToleranceById.get(vertex.id) ?? 0, vertex.tolerance / state.scale))
    }

    /**
     * Measures local deviation at nine interior points along the connector line.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `value3d`.
     * @param {unknown[]} intersection Intersection used by the operation.
     * @param {unknown[]} vertex Vertex used by the operation.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @returns {number} Value.
     */
    static #localDeviation(edge, intersection, vertex, first, last) {
        const connector = vertex.map((value, axis) => value - intersection[axis])
        const magnitude = Math.sqrt(Vector3.dot(connector, connector))
        if (!(magnitude > 0)) {
            return Infinity
        }
        const direction = connector.map((value) => value / magnitude)
        const step = (last - first) / 10
        let maximum = 0
        for (let index = 1; index < 10; index += 1) {
            const point = edge.value3d(first + index * step)
            const offset = point.map((value, axis) => value - intersection[axis])
            const cross = [
                offset[1] * direction[2] - offset[2] * direction[1],
                offset[2] * direction[0] - offset[0] * direction[2],
                offset[0] * direction[1] - offset[1] * direction[0]
            ]
            maximum = Math.max(maximum, Math.sqrt(Vector3.dot(cross, cross)))
        }
        return maximum
    }

    /**
     * Computes squared point distance in two or three dimensions.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} last Last sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, last) {
        return first.reduce((sum, value, axis) => sum + (value - last[axis]) * (value - last[axis]), 0)
    }
}
