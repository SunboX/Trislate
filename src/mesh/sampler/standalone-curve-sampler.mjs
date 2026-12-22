import { StepEdgeGeometry } from '../../brep/topology/wires/edge-curves.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from './bspline/rails/tangential-deflection.mjs'
import { AnalyticCurveTessellation } from './ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { CurveBounds } from './geometry/bounds/curve-geometry-bounds.mjs'
import { BoundsMath } from './geometry/bounds/bounds-utils.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from './bands/circular-rail-parameters.mjs'
import { adjustPeriodicParameterRange } from '../../brep/curves/periodic-parameter-range.mjs'
import { transferParametricEdge } from '../../brep/transfer/parametric-edge-transfer.mjs'
import { isStepLineTransferValid } from '../../brep/transfer/line-direction.mjs'
import { resolveAuxiliaryTrimmedLineEndpoints } from '../bounds/auxiliary-trimmed-line.mjs'
import { DEFAULT_ANGULAR_DEFLECTION, DEFAULT_LINEAR_DEFLECTION } from '../settings/step-meshing-parameters.mjs'
import { sampleNonperiodicConicWithTangentialDeflection } from './sampling/nonperiodic-conic-edge.mjs'

/** Samples standalone STEP curve and edge occurrences. */
export class StandaloneCurveSampling {
    /**
     * Samples the finite 3D curves explicitly owned by a STEP geometric set.
     * Each composite segment keeps its own stroke, so gaps and rejected members never acquire a connecting line.
     * @param {object} entity Linked STEP geometric-set member.
     * @param {object} settings STEP meshing parameters with absolute lengths in source units and an optional plane-angle factor.
     * @returns {number[][][]} Oriented polylines in source coordinates.
     */
    static sampleCurve(entity, settings = {}) {
        const edges = []
        StandaloneCurveSampling.#collectCurveEdges(entity, false, settings, new Set(), edges)
        if (!edges.length) {
            return []
        }
        const samplingSettings = {
            ...settings,
            angularDeflection: settings.angularDeflection ?? DEFAULT_ANGULAR_DEFLECTION,
            linearDeflection: StandaloneCurveSampling.#resolveWireDeflection(edges, settings)
        }
        const strokes = []
        for (const edge of edges) {
            const points = StandaloneCurveSampling.#sampleEdge(edge, samplingSettings)
            if (points.length > 1 && points.every(StandaloneCurveSampling.#isFinitePoint)) {
                strokes.push(edge.reversed ? points.reverse() : points)
            }
        }
        return strokes
    }

    /**
     * Samples one edge from an edge-based wireframe. Edge construction from a 3D curve
     * projects its two vertices onto the support before 3D edge parameter adjustment adjusts the interval.
     * A long spline control polygon or an infinite line therefore contributes only the owned span.
     * @param {object} entity Linked EDGE_CURVE.
     * @param {boolean} forward Whether the wire occurrence follows the edge's own orientation.
     * @param {object} settings STEP meshing tolerances and output-unit scale.
     * @returns {number[][][]} An independently indexed, finite stroke in source coordinates.
     */
    static sampleEdge(entity, forward, settings) {
        const edge = StepEdgeGeometry.describeCurve(entity, forward)
        if (!edge) {
            return []
        }
        const basis = AnalyticGeometry.describeCurve(edge.curve)
        const scale = settings.lengthUnitScale ?? 1
        const coincident = edge.start.every((value, axis) => value === edge.end[axis])
        if (basis.type === 'line') {
            return !coincident && isStepLineTransferValid(basis, scale) ? [[edge.start, edge.end]] : []
        }
        if (coincident && !basis.periodic && basis.type !== 'circle' && basis.type !== 'ellipse') {
            if (basis.type !== 'bspline_curve') {
                return []
            }
            // 3D edge parameter adjustment accepts a tolerance-closed spline. A coincident vertex pair
            // on an open support must not turn into a stroke spanning its natural domain.
            const first = CurveGeometry.evaluatePoint(basis, basis.domain[0])
            const last = CurveGeometry.evaluatePoint(basis, basis.domain[1])
            if (Math.hypot(...first.map((value, axis) => value - last[axis])) > (settings.modelPrecision ?? 1e-3 / scale)) {
                return []
            }
        }
        const { range, sourceCurve } = transferParametricEdge(edge, settings, basis)
        if (!range.every(Number.isFinite) || range[0] === range[1]) {
            return []
        }
        // Parabola uses a length parameter. The existing standalone sampler works
        // in the source representation's units, including its retained curve interval.
        const factor = basis.type === 'parabola' ? scale : 1
        edge.basis = sourceCurve
        edge.transferredParameterRange = [Math.min(...range) / factor, Math.max(...range) / factor]
        if (range[0] > range[1]) {
            edge.curveMatchesEdgeOrientation = !edge.curveMatchesEdgeOrientation
        }
        const points = StandaloneCurveSampling.#sampleEdge(edge, { ...settings, linearDeflection: StandaloneCurveSampling.#resolveWireDeflection([edge], settings) })
        if (points.length < 2) {
            return []
        }
        // Adjacent strokes meet at the shared topological vertices even when curve projection
        // and evaluation leave different rounding residuals on the two supports.
        points[0] = edge.start
        points[points.length - 1] = edge.end
        return points.every(StandaloneCurveSampling.#isFinitePoint) ? [points] : []
    }

    /**
     * Visits parent curves in STEP segment order and reverses complete nested occurrences when the STEP segment's same_sense flag is false.
     * @param {object} entity Input entity supplying name, `linkedArgs`.
     * @param {boolean} reversed Whether the occurrence runs in the opposite direction to the stored curve.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {Set<unknown>} ancestors Input ancestors supplying `delete`.
     * @param {object[]} edges Edges used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static #collectCurveEdges(entity, reversed, settings, ancestors, edges) {
        if (!entity || ancestors.has(entity)) {
            return
        }
        if (entity.name === 'COMPOSITE_CURVE' || surfaceCurves.has(entity.name)) {
            ancestors.add(entity)
            if (entity.name === 'COMPOSITE_CURVE') {
                const segments = entity.linkedArgs?.[1]
                if (Array.isArray(segments)) {
                    for (let i = 0; i < segments.length; i++) {
                        const segment = segments[reversed ? segments.length - 1 - i : i]
                        if (segment?.name !== 'COMPOSITE_CURVE_SEGMENT') {
                            continue
                        }
                        StandaloneCurveSampling.#collectCurveEdges(segment.linkedArgs?.[2], reversed !== (segment.linkedArgs?.[1] === '.F.'), settings, ancestors, edges)
                    }
                }
            } else {
                StandaloneCurveSampling.#collectCurveEdges(entity.linkedArgs?.[1], reversed, settings, ancestors, edges)
            }
            ancestors.delete(entity)
            return
        }
        const edge = StandaloneCurveSampling.#describeBoundedEdge(entity, settings)
        if (edge) {
            edges.push({ ...edge, reversed })
        }
    }

    /**
     * Builds an oriented, finite source interval without manufacturing endpoints for an unbounded STEP curve.
     * @param {object} entity Input entity supplying name.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `angleUnitScale`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #describeBoundedEdge(entity, settings) {
        const trim = entity.name === 'TRIMMED_CURVE' ? entity : null
        const basis = trim ? trim.linkedArgs?.[1] : entity
        if (!basis || (!basisTypes.has(basis.name) && basis.type !== 'complex_entity')) {
            return null
        }
        const curve = AnalyticGeometry.describeCurve(basis)
        if (!curve) {
            return null
        }
        if (trim && (!Array.isArray(trim.linkedArgs[2]) || !Array.isArray(trim.linkedArgs[3]))) {
            return null
        }
        if (curve.type === 'line') {
            if (!trim || !(curve.vectorMagnitude > 0)) {
                return null
            }
            // Trim parameter extraction scales a numeric select by VECTOR.Magnitude; a Cartesian select is projected on 3D line.
            const scale = settings.lengthUnitScale || 1
            const endpoints = resolveAuxiliaryTrimmedLineEndpoints(trim, curve, scale)
            if (!endpoints?.every(StandaloneCurveSampling.#isFinitePoint)) {
                return null
            }
            const [start, end] = endpoints.map((point) => point.map((value) => value / scale))
            if (start.every((value, axis) => value === end[axis])) {
                return null
            }
            return { basis: curve, start, end }
        }
        const periodicConic = curve.type === 'circle' || curve.type === 'ellipse'
        const domain = periodicConic ? [0, fullTurn] : curve.domain
        if (!domain) {
            return null
        }
        let [first, last] = domain
        if (trim) {
            const cartesianFirst = trim.linkedArgs[5] === '.CARTESIAN.'
            // ISO 10303-42 defines parabola Y = 2 * focal_dist * u. Parabola point evaluation takes that ordinate as its parameter.
            let scale = 1
            if (periodicConic) {
                scale = settings.angleUnitScale ?? trim.planeAngleUnitScale ?? 1
            }
            if (curve.type === 'parabola') {
                scale = 2 * curve.focalLength
            }
            first = StandaloneCurveSampling.#trimParameter(curve, trim.linkedArgs[2], cartesianFirst, scale)
            last = StandaloneCurveSampling.#trimParameter(curve, trim.linkedArgs[3], cartesianFirst, scale)
            if (!Number.isFinite(first) || !Number.isFinite(last)) {
                return null
            }
            if (periodicConic || curve.periodic) {
                // Trimmed curve construction interchanges the two limits before constructing a reversed periodic trim.
                const reversed = trim.linkedArgs[4] === '.F.'
                const adjusted = adjustPeriodicParameterRange(reversed ? [last, first] : [first, last], domain)
                first = adjusted[reversed ? 1 : 0]
                last = adjusted[reversed ? 0 : 1]
            } else {
                first = Math.max(domain[0], Math.min(domain[1], first))
                last = Math.max(domain[0], Math.min(domain[1], last))
            }
        }
        if (!Number.isFinite(first) || !Number.isFinite(last) || first === last) {
            return null
        }
        const start = CurveGeometry.evaluatePoint(curve, first)
        const end = CurveGeometry.evaluatePoint(curve, last)
        if (!StandaloneCurveSampling.#isFinitePoint(start) || !StandaloneCurveSampling.#isFinitePoint(end)) {
            return null
        }
        return {
            curve: basis,
            basis: curve,
            start,
            end,
            trimmedSweep: last - first,
            transferredParameterRange: [Math.min(first, last), Math.max(first, last)],
            curveMatchesEdgeOrientation: first < last
        }
    }

    /**
     * Reads a STEP trimming_select with its declared preference and projects a Cartesian alternative onto the basis.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {object} selects Selects used by the operation.
     * @param {boolean} cartesianFirst Whether to cartesian first.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number} Value.
     */
    static #trimParameter(curve, selects, cartesianFirst, scale) {
        const numeric = selects.find((value) => typeof value === 'number' || value?.name === 'PARAMETER_VALUE')
        const point = selects.find((value) => value?.name === 'CARTESIAN_POINT')?.linkedArgs?.[1]
        const parameter = typeof numeric === 'number' ? numeric : numeric?.linkedArgs?.[0]
        if (StandaloneCurveSampling.#isFinitePoint(point) && (cartesianFirst || !Number.isFinite(parameter))) {
            return CurveGeometry.findClosestParameter(curve, point)
        }
        return Number.isFinite(parameter) ? parameter * scale : NaN
    }

    /**
     * Resolves the chordal tolerance for a wire, including extrema between its endpoints.
     * @param {{start: number[], end: number[], curve?: object}[]} edges Nonempty set of bounded edges in working coordinates.
     * @param {{linearDeflection?: number, linearDeflectionType?: string}} settings Absolute tolerance or ratio, using the default when omitted.
     * @returns {number} Maximum chordal deviation in working length units.
     */
    static #resolveWireDeflection(edges, settings) {
        const deflection = settings.linearDeflection ?? DEFAULT_LINEAR_DEFLECTION
        if (settings.linearDeflectionType === 'absolute_value') {
            return deflection
        }
        const min = [Infinity, Infinity, Infinity]
        const max = [-Infinity, -Infinity, -Infinity]
        for (const edge of edges) {
            BoundsMath.accumulatePoint(edge.start, min, max)
            BoundsMath.accumulatePoint(edge.end, min, max)
            if (edge.curve) {
                CurveBounds.accumulateBoundsCurvePoints(edge, min, max)
            }
        }
        // A relative tolerance scales with the mean of the three bounding-box dimensions.
        return deflection * ((max[0] - min[0] + (max[1] - min[1]) + (max[2] - min[2])) / 3)
    }

    /**
     * Samples one independent edge with the same analytic and tangential-deflection routines as the face mesher.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `basis`, `start`, `end`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current edge.
     */
    static #sampleEdge(edge, settings) {
        const curve = edge.basis
        if (curve.type === 'line') {
            return [edge.start, edge.end]
        }
        if (curve.type === 'parabola' || curve.type === 'hyperbola') {
            return sampleNonperiodicConicWithTangentialDeflection(edge, curve, settings)
        }
        const [first, last] = edge.transferredParameterRange
        let parameters
        if (curve.type === 'circle') {
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, last - first, settings)
            parameters = Array.from({ length: count + 1 }, (_, index) => first + (index / count) * (last - first))
        } else if (curve.type === 'ellipse') {
            parameters = AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(curve, first, last, settings)
        } else if (curve.degree === 1) {
            // A STEP POLYLINE is an exact degree-one curve. Every interior knot can be a sharp corner.
            parameters = [first, ...new Set(curve.knotVector.filter((knot) => knot > first && knot < last)), last]
        } else {
            parameters = TangentialDeflection.resolveBsplineParameters(curve, first, last, settings)
        }
        if (!edge.curveMatchesEdgeOrientation) {
            parameters.reverse()
        }
        return parameters.map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    }

    /**
     * Requires a complete model-space position, including its Z coordinate.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {boolean} Whether the input meets the finite point condition.
     */
    static #isFinitePoint(point) {
        return Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)
    }
}

const fullTurn = 2 * Math.PI
const surfaceCurves = new Set(['SURFACE_CURVE', 'SEAM_CURVE', 'INTERSECTION_CURVE'])
const basisTypes = new Set([
    'B_SPLINE_CURVE_WITH_KNOTS', 'QUASI_UNIFORM_CURVE', 'POLYLINE', 'LINE', 'CIRCLE', 'ELLIPSE', 'PARABOLA', 'HYPERBOLA'
])
