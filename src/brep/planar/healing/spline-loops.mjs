import { PlanarCurveIntersections } from '../../intersections/curve-intersections.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { findPlanarSelfIntersectionParameters } from './self-intersections.mjs'
import { transferCurveGeometry } from '../../transfer/parametric-edge-transfer.mjs'
import { transferPlanarFaceWires } from '../wires/wire-transfer.mjs'
import { trimMatchingDomainPcurve } from '../../../mesh/sampler/pcurves/matching-domains.mjs'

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
