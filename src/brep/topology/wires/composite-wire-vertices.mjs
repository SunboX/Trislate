import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { TransferredEdgeRange } from '../../transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../transfer/line-direction.mjs'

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
