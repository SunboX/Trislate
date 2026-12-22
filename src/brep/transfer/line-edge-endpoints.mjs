import { TransferredEdgeRange } from './transferred-edge-parameter-range.mjs'
import { PlacementTransform } from '../placement/placement-transform.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { resolveTransferredLineDirection } from './line-direction.mjs'
import { transformDirection } from '../placement/direction-transform.mjs'
import { PlainCoordinates } from '../placement/plain-coordinates.mjs'

/**
 * Evaluates the retained 3D line interval used by 3D curve bounds.
 *
 * Shape bounding box calculation bounds planar faces from their geometric edge adaptors, rather than the
 * shared topology vertices. Those vertices may lie slightly off the line. Projecting
 * through the combined STEP vector also changes rounding because the line retains a unit direction
 * and its parameters are arc lengths. A placed adaptor transforms the line itself
 * before evaluating either endpoint of the analytic curve.
 * @param {object} edge Source topological edge.
 * @param {object|null} [curve=null] Described source line, or null to resolve it.
 * @param {{workingLengthScale?: number, workingGeometryOutput?: boolean}} [options={}] Transfer factor and optional working-coordinate output.
 * @param {number[][]|null} [matrix=null] Placement in the requested output coordinates, including the axes for a scaled occurrence.
 * @returns {number[][]|null} Evaluated geometric endpoints in document or working units, or null for unsupported edges.
 */
export function resolveStepLineEdgeEndpoints(edge, curve = null, options = {}, matrix = null) {
    curve ??= AnalyticGeometry.describeCurve(edge?.curve)
    const polyline = !curve && edge?.sourceCurveType === 'POLY_LOOP' && edge.curveType === 'LINE'
    if (!polyline && (curve?.type !== 'line' || !Array.isArray(curve.origin))) {
        return null
    }
    const scale = Number(options.workingLengthScale) || 1
    // Closures live in the helpers below: a callback capturing this function's locals would
    // make V8 allocate a context on every call, including the common unplaced line path.
    const polygon = polyline ? polylineSegment(edge, scale) : null
    let direction = polyline ? polygon.direction : resolveTransferredLineDirection(curve, scale)
    if (!direction || !isFiniteCoordinateArray(edge?.start) || !isFiniteCoordinateArray(edge?.end)) {
        return null
    }
    let origin =
        polygon?.origin ??
        (curve.displacedLineTransfer?.scale === scale
            ? curve.displacedLineTransfer.workingOrigin.slice()
            : PlainCoordinates.scale(curve.origin, scale))
    // Both range reads are side-effect free; the source range is only needed without a working one.
    const workingRange = polyline ? null : TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, 'curve')
    const retained = polyline || workingRange ? null : TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    const parameters = polyline
        ? [0, polygon.length]
        : (workingRange ??
          (retained
              ? PlainCoordinates.scale(retained, scale)
              : [lineParameter(edge.start, scale, origin, direction), lineParameter(edge.end, scale, origin, direction)]))
    if (matrix) {
        const workingMatrix = options.workingGeometryOutput ? matrix : workingTranslationMatrix(matrix, scale)
        origin = PlacementTransform.transformPlacedPoint(origin, workingMatrix)
        direction = transformDirection(direction, matrix)
    }
    const outputScale = options.workingGeometryOutput ? 1 : scale
    if (isDenseArray(parameters, 2) && isDenseArray(origin, 3)) {
        // Unrolled form of genericLinePoints() for complete pairs and triples.
        return [linePoint(parameters[0], origin, direction, outputScale), linePoint(parameters[1], origin, direction, outputScale)]
    }
    return genericLinePoints(parameters, origin, direction, outputScale)
}

/**
 * Rebuilds the 3D line that STEP topology transfer creates for a POLY_LOOP segment from its transferred endpoints,
 * rather than transferring a STEP VECTOR and projecting the edge vertices.
 * Reads the retained curve origin, the start vertex, the retained curve end and the end vertex in that order.
 * @param {object} edge POLY_LOOP line edge in document units.
 * @param {number} scale Source-to-working length factor.
 * @returns {{origin: number[]|undefined, length: number, direction: number[]|null}} Working-unit origin and
 * segment length, with a unit direction only for a segment of positive length.
 */
function polylineSegment(edge, scale) {
    const origin = (edge.polylineCurveOrigin ?? edge.start)?.map((value) => value * scale)
    const end = (edge.polylineCurveEnd ?? edge.end)?.map((value) => value * scale)
    const delta = origin && end ? end.map((value, axis) => value - origin[axis]) : null
    const length = delta ? Math.sqrt(delta.reduce((sum, value) => sum + value * value, 0)) : 0
    const direction = length > 0 ? delta.map((value) => value / length) : null
    return { origin, length, direction }
}

/**
 * Evaluates the line for each parameter and any supported origin array shape.
 * @param {number[]} parameters Working-unit line parameters.
 * @param {number[]} origin Placed working-unit origin.
 * @param {number[]} direction Placed unit direction.
 * @param {number} outputScale Divisor converting working units to the output unit.
 * @returns {number[][]} One output-unit point per parameter, following Array.prototype.map's hole handling.
 */
function genericLinePoints(parameters, origin, direction, outputScale) {
    return parameters.map((parameter) => origin.map((value, axis) => (parameter * direction[axis] + value) / outputScale))
}

/**
 * Matches `Array.isArray(point) && point.every(Number.isFinite)` without a callback for complete triples.
 * @param {unknown} point Candidate coordinate array.
 * @returns {boolean} Whether every present element is a finite number.
 */
function isFiniteCoordinateArray(point) {
    if (!Array.isArray(point)) {
        return false
    }
    if (point.length === 3 && Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2])) {
        return true
    }
    // Holes and other lengths keep Array.prototype.every's semantics.
    return point.every(Number.isFinite)
}

/**
 * Reports whether a plain array has exactly `length` elements and no holes.
 * Array subclasses are excluded because their map() results keep the subclass.
 * @param {unknown[]} values Array to inspect.
 * @param {number} length Required element count.
 * @returns {boolean} Whether `values` is an ordinary array with every index below `length` present.
 */
function isDenseArray(values, length) {
    if (!Array.isArray(values) || values.constructor !== Array || values.length !== length) {
        return false
    }
    for (let index = 0; index < length; index += 1) {
        if (!(index in values)) {
            return false
        }
    }
    return true
}

/**
 * Projects one vertex onto the transferred 3D line with line parameter recovery's arc-length dot product.
 * The complete-triple path adds the same three terms to a zero start in reduce's order.
 * @param {number[]} point Topological vertex in document units.
 * @param {number} scale Source-to-working length factor.
 * @param {number[]} origin Working-unit line origin.
 * @param {number[]} direction Transferred unit direction.
 * @returns {number} Working-unit line parameter.
 */
function lineParameter(point, scale, origin, direction) {
    if (!isDenseArray(point, 3)) {
        return genericLineParameter(point, scale, origin, direction)
    }
    let sum = 0
    sum += (point[0] * scale - origin[0]) * direction[0]
    sum += (point[1] * scale - origin[1]) * direction[1]
    sum += (point[2] * scale - origin[2]) * direction[2]
    return sum
}

/**
 * Sums line parameter recovery's dot-product terms with Array.prototype.reduce for any point shape.
 * @param {number[]} point Topological vertex in document units.
 * @param {number} scale Source-to-working length factor.
 * @param {number[]} origin Working-unit line origin.
 * @param {number[]} direction Transferred unit direction.
 * @returns {number} Working-unit line parameter.
 */
function genericLineParameter(point, scale, origin, direction) {
    return point.reduce((sum, value, axis) => sum + (value * scale - origin[axis]) * direction[axis], 0)
}

/**
 * Evaluates the placed line and converts its point to the requested output unit.
 * @param {number} parameter Working-unit line parameter.
 * @param {number[]} origin Placed working-unit origin with three elements.
 * @param {number[]} direction Placed unit direction.
 * @param {number} outputScale Divisor converting working units to the output unit.
 * @returns {number[]} Line point in the output unit.
 */
function linePoint(parameter, origin, direction, outputScale) {
    return [
        (parameter * direction[0] + origin[0]) / outputScale,
        (parameter * direction[1] + origin[1]) / outputScale,
        (parameter * direction[2] + origin[2]) / outputScale
    ]
}

/**
 * Scales an occurrence translation into working units for a document-coordinate matrix.
 * Rows of four elements are copied by index, which equals `[...row.slice(0, 3), row[3] * scale]`
 * including holes read as undefined. Any other matrix shape keeps that generic expression.
 * @param {number[][]} matrix Occurrence placement in document coordinates.
 * @param {number} scale Source-to-working length factor.
 * @returns {number[][]} Matrix whose first three rows carry a working-unit translation.
 */
function workingTranslationMatrix(matrix, scale) {
    if (
        matrix.constructor === Array &&
        matrix.length === 4 &&
        0 in matrix &&
        1 in matrix &&
        2 in matrix &&
        3 in matrix &&
        isPlainRow(matrix[0]) &&
        isPlainRow(matrix[1]) &&
        isPlainRow(matrix[2])
    ) {
        const [first, second, third] = matrix
        return [
            [first[0], first[1], first[2], first[3] * scale],
            [second[0], second[1], second[2], second[3] * scale],
            [third[0], third[1], third[2], third[3] * scale],
            matrix[3]
        ]
    }
    return genericWorkingTranslationMatrix(matrix, scale)
}

/**
 * Scales the translation of the first three rows of a matrix of any shape.
 * @param {number[][]} matrix Occurrence placement in document coordinates.
 * @param {number} scale Source-to-working length factor.
 * @returns {number[][]} Mapped matrix following Array.prototype.map's hole and species handling.
 */
function genericWorkingTranslationMatrix(matrix, scale) {
    return matrix.map((row, axis) => (axis < 3 ? [...row.slice(0, 3), row[3] * scale] : row))
}

/**
 * Checks for a plain four-element row whose index copy equals its slice-and-spread copy.
 * @param {unknown} row Candidate matrix row.
 * @returns {boolean} Whether the row is an ordinary array of length four.
 */
function isPlainRow(row) {
    return Array.isArray(row) && row.constructor === Array && row.length === 4
}
