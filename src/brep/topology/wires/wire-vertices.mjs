import { bsplineCompactKnotCount } from '../../curves/bspline-knots.mjs'
import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { TransferredEdgeRange } from '../../transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../transfer/step-meshing-scope.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { SurfaceChart } from '../../../mesh/sampler/general/surface-chart.mjs'

/**
 * Computes the fourfold intersection sample count budget shared by
 * Curve sampling and UV face classifier setup.
 * @param {import('./types.mjs').WirePcurveAdaptor} edge Bounded pcurve adaptor.
 * @returns {number} Number of sample parameters, including both endpoints.
 */
export function wireSampleCount(edge) {
    if (edge.curveType === 'line') {
        return 2
    }
    let count = 20
    if (edge.curveType === 'bspline_curve') {
        count = Math.min(300, Math.max(2, bsplineCompactKnotCount(edge.curve) * edge.curve.degree))
    } else if (edge.curveType === 'circle' && edge.radius > 1) {
        count = Math.max(count, Math.trunc((edge.range[1] - edge.range[0]) / 0.283079))
    }
    return count > 2 ? count * 4 : count
}

/**
 * Computes signed wire area with the curve sampling budget.
 * @param {import('./types.mjs').WirePcurveAdaptor[]} edges Stored pcurve adaptors in forward-face traversal order.
 * @returns {number} Signed area, including the closing segment.
 */
export function pcurveWireArea(edges) {
    let firstU, firstV, previousU, previousV
    let area = 0
    let coordinates = new Float64Array(0)
    for (const edge of edges) {
        const [lower, upper] = edge.range
        const count = wireSampleCount(edge)
        const step = (upper - lower) / (count - 1)
        const sampleCount = Math.trunc(count)
        if (coordinates.length < sampleCount * 2) {
            coordinates = new Float64Array(sampleCount * 2)
        }
        // Curve sampling appends each 2D point by value before signed wire area
        // reverses the completed sequence. Keep the same ascending point evaluation calls
        // even when an adaptor reuses its evaluation buffer.
        const valueInto = edge.value2dInto
        for (let index = 0; index < sampleCount; index += 1) {
            const parameter = index === count - 1 ? upper : lower + step * index
            if (valueInto) {
                valueInto(parameter, coordinates, index * 2)
            } else {
                const uv = edge.value2d(parameter)
                coordinates[index * 2] = uv[0]
                coordinates[index * 2 + 1] = uv[1]
            }
        }
        const stride = edge.reversed ? -2 : 2
        let offset = edge.reversed ? (sampleCount - 1) * 2 : 0
        for (let index = 0; index < sampleCount; index += 1) {
            const u = coordinates[offset]
            const v = coordinates[offset + 1]
            if (firstU === undefined) {
                firstU = previousU = u
                firstV = previousV = v
            }
            area += ((previousU - u) * (previousV + v)) / 2
            previousU = u
            previousV = v
            offset += stride
        }
    }
    return firstU === undefined ? 0 : area + ((previousU - firstU) * (previousV + firstV)) / 2
}

/** Heals shared composite endpoints and restores their working coordinates. */
export class CompositeWireVertices {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    static #MIN_VECTOR_NORM = 2.2250738585072014e-308

    /**
     * Applies translated composite-curve edge construction vertices and wire connectivity repair before meshing.
     *
     * Composite curve transfer runs wire reordering followed by wire connectivity repair
     * on independently created curve edges. Adjacent vertex tolerances are combined
     * in descending joint order; the stored source-curve intervals stay unchanged.
     * @param {object[]} faces Topology faces in document coordinates.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Transfer context.
     * @returns {void}
     */
    static healWireVertices(faces, settings) {
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const precision = (Number(settings.modelPrecision) || CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE / scale) * scale
        if (!faces.some((face) => face.sourceKind === 'curve_bounded_surface' && !face.compositeVerticesHealed)) {
            return
        }
        // Composite curve transfer's edge construction creates independent topology records after the other STEP
        // faces have been collected. Their healed vertices already occupy part of this ID space.
        let nextVertexId = -1
        for (const face of faces) {
            for (const bound of face.bounds ?? []) {
                if (bound.startVertexId <= nextVertexId) {
                    nextVertexId = bound.startVertexId - 1
                }
                if (bound.endVertexId <= nextVertexId) {
                    nextVertexId = bound.endVertexId - 1
                }
                for (const edge of bound.edges ?? []) {
                    if (edge.startVertexId <= nextVertexId) {
                        nextVertexId = edge.startVertexId - 1
                    }
                    if (edge.endVertexId <= nextVertexId) {
                        nextVertexId = edge.endVertexId - 1
                    }
                }
            }
        }
        /**
         * Creates one edge construction vertex, with identity shared by subsequent replacements.
         * @param {unknown} point Point used for this evaluation or geometric test.
         * @param {number} [tolerance] Comparison tolerance in the same space as the tested values.
         * @returns {{ id: number, point: unknown, tolerance: number }} Value.
         */
        const vertex = (point, tolerance = CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE) => ({ id: nextVertexId--, point, tolerance })
        for (const face of faces) {
            if (face.sourceKind !== 'curve_bounded_surface' || face.compositeVerticesHealed) {
                continue
            }
            for (const bound of face.bounds ?? []) {
                const records = (bound.edges ?? []).map((edge) => {
                    const points = CompositeWireVertices.#resolveCompositeEdgeEndpoints(edge, scale)
                    const closed = CompositeWireVertices.#distance(points[0], points[1]) <= CompositeWireVertices.#LINEAR_COINCIDENCE_TOLERANCE
                    // Edge construction shares the natural curve-first vertex before the
                    // COMPOSITE_CURVE_SEGMENT sense reverses its edge occurrence.
                    const first = vertex(closed && edge.curveMatchesEdgeOrientation === false ? points[1] : points[0])
                    const last = closed ? first : vertex(points[1])
                    return { edge, first, last }
                })
                if (!records.length) {
                    continue
                }
                const order = PcurveWireOrder.resolveSpatialWireOrder(
                    records.map((record) => record.first.point),
                    records.map((record) => record.last.point)
                )
                const ordered = order.map((signedIndex) => {
                    const record = records[Math.abs(signedIndex) - 1]
                    return signedIndex > 0 ? record : { ...record, first: record.last, last: record.first, reversed: true }
                })
                if (ordered.length !== records.length) {
                    continue
                }
                const stop = bound.compositeClosed === false ? 1 : 0
                for (let index = ordered.length - 1; index >= stop; index -= 1) {
                    const previous = ordered[(index + ordered.length - 1) % ordered.length]
                    const current = ordered[index]
                    const first = previous.last
                    const second = current.first
                    if (first === second) {
                        continue
                    }
                    const gap = CompositeWireVertices.#distance(first.point, second.point)
                    if (gap > precision) {
                        continue
                    }
                    const combined =
                        gap <= CompositeWireVertices.#MIN_VECTOR_NORM
                            ? current.first === current.last
                                ? second
                                : first
                            : CompositeWireVertices.#combineVertices(first, second, gap, vertex)
                    for (const record of ordered) {
                        if (record.first === first || record.first === second) {
                            record.first = combined
                        }
                        if (record.last === first || record.last === second) {
                            record.last = combined
                        }
                    }
                }
                bound.edges = ordered.map((record) => {
                    const edge = record.edge
                    if (record.reversed) {
                        edge.sameSense = !edge.sameSense
                        edge.curveMatchesEdgeOrientation = !edge.curveMatchesEdgeOrientation
                    }
                    edge.start = WorkingPoint.retain(record.first.point.map((value) => value / scale), record.first.point, scale)
                    edge.end = WorkingPoint.retain(record.last.point.map((value) => value / scale), record.last.point, scale)
                    // Keep edge construction/wire connectivity repair's authoritative vertex coordinates
                    // serializable: division into source units cannot always be
                    // inverted exactly when a worker later exports the same vertex.
                    edge.compositeWorkingVertices = {
                        scale,
                        points: [[edge.start, record.first.point], [edge.end, record.last.point]]
                    }
                    edge.startVertexId = record.first.id
                    edge.endVertexId = record.last.id
                    edge.transferredVertexTolerances = [record.first.tolerance / scale, record.last.tolerance / scale]
                    return edge
                })
            }
            face.compositeVerticesHealed = true
        }
    }

    /**
     * Restores unchanged transferred composite vertices after worker cloning.
     * @param {object} face Curve-bounded topology with serializable vertex provenance.
     * @param {number} scale Working units per source length unit.
     * @returns {void}
     */
    static restoreWorkingVertices(face, scale) {
        for (const bound of face.bounds ?? []) {
            for (const occurrence of bound.edges ?? []) {
                const retained = occurrence.compositeWorkingVertices
                if (retained?.scale !== scale) {
                    continue
                }
                for (const [point, working] of retained.points) {
                    if (point.every((value, axis) => value === working[axis] / scale)) {
                        WorkingPoint.retain(point, working, scale)
                    }
                }
            }
        }
    }

    /**
     * Resolves edge construction's curve-evaluated endpoints after transfer, before vertex joining.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`, `start`, `end`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current composite edge endpoints.
     */
    static #resolveCompositeEdgeEndpoints(edge, scale) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (!curve || !range || !['line', 'circle', 'ellipse', 'bspline_curve'].includes(curve.type)) {
            return [edge.start, edge.end].map((point) => point.map((value) => value * scale))
        }
        const working =
            curve.type === 'bspline_curve'
                ? {
                      ...curve,
                      controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale))
                  }
                : {
                      ...curve,
                      origin: curve.origin.map((value) => value * scale),
                      ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
                      ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
                      ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
                  }
        return range.map((parameter) =>
            curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(working, parameter)
                : CurveGeometry.evaluatePoint(working, curve.type === 'line' ? parameter * scale : parameter)
        )
    }

    /**
     * Encloses both vertices in a single tolerance ball and checks the tolerance limit.
     * @param {object} first First operand with `tolerance`, `point`.
     * @param {object} second Second operand with `tolerance`, `point`.
     * @param {number} gap Gap used by the operation.
     * @param {(point: unknown, tolerance?: number) => { id: number, point: unknown, tolerance: number }} vertex Vertex used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #combineVertices(first, second, gap, vertex) {
        let point
        let tolerance
        if (gap + second.tolerance <= first.tolerance) {
            point = first.point.slice()
            tolerance = first.tolerance
        } else if (gap + first.tolerance <= second.tolerance) {
            point = second.point.slice()
            tolerance = second.tolerance
        } else {
            tolerance = 0.5 * (gap + first.tolerance + second.tolerance)
            const shift = gap > 0 ? (second.tolerance - first.tolerance) / gap : 0
            point = first.point.map((value, axis) => 0.5 * ((1 - shift) * value + (1 + shift) * second.point[axis]))
        }
        return vertex(point, 1.0001 * tolerance)
    }

    /**
     * Computes the 3D distance in component order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}

/**
 * Removes edges that a wire walks out and straight back.
 *
 * Both walks follow one curve in opposite directions and enclose nothing, so the wire bounds the same face without them. The seam of a
 * closed surface looks the same in space. Its walks lie one period apart, because the wire turns around the surface between them. A wire
 * without its seam bounds the same face only when another wire turns around the surface as well.
 */
export class RetracedEdges {
    /** Steps along a curved edge. A full turn then takes less than half a period per step. */
    static #STEPS = 8

    /**
     * Removes all such pairs from a wire. Pairs can enclose other pairs like the branches of a tree.
     * @param {{surface?: {entity?: object}, bounds: {edges?: object[]}[], representationPrecision?: number}} face Face of the wire.
     * @param {{edges: object[]}} bound Bound of the face whose edges form a closed wire, each starting at the end of the preceding one.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {void} The bound gets a shorter list of edges. It keeps its list when the wire has no such pair, consists of nothing else or
     *     needs the pair as its seam.
     */
    static remove(face, bound, settings) {
        const { edges } = bound
        if (edges.length < 3 || !edges.some((edge, index) => RetracedEdges.#isPair(edges.at(index - 1), edge))) {
            return
        }
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (!surface) {
            return
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const chart = new SurfaceChart(surface, Number(face.representationPrecision ?? settings.modelPrecision) || 1e-3 / scale)
        /**
         * Tests whether two successive edges can leave the wire. A pair that ends at a pole is the seam of a cap in nearly all files.
         * @param {object} first Edge towards the point at which the wire turns back.
         * @param {object} second Edge from there.
         * @returns {boolean} Whether they are both walks along a curve that ends at a regular point.
         */
        const isSpike = (first, second) => RetracedEdges.#isPair(first, second) && chart.poleAt(first.end) === null
        const kept = []
        for (const edge of edges) {
            if (kept.length > 0 && isSpike(kept.at(-1), edge)) {
                kept.pop()
            } else {
                kept.push(edge)
            }
        }
        let start = 0
        while (kept.length - start > 1 && isSpike(kept.at(-1), kept[start])) {
            kept.pop()
            start += 1
        }
        const rest = kept.slice(start)
        if (rest.length === 0 || rest.length === edges.length) {
            return
        }
        const others = face.bounds.filter((other) => other !== bound && other.edges?.length > 0)
        if (
            !RetracedEdges.#turnsAround(rest, chart, settings) ||
            others.some((other) => RetracedEdges.#turnsAround(other.edges, chart, settings))
        ) {
            bound.edges = rest
        }
    }

    /**
     * Tests whether the second edge walks back along the first one. Two different straight edges between the same vertices do so as well.
     * @param {object} first Edge of a wire.
     * @param {object} second Next edge of the wire.
     * @returns {boolean} Whether both walks follow the same curve in opposite directions.
     */
    static #isPair(first, second) {
        if (first.startVertexId !== second.endVertexId || first.endVertexId !== second.startVertexId) {
            return false
        }
        if (first.id === second.id) {
            return first.curveMatchesEdgeOrientation !== second.curveMatchesEdgeOrientation
        }
        return first.curveType === 'LINE' && second.curveType === 'LINE' && first.startVertexId !== first.endVertexId
    }

    /**
     * Tests whether a wire turns around a closed surface instead of returning to its start in the parameter plane.
     * @param {object[]} edges Edges of the closed wire in document units.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {boolean} Whether its ends lie at least one period apart.
     */
    static #turnsAround(edges, chart, settings) {
        if (chart.periods.every((period) => period === null)) {
            return false
        }
        const start = chart.project(edges[0].start)
        let end = start
        for (const edge of edges) {
            for (const point of RetracedEdges.#trace(edge, settings)) {
                end = chart.continueFrom(chart.project(point), end)
            }
        }
        return chart.periods.some((period, axis) => period !== null && Math.abs(end[axis] - start[axis]) > 0.5 * period)
    }

    /**
     * Collects points along an edge.
     * @param {object} edge Edge occurrence.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} settings Working units and precision of the document.
     * @returns {number[][]} Points after the start in the direction of the wire in document units, ending with the end of the edge.
     */
    static #trace(edge, settings) {
        if (edge.curveType === 'LINE') {
            return [edge.end]
        }
        const { curve, range, value3d } = transferParametricEdge(edge, settings)
        const steps = Math.max(RetracedEdges.#STEPS, curve?.controlPoints?.length ?? 0)
        const scale = Number(settings.lengthUnitScale) || 1
        const [first, last] = edge.curveMatchesEdgeOrientation ? range : range.toReversed()
        const points = Array.from({ length: steps - 1 }, (unused, index) =>
            value3d(first + ((last - first) * (index + 1)) / steps).map((value) => value / scale)
        )
        return [...points, edge.end]
    }
}

/**
 * Applies wire connectivity repair in descending junction order.
 * STEP representation reader uses max(read precision, maximum read precision), whose
 * default maximum is one working millimetre.
 * @param {object[]} faces Transferred shape faces sharing STEP vertex identities.
 * @param {object} options Working scale and read precision.
 * @returns {object[]} Faces with shared topology replacement-style vertex replacements.
 */
export function healConnectedWireVertices(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const maximum = Math.max(1, (Number(options.modelPrecision) || 1e-7 / scale) * scale)
    const vertices = new Map()
    const replacements = new Map()
    let identity = -1
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                for (const [index, id] of [edge.startVertexId, edge.endVertexId].entries()) {
                    identity = Math.min(identity, id - 1)
                    const point = index === 0 ? edge.start : edge.end
                    const tolerance = Math.max(1e-7, (edge.vertexTolerances?.[index] ?? 0) * scale)
                    if (!vertices.has(id)) {
                        vertices.set(id, { id, point: point.map((value) => value * scale), tolerance })
                    } else {
                        vertices.get(id).tolerance = Math.max(vertices.get(id).tolerance, tolerance)
                    }
                }
            }
        }
    }
    /**
     * Resolves the current shared vertex after earlier junction replacements.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(id) {
        let value = vertices.get(id)
        while (replacements.has(value)) {
            value = replacements.get(value)
        }
        return value
    }
    for (const face of faces) {
        if (!['PLANE', 'CYLINDRICAL_SURFACE'].includes(face.surface?.type)) {
            continue
        }
        for (const bound of face.bounds ?? []) {
            const reverseBound = bound.sameSense === false
            let edges = reverseBound ? bound.edges.toReversed() : bound.edges
            if (
                bound.physicalWireReplacements &&
                edges.some((edge, index) => {
                    const previous = edges[(index + edges.length - 1) % edges.length]
                    return (reverseBound ? previous.startVertexId : previous.endVertexId) !== (reverseBound ? edge.endVertexId : edge.startVertexId)
                })
            ) {
                // Ordered wire data prepends edges of a reversed wire. Once a
                // Topology replacement child wire is flattened, that storage order can have
                // gaps even when the physical wire is connected. Wire reordering
                // precedes wire connectivity repair; retain the stored order for meshing.
                const starts = edges.map((edge) => vertex(reverseBound ? edge.endVertexId : edge.startVertexId).point)
                const ends = edges.map((edge) => vertex(reverseBound ? edge.startVertexId : edge.endVertexId).point)
                const order = PcurveWireOrder.resolveSpatialWireOrder(starts, ends)
                if (order.length === edges.length) {
                    edges = order.map((signed) => {
                        const edge = edges[Math.abs(signed) - 1]
                        return signed > 0 ? edge : { startVertexId: edge.endVertexId, endVertexId: edge.startVertexId }
                    })
                }
            }
            for (let index = edges.length - 1; index >= 0; index -= 1) {
                const current = edges[index],
                    previous = edges[(index + edges.length - 1) % edges.length]
                const first = vertex(reverseBound ? previous.startVertexId : previous.endVertexId)
                const second = vertex(reverseBound ? current.endVertexId : current.startVertexId)
                if (first === second) {
                    continue
                }
                const gap = distance(first.point, second.point)
                if (gap > maximum) {
                    continue
                }
                let combined
                if (gap <= 2.2250738585072014e-308) {
                    combined = vertex(current.startVertexId) === vertex(current.endVertexId) ? second : first
                } else {
                    const sphere = combineOrderedVertices(first, second, gap)
                    combined = { id: identity--, ...sphere }
                }
                if (first !== combined) {
                    replacements.set(first, combined)
                }
                if (second !== combined) {
                    replacements.set(second, combined)
                }
            }
        }
    }
    if (!replacements.size) {
        return faces
    }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                const first = vertex(edge.startVertexId),
                    last = vertex(edge.endVertexId)
                if (first === vertices.get(edge.startVertexId) && last === vertices.get(edge.endVertexId)) {
                    continue
                }
                // Edge copy with replacement vertices retains the existing curve interval.
                const transfer = transferParametricEdge(edge, options)
                edge.transferredParameterRange = transfer.range.map((value) => (transfer.curve?.type === 'line' ? value / scale : value))
                edge.workingParameterRange = transfer.range.slice()
                edge.workingParameterScale = scale
                edge.startVertexId = first.id
                edge.endVertexId = last.id
                edge.start = first.point.map((value) => value / scale)
                edge.end = last.point.map((value) => value / scale)
                edge.vertexTolerances = [first.tolerance / scale, last.tolerance / scale]
                WorkingPoint.retainEdgeVertices(edge, [first.point, last.point], scale)
            }
        }
    }
    return faces
}

/**
 * Applies vertex merging's enclosing spheres and 1.0001 guard.
 * @param {{ point: number[], tolerance: number }} first First sequence with `tolerance`, `point`.
 * @param {object} second Second operand with `tolerance`, `point`.
 * @param {number} gap Gap used by the operation.
 * @returns {{ point: unknown, tolerance: number }} Value.
 */
export function combineOrderedVertices(first, second, gap) {
    let point, tolerance
    if (gap + second.tolerance <= first.tolerance) {
        point = first.point.slice()
        tolerance = first.tolerance
    } else if (gap + first.tolerance <= second.tolerance) {
        point = second.point.slice()
        tolerance = second.tolerance
    } else {
        tolerance = 0.5 * (gap + first.tolerance + second.tolerance)
        const shift = gap > 0 ? (second.tolerance - first.tolerance) / gap : 0
        point = first.point.map((value, axis) => 0.5 * ((1 - shift) * value + (1 + shift) * second.point[axis]))
    }
    return { point, tolerance: tolerance * 1.0001 }
}

/**
 * Computes 3D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
