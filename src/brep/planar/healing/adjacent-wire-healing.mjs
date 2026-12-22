import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { intersectPlanarLineResult } from './line-line-intersections.mjs'
import { intersectMonotonePcurveWithLine } from '../../pcurves/monotone-pcurve-line-intersections.mjs'
import { intersectPlanarLineCircle } from './line-circle-intersections.mjs'
import { intersectPlanarLineConic } from './line-conic-intersections.mjs'
import { CurvePolygonLatticeCache } from '../../intersections/polygon-lattice-cache.mjs'
import { SharedVertexSeparation } from './shared-vertex-separation.mjs'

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
