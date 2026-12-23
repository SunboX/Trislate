import { BsplineKnotInsertion } from '../../../brep/curves/bspline-knots.mjs'
import { ConeRange } from '../bands/conical/cone-range.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ParameterCorrespondence } from './parameter-alignment/correspondence.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { createCylinderCurveOnSurfaceEvaluator } from '../cylinder/curve-on-surface-adaptor.mjs'
import { BsplineEvaluationTrace } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PlainData } from '../../../runtime/data-utils.mjs'

/**
 * Exposes a transferred line's pcurve in source parameters while retaining its
 * knot arithmetic. Refitting a scaled polynomial cache changes seam UVs
 * enough to change Delaunay connectivity after unit conversion.
 * @param {object|null} pcurve Stored pcurve in physical line parameters.
 * @param {number} scale Working units per source unit.
 * @returns {object|null} Source-parameter descriptor retaining the working basis.
 */
export function retainPcurveParameters(pcurve, scale) {
    if (!pcurve || scale === 1) {
        return pcurve
    }
    const result = {
        ...pcurve,
        domain: pcurve.domain?.map((value) => value / scale),
        parameterUnitScale: scale,
        parameterDomain: pcurve.domain,
        ...(pcurve.knotVector
            ? {
                  knotVector: pcurve.knotVector.map((value) => value / scale),
                  parameterKnots: pcurve.knotVector
              }
            : {}),
        ...(pcurve.type === 'line'
            ? {
                  direction: pcurve.direction.map((value) => value * scale),
                  parameterDirection: pcurve.direction
              }
            : {})
    }
    const endpoints = Object.getOwnPropertyDescriptor(pcurve, 'projectionEndpointUvs')
    if (endpoints) {
        Object.defineProperty(result, 'projectionEndpointUvs', endpoints)
    }
    return result
}

/**
 * Restores the working parameter basis without replacing healed UV coefficients.
 * @param {object} pcurve Stored source-parameter pcurve.
 * @returns {object} Descriptor for polynomial or underlying-curve evaluation.
 */
export function resolvePcurveParameterBasis(pcurve) {
    if (!pcurve?.parameterUnitScale) {
        return pcurve
    }
    return {
        ...pcurve,
        parameterUnitScale: undefined,
        domain: pcurve.parameterDomain,
        ...(pcurve.parameterKnots ? { knotVector: pcurve.parameterKnots } : {}),
        ...(pcurve.parameterDirection ? { direction: pcurve.parameterDirection } : {})
    }
}

/**
 * Segments at target multiplicities and reparameterizes the compact knot sequence.
 * @param {object} curve Coordinate B-spline.
 * @param {number[]} limits Projected pcurve trim limits.
 * @param {number[]} domain Target 3D source parameters.
 * @param {number} [matchingDomainTolerance=0] curve range alignment's early-return tolerance.
 * @returns {object} Segmented and reparameterized B-spline.
 */
export function trimMatchingDomainPcurve(curve, limits, domain, matchingDomainTolerance = 0) {
    if (matchingDomainTolerance > 0 && limits.every((value, index) => Math.abs(value - domain[index]) <= matchingDomainTolerance)) {
        return { ...curve, edgeDomain: domain.slice() }
    }
    if (curve.type === 'line') {
        if (Math.abs(limits[1] - limits[0] - domain[1] + domain[0]) <= matchingDomainTolerance) {
            // Curve range alignment translates a line of unchanged parameter length.
            const offset = limits[0] - domain[0]
            return { ...curve, domain: domain.slice(), origin: curve.origin.map((value, axis) => value + offset * curve.direction[axis]) }
        }
        return {
            type: 'bspline_curve',
            degree: 1,
            domain: domain.slice(),
            controlPoints: limits.map((parameter) => curve.origin.map((value, axis) => value + parameter * curve.direction[axis])),
            knotVector: [domain[0], domain[0], domain[1], domain[1]],
            weights: null
        }
    }
    const knots = []
    const mults = []
    for (const knot of curve.knotVector) {
        if (knot === knots.at(-1)) {
            mults[mults.length - 1] += 1
        } else {
            knots.push(knot)
            mults.push(1)
        }
    }
    const tolerance = Math.max(1e-9, BsplineKnotInsertion.knotComparisonEpsilon(Math.max(...limits.map(Math.abs), ...curve.domain.map(Math.abs))))
    const inserted = BsplineKnotInsertion.insertTrimKnots(
        {
            degree: curve.degree,
            knots,
            mults,
            poles: curve.controlPoints,
            weights: curve.weights,
            periodic: false
        },
        limits,
        tolerance
    )
    const lower = inserted.knots.findIndex((knot) => Math.abs(knot - limits[0]) <= tolerance)
    const upper = inserted.knots.findIndex((knot) => Math.abs(knot - limits[1]) <= tolerance)
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const trimmedKnots = inserted.knots.slice(lower, upper + 1)
    const trimmedMults = inserted.mults.slice(lower, upper + 1)
    trimmedMults[0] = trimmedMults[trimmedMults.length - 1] = curve.degree + 1
    const outputKnots = reparameterizeKnots(trimmedKnots, domain)
    return {
        ...curve,
        domain: domain.slice(),
        controlPoints: inserted.poles.slice(start, end + 1),
        weights: inserted.weights?.slice(start, end + 1) ?? null,
        knotVector: outputKnots.flatMap((knot, index) => Array(trimmedMults[index]).fill(knot))
    }
}

/**
 * Applies knot sequence classification and Reparametrize's accumulated arithmetic.
 * @param {number[]} knots Compact source knot sequence.
 * @param {number[]} domain Increasing requested parameter domain.
 * @returns {number[]} Reparameterized compact knots.
 */
function reparameterizeKnots(knots, domain) {
    let previousStep = Math.abs(Math.abs(knots[1]) - Math.abs(knots[0]))
    let epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[0]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[1]) + BsplineKnotInsertion.knotComparisonEpsilon(previousStep)
    let uniform = true
    for (let index = 1; index + 1 < knots.length; index += 1) {
        const step = Math.abs(Math.abs(knots[index + 1]) - Math.abs(knots[index]))
        if (Math.abs(step - previousStep) > epsilon) {
            uniform = false
            break
        }
        previousStep = step
        epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[index]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[index + 1]) + BsplineKnotInsertion.knotComparisonEpsilon(step)
    }
    const output = [domain[0]]
    const length = domain[1] - domain[0]
    for (let index = 1; index < knots.length; index += 1) {
        const step = uniform ? length / (knots.length - 1) : length * ((knots[index] - knots[index - 1]) / (knots.at(-1) - knots[0]))
        let next = output[index - 1] + step
        const knotEpsilon = BsplineKnotInsertion.knotComparisonEpsilon(output[index - 1])
        if (!uniform && next - output[index - 1] <= knotEpsilon) {
            next = nextTowardPositive(output[index - 1] + knotEpsilon)
        }
        output.push(next)
    }
    return output
}

/**
 * Returns the next representable number toward positive infinity, including for negative knots.
 * @param {number} value Input value to evaluate or validate.
 * @returns {number} Value.
 */
function nextTowardPositive(value) {
    if (value === 0) {
        return Number.MIN_VALUE
    }
    const storage = new DataView(new ArrayBuffer(8))
    storage.setFloat64(0, value)
    storage.setBigUint64(0, storage.getBigUint64(0) + (value > 0 ? 1n : -1n))
    return storage.getFloat64(0)
}

const GEOMETRY_CONTROL_SEGMENTS = 22
const GEOMETRY_TOLERANCE_ENLARGEMENT = 1.00001
// Surface point evaluation options for analytic supports. The evaluators only read `clampUv`.
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })
// Station storage for the B-spline curve point, the B-spline pcurve UV and the B-spline support
// point. Each station fills and checks them before the next one; no evaluator retains its UV input,
// and none of them measures another edge, so the loop is never re-entered while they are live.
// Ordinary arrays keep exactly the values a fresh result would hold, numbers or not.
const stationPoint = [0.5, 0.5, 0.5]
const stationUv = [0.5, 0.5]
const stationProjected = [0.5, 0.5, 0.5]

/**
 * Weighted parameter of one approximation error check control station.
 *
 * The measuring loop dispatches over every curve and support family. Keeping the
 * station arithmetic in this small kernel lets it optimize independently of that
 * dispatch, so the intermediate products stay raw doubles instead of heap numbers.
 * @param {number} index Station index from 0 to `GEOMETRY_CONTROL_SEGMENTS`.
 * @param {number} first First parameter of the retained adaptor interval.
 * @param {number} last Last parameter of the retained adaptor interval.
 * @returns {number} `((N - index) * first + index * last) / N` with `N = GEOMETRY_CONTROL_SEGMENTS`.
 */
function controlStationParameter(index, first, last) {
    return ((GEOMETRY_CONTROL_SEGMENTS - index) * first + index * last) / GEOMETRY_CONTROL_SEGMENTS
}

/**
 * Squared distance between the two adaptor points of one control station.
 *
 * Like `controlStationParameter`, this kernel is separate from the dispatching loop
 * so the six coordinate reads and the products stay raw doubles.
 * @param {number[]} point Curve point `[x, y, z]` from the 3D adaptor.
 * @param {number[]} projected Surface point `[x, y, z]` from the curve-on-surface adaptor.
 * @returns {number} `dx * dx + dy * dy + dz * dz` of `point - projected`.
 */
function squaredStationDistance(point, projected) {
    const dx = point[0] - projected[0]
    const dy = point[1] - projected[1]
    const dz = point[2] - projected[2]
    return dx * dx + dy * dy + dz * dz
}

/**
 * Measures a retained same-parameter pcurve against its actual 3D curve.
 *
 * Approximation error check evaluates both adaptors at the same 23
 * weighted parameters, then maximum distance calculation enlarges the largest distance.
 * Nearest surface projection measures another representation and loses stored
 * periodic coefficient shifts. All descriptors must use the same working units.
 * @param {object} curve Transferred 3D curve descriptor.
 * @param {object} surface Transferred supporting surface descriptor.
 * @param {object} pcurve Retained 2D line or B-spline descriptor.
 * @param {{domain?: number[], evaluateUv?: (parameter: number) => number[]}} [options={}] Retained adaptor interval and optional analytic evaluator.
 * @param {object|null} [evaluationContext=null] Independent adaptor supplied only by the private topology producer.
 * @param {{points: Float64Array|null}|null} [reference=null] Private storage for one immutable 3D B-spline, scale and
 * interval. A successful first measurement writes the XYZ stations. Subsequent faces only read them.
 * @returns {number|null} Enlarged working tolerance, or null for invalid evaluations.
 */
export function measureSharedParameterPcurveTolerance(
    curve,
    surface,
    pcurve,
    options = {},
    evaluationContext = null,
    reference = null
) {
    const domain = options.domain ?? pcurve?.domain ?? curve?.domain
    if (!curve || !surface || !pcurve || !Array.isArray(domain) || domain.length !== 2 || !domain.every(Number.isFinite)) {
        return null
    }
    const first = domain[0]
    const last = domain[1]
    // Surface evaluator evaluates an extrusion's basis through its curve adaptor.
    // A retained 2D curve can extend past a nonperiodic knot range at a trim endpoint.
    const computedExtrusion = surface.type === 'linear_extrusion' && surface.basisCurve?.type === 'bspline_curve'
    const bsplineSupport = surface.type === 'bspline_surface'
    const previous = reference?.points
    const pending = reference && !previous ? new Float64Array(3 * (GEOMETRY_CONTROL_SEGMENTS + 1)) : null
    const curveAdaptor = !previous && curve.type === 'bspline_curve' ? { ...curve, domain } : curve
    const pcurveAdaptor = pcurve.type === 'bspline_curve' ? { ...pcurve, domain } : pcurve
    /**
     * Evaluates the retained pcurve in the support's parameter space.
     * @param {number} parameter Control station in the bounded adaptor interval.
     * @returns {number[]} UV coordinates at that station.
     */
    const evaluateUv =
        options.evaluateUv ??
        ((parameter) => {
            if (pcurve.type === 'line') {
                // Edge validation consumes this UV at the current station. No mesh node inherits it.
                return StraightPcurve.evaluateSurfaceCurve(pcurve, parameter, false)
            }
            if (pcurveAdaptor.type === 'bspline_curve') {
                // Both coordinates are written at every station, as into a fresh pair.
                BsplineCurve.writeAdaptorUv(pcurveAdaptor, parameter, domain, null, stationUv, 0)
                return stationUv
            }
            return ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurveAdaptor, parameter).slice(0, 2)
        })
    const evaluateAnalyticAdaptor = options.evaluateUv ? null : createCylinderCurveOnSurfaceEvaluator(surface, pcurve)
    // The B-spline support evaluators only read these options, so all 23 stations share one record.
    let bsplineSurfaceOptions = null
    if (bsplineSupport) {
        bsplineSurfaceOptions = evaluationContext ? { clampUv: false, evaluationContext } : UNCLAMPED_SURFACE_VALUE
    }
    let maximumSquaredDistance = 0
    for (let index = 0; index <= GEOMETRY_CONTROL_SEGMENTS; index += 1) {
        const parameter = controlStationParameter(index, first, last)
        // Edge validation reads 3D curve evaluator on every supporting surface.
        // In particular, a rounded control parameter just beyond a periodic
        // trim must wrap on the basis before evaluation, without trim clamping.
        // ParameterCorrespondence.evaluateAdaptorCurvePoint is BsplineCurve.evaluateAdaptorPoint
        // with the copy's domain for a B-spline; its polynomial-cache interior writes the station storage.
        let point
        if (previous) {
            // Only the 3D reference curve is common. The face-local 2D curve and surface still visit every
            // weighted station in order, preserving surface evaluator's active knot spans.
            point = stationPoint
            point[0] = previous[3 * index]
            point[1] = previous[3 * index + 1]
            point[2] = previous[3 * index + 2]
        } else {
            point = curve.type === 'bspline_curve'
                ? BsplineCurve.writeAdaptorPoint(curveAdaptor, parameter, null, null, stationPoint, 0)
                : CurveGeometry.evaluatePoint(curve, parameter)
        }
        const uv = evaluateUv(parameter)
        // Surface point evaluation extrapolates the retained pcurve's UVs.
        // Clamping a small projection residual changes the healed tolerance.
        // A support point that is not an XYZ triple fails the check below like the owning variant's array.
        const projected = evaluateAnalyticAdaptor
            ? evaluateAnalyticAdaptor(parameter)
            : bsplineSupport
              ? CachedSurfaceEvaluation.writeCachedPoint(surface, uv, 0, bsplineSurfaceOptions, stationProjected, 0) === 3
                  ? stationProjected
                  : null
              : computedExtrusion
                ? evaluateBsplineExtrusionAdaptorPoint(surface, uv)
                : surface.type === 'cone'
                  ? ConeRange.evaluatePoint(surface, uv)
                  : AnalyticGeometry.evaluateSurfacePosition(surface, uv, UNCLAMPED_SURFACE_VALUE)
        if (
            point?.length !== 3 ||
            !point.every(Number.isFinite) ||
            !(uv?.length >= 2) ||
            !uv.every(Number.isFinite) ||
            projected?.length !== 3 ||
            !projected.every(Number.isFinite)
        ) {
            return null
        }
        if (pending) {
            pending[3 * index] = point[0]
            pending[3 * index + 1] = point[1]
            pending[3 * index + 2] = point[2]
        }
        maximumSquaredDistance = Math.max(maximumSquaredDistance, squaredStationDistance(point, projected))
    }
    if (pending) {
        reference.points = pending
    }
    return Math.sqrt(maximumSquaredDistance) * GEOMETRY_TOLERANCE_ENLARGEMENT
}

/**
 * Retains edge validation deviations of transferred pcurves for one private import.
 *
 * The importer validates a transferred edge once and stores the tolerance on it. Here the shape tolerances, the bounding
 * box, mesh repair and the mesher prepare the same wires lazily. A measurement with its own new curve and surface
 * adaptors depends on no earlier evaluation, so equal inputs have the same result in every one of these passes.
 */
export class ParameterMeasurements {
    /** @type {WeakMap<object, import('./types.mjs').ParameterMeasurement[]>} */
    static #measurementsByCurve = new WeakMap()

    /**
     * Gets the measurements retained for one 3D curve.
     * @param {object} curve Source-unit 3D curve descriptor.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @returns {import('./types.mjs').ParameterMeasurement[]|null} Mutable list for `find` and `retain`, or null for
     * foreign or diagnosed descriptors, which can change between two passes, and while evaluations are traced, because
     * `createValidationSurfaceContext` then supplies no independent adaptor.
     */
    static of(curve, surface) {
        const state = StepMeshingScope.getUnobservedGeometryState(curve)
        if (!state || !StepMeshingScope.hasPrivateStepGeometryInput(surface)) {
            return null
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (flags.bsplineCache || flags.curveCache || flags.isoCache || flags.replayPoint) {
            return null
        }
        let measurements = ParameterMeasurements.#measurementsByCurve.get(state)
        if (!measurements) {
            measurements = []
            ParameterMeasurements.#measurementsByCurve.set(state, measurements)
        }
        return measurements
    }

    /**
     * Finds the measurement of an equal support, pcurve, interval and scale.
     * @param {import('./types.mjs').ParameterMeasurement[]} measurements Measurements of the edge's 3D curve.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @param {object} pcurve Retained pcurve. Transferred pcurves are replaced, never edited.
     * @param {number[]} parameters Increasing adaptor interval.
     * @param {number} scale Working units per source unit.
     * @returns {import('./types.mjs').ParameterMeasurement|null} Matching record, or null.
     */
    static find(measurements, surface, pcurve, parameters, scale) {
        const support = StepGeometryScope.keySource(surface)
        for (const entry of measurements) {
            if (
                entry.support === support &&
                Object.is(entry.first, parameters[0]) &&
                Object.is(entry.last, parameters[1]) &&
                Object.is(entry.scale, scale) &&
                (entry.pcurve === pcurve || PlainData.equals(entry.pcurve, pcurve))
            ) {
                return entry
            }
        }
        return null
    }

    /**
     * Retains one completed measurement.
     * @param {import('./types.mjs').ParameterMeasurement[]} measurements Measurements of the edge's 3D curve.
     * @param {object} surface Source-unit support, or an independent evaluator copy of it.
     * @param {object} pcurve Measured pcurve.
     * @param {number[]} parameters Increasing adaptor interval.
     * @param {number} scale Working units per source unit.
     * @param {number|null} tolerance Enlarged working tolerance, or null for an invalid evaluation.
     * @returns {void}
     */
    static retain(measurements, surface, pcurve, parameters, scale, tolerance) {
        const [first, last] = parameters
        measurements.push({ support: StepGeometryScope.keySource(surface), pcurve, first, last, scale, tolerance })
    }
}
