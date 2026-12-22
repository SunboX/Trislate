import { StepMeshingScope } from './private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from './edge-parameter.mjs'
import { CurveGeometry } from '../surfaces/analytic/vector-utils.mjs'
import { resolveClosedBsplineSeam } from '../curves/closed-curve-transfer.mjs'
import { adjustPeriodicParameterRange } from '../curves/periodic-parameter-range.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../surfaces/bspline/curves/private-curve-point-evaluator.mjs'
import { resolveTransferredLineDirection } from './line-direction.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../mesh/sampler/periodic/analytic-edge-domain.mjs'
import { resolveStepNonperiodicConicWorkingRange } from './nonperiodic-conic-range.mjs'
import { PlainCoordinates } from '../placement/plain-coordinates.mjs'

// Curve fields measured in document length units; STEP transfer multiplies each by the length factor.
const LENGTH_FIELDS = ['radius', 'majorRadius', 'minorRadius', 'focalLength']

/**
 * Transfers one supporting curve and its increasing STEP edge interval into working units.
 * STEP edge transfer projects the basis-oriented vertices before 3D edge parameter adjustment; wire
 * reversal changes the occurrence but cannot change that retained interval.
 * @param {object} edge Source edge occurrence.
 * @param {object} [options={}] Working scale and source-coordinate precision.
 * @param {object|null} [sourceCurveOverride=null] Already described supporting curve.
 * @returns {object} Transferred curve, range and working-coordinate evaluator.
 */
export function transferParametricEdge(edge, options = {}, sourceCurveOverride = null) {
    const scale = options.lengthUnitScale ?? 1
    const precision = options.modelPrecision ?? 1e-3 / scale
    let sourceCurve = sourceCurveOverride ?? (edge.curve ? AnalyticGeometry.describeCurve(edge.curve) : null)
    let privateInput = StepMeshingScope.capturePrivateStepGeometryInput(sourceCurve)
    let curve = transferCurveGeometry(sourceCurve, scale)
    // Topology repair reads the retained topology access interval. Construct working vertices
    // only for projections that consume them. Foreign getters keep their read order.
    let projectionPoints = privateInput && curve ? null : workingEdgePoints(edge, scale)
    let range = null
    if (!privateInput || sourceCurve?.type === 'bspline_curve') {
        // Without private provenance the working vertices already exist; a private
        // B-spline projects the source vertices and never reads them.
        range = projectEdgeVertices(edge, sourceCurve, curve, projectionPoints, privateInput, options, precision)
    }
    if (edge.workingParameterScale === scale && Array.isArray(edge.workingParameterRange)) {
        range = edge.workingParameterRange.slice()
    } else if (Array.isArray(edge.transferredParameterRange) && edge.transferredParameterRange.length === 2) {
        // Line and parabola parameters are physical distances; other curves keep angular or knot parameters.
        range =
            sourceCurve?.type === 'line' || sourceCurve?.type === 'parabola'
                ? PlainCoordinates.scale(edge.transferredParameterRange, scale)
                : edge.transferredParameterRange.slice()
    } else if (sourceCurve?.type === 'circle' || sourceCurve?.type === 'ellipse') {
        range = resolvePeriodicAnalyticEdgeDomain(edge, sourceCurve, options) ?? range
    } else if (sourceCurve?.type === 'hyperbola' || sourceCurve?.type === 'parabola') {
        range = resolveStepNonperiodicConicWorkingRange(edge, sourceCurve, scale).sort((first, last) => first - last)
    }
    if (range === null || range === undefined) {
        if (sourceCurve?.type !== 'bspline_curve') {
            projectionPoints ??= workingEdgePoints(edge, scale)
        }
        range = projectEdgeVertices(edge, sourceCurve, curve, projectionPoints, privateInput, options, precision)
    }
    if (sourceCurve?.type === 'bspline_curve') {
        const transfer = normalizeBsplineRange(sourceCurve, range, edge, precision)
        range = transfer.range
        if (transfer.curve) {
            sourceCurve = transfer.curve
            curve = transferCurveGeometry(sourceCurve, scale)
            privateInput = null
        }
    } else if (curve?.type === 'circle' || curve?.type === 'ellipse') {
        while (range[1] <= range[0] + 1e-9) {
            range[1] += Math.PI * 2
        }
    }
    const privateValue = createPrivateBsplineCurvePointEvaluator(curve, privateInput, (parameter) => CurveGeometry.evaluatePoint(curve, parameter))
    /**
     * Evaluates the transferred 3D curve, or the physical faceted segment when no curve exists.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} XYZ coordinates at the requested curve parameter.
     */
    function value3d(parameter) {
        if (curve) {
            return privateValue ? privateValue(parameter) : CurveGeometry.evaluatePoint(curve, parameter)
        }
        const fraction = range[1] > 0 ? parameter / range[1] : 0
        return projectionPoints[0].map((value, axis) => value + fraction * (projectionPoints[1][axis] - value))
    }
    return { sourceCurve, curve, range, value3d }
}

/**
 * Transfers the two STEP vertices in their underlying curve orientation.
 * Both vertices are read before either is scaled, matching the original array-literal order.
 * @param {object} edge Source edge occurrence with document-unit `start` and `end` vertices.
 * @param {number} scale Working units per source length unit.
 * @returns {number[][]} Working-unit vertices ordered along the basis curve.
 */
function workingEdgePoints(edge, scale) {
    const startPoint = edge.start
    const endPoint = edge.end
    const start = PlainCoordinates.scale(startPoint, scale)
    const end = PlainCoordinates.scale(endPoint, scale)
    return edge.curveMatchesEdgeOrientation ? [start, end] : [end, start]
}

/**
 * Projects the basis-oriented vertices when this edge has no previously bound interval.
 * @param {object} edge Source edge occurrence.
 * @param {object|null} sourceCurve Source curve descriptor in document units.
 * @param {object|null} curve Transferred working-unit curve.
 * @param {number[][]|null} projectionPoints Working-unit vertices in basis order; required unless the source is a B-spline.
 * @param {object|null} privateInput Opaque private STEP geometry lifetime of the source curve.
 * @param {object} options Working scale and source-coordinate precision.
 * @param {number} precision Source-coordinate projection precision.
 * @returns {(number|null)[]} Edge vertex parameters, or null entries when a projection fails.
 */
function projectEdgeVertices(edge, sourceCurve, curve, projectionPoints, privateInput, options, precision) {
    if (sourceCurve?.type === 'bspline_curve') {
        const matches = edge.curveMatchesEdgeOrientation
        const first = matches ? edge.start : edge.end
        const last = matches ? edge.end : edge.start
        const local = privateInput ? Object.freeze(projectionOptions(options, precision)) : null
        // Each projection receives its own settings copy unless the private input shares one frozen copy.
        const firstParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(
            sourceCurve,
            first,
            local ?? projectionOptions(options, precision)
        )
        const lastParameter = StepEdgeParameters.projectStepBsplineEdgeParameter(
            sourceCurve,
            last,
            local ?? projectionOptions(options, precision)
        )
        return [firstParameter, lastParameter]
    }
    if (curve?.type === 'line') {
        // Line parameter recovery uses 3D line's stored unit direction directly.
        const origin = curve.origin
        const direction = curve.direction
        const first = projectionPoints[0]
        const last = projectionPoints[1]
        return [
            (first[0] - origin[0]) * direction[0] + (first[1] - origin[1]) * direction[1] + (first[2] - origin[2]) * direction[2],
            (last[0] - origin[0]) * direction[0] + (last[1] - origin[1]) * direction[1] + (last[2] - origin[2]) * direction[2]
        ]
    }
    if (curve) {
        return projectionPoints.map((point) => CurveGeometry.findClosestParameter(curve, point))
    }
    return [0, Math.hypot(...projectionPoints[0].map((value, axis) => value - projectionPoints[1][axis]))]
}

/**
 * Copies the transfer options read by STEP vertex projection, with the projection precision.
 *
 * `StepEdgeParameters.projectStepBsplineEdgeParameter` reads only these four fields. A
 * spread copy of the whole meshing settings holds the same own enumerable values for them,
 * including a shared parameter cache, so copying just these fields keeps every projection and
 * cache decision while avoiding a settings-sized allocation per edge.
 * @param {object} options Transfer options in document units.
 * @param {number} precision Source-coordinate projection precision.
 * @returns {{lengthUnitScale: (number|undefined), modelPrecision: number, stepEdgeParameterCache: (Map<string, number>|undefined), surfaceProjectionResult: (object|undefined)}}
 * Fresh projection options; an absent cache is created on this copy, never on `options`.
 */
function projectionOptions(options, precision) {
    return {
        lengthUnitScale: ownEnumerableValue(options, 'lengthUnitScale'),
        modelPrecision: precision,
        stepEdgeParameterCache: ownEnumerableValue(options, 'stepEdgeParameterCache'),
        surfaceProjectionResult: ownEnumerableValue(options, 'surfaceProjectionResult')
    }
}

/**
 * Reads one property the way object spread copies it: own enumerable properties only.
 * @param {object} object Source object.
 * @param {string} key Property name.
 * @returns {unknown} The property value, or undefined when spread would not copy it.
 */
function ownEnumerableValue(object, key) {
    return Object.prototype.propertyIsEnumerable.call(object, key) ? object[key] : undefined
}

/**
 * Keeps each projected B-spline endpoint attached to its directed STEP vertex.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `periodic`.
 * @param {(number|null)[]} input Input used by the operation.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `end`, `curveMatchesEdgeOrientation`.
 * @param {number} precision precision threshold in the current coordinate space.
 * @returns {{ range: number[], curve?: object }|{ range: unknown }} B-spline range.
 */
function normalizeBsplineRange(curve, input, edge, precision) {
    let [first, last] = input
    if (curve.periodic) {
        return { range: first < last ? input : adjustPeriodicParameterRange(input, curve.domain) }
    }
    const [lower, upper] = curve.domain
    first = Math.min(Math.max(first, lower), upper)
    last = Math.min(Math.max(last, lower), upper)
    if (first < last) {
        return { range: [first, last] }
    }
    const firstPoint = BsplineCurve.evaluatePoint(curve, lower)
    const lastPoint = BsplineCurve.evaluatePoint(curve, upper)
    if (Math.hypot(...firstPoint.map((value, axis) => value - lastPoint[axis])) <= precision) {
        const vertices = edge.curveMatchesEdgeOrientation ? [edge.start, edge.end] : [edge.end, edge.start]
        return resolveClosedBsplineSeam(curve, [first, last], vertices, precision, firstPoint, lastPoint)
    }
    return { range: first === last ? [lower, upper] : [first, last] }
}

/**
 * Transfers a supporting curve before evaluating it in working units.
 * @param {object|null} curve Source curve descriptor.
 * @param {number} scale Working units per source length unit.
 * @returns {object|null} Working-coordinate curve.
 */
export function transferCurveGeometry(curve, scale) {
    if (!curve) {
        return null
    }
    if (curve.type === 'bspline_curve') {
        const controlPoints = curve.controlPoints
        const scaled = new Array(controlPoints.length)
        for (let index = 0; index < controlPoints.length; index += 1) {
            if (index in controlPoints) {
                scaled[index] = PlainCoordinates.scale(controlPoints[index], scale)
            }
        }
        return { ...curve, controlPoints: scaled }
    }
    const result = { ...curve }
    if (curve.type === 'line') {
        result.direction = resolveTransferredLineDirection(curve, scale)
    }
    if (curve.origin) {
        result.origin =
            curve.displacedLineTransfer?.scale === scale
                ? curve.displacedLineTransfer.workingOrigin.slice()
                : PlainCoordinates.scale(curve.origin, scale)
    }
    for (let index = 0; index < LENGTH_FIELDS.length; index += 1) {
        const field = LENGTH_FIELDS[index]
        if (Number.isFinite(curve[field])) {
            result[field] = curve[field] * scale
        }
    }
    return result
}
