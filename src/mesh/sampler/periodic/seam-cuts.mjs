import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { createExactDataTupleKey, NumericOrder } from '../../../runtime/data-utils.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { CylinderSplineCuts } from '../cylinder/periodic-spline-cuts.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { projectBsplineEdgePcurve } from '../bspline/rails/rail-pcurves.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { WorkingPoint, WorkingUv } from '../geometry/working-point.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PcurveEvaluation } from '../bspline/rails/curve-on-surface-evaluation.mjs'
import { PcurveRailSampling } from '../bspline/rails/curve-on-surface-sampling.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { listBsplinePartStarts, resolveBsplineSharedSeamCuts } from '../bspline/owner-seams.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../sampling/edge-settings.mjs'
import { PeriodicExtrusionBands } from '../extrusion/boundaries/periodic-analytic-bands.mjs'
import { CircularCurveParameters } from '../../../brep/curves/curve-projection.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { PeriodicCircleSeam, PeriodicReplacementRange } from './seam-edge-sampling.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from './wire-domain.mjs'

/** Places pcurves on the periodic grid used by wire splitting along a line. */
export class PeriodicCutPlacement {
    /**
     * Translates the lower U extent into the period immediately preceding the cutting line.
     * Periodic range normalization uses the width computed from the grid endpoints.
     * @param {number} minimum Least U coordinate of the pcurve.
     * @param {number} seam U coordinate of the cutting line.
     * @param {number} period Difference of the two prepared grid joints.
     * @returns {number} U translation applied to every coefficient before intersection.
     */
    static shift(minimum, seam, period) {
        const lower = seam - period
        const width = seam - lower
        const difference = minimum - 0.5 * (lower + seam)
        const distance = Math.abs(difference)
        return distance <= 0.5 * width ? 0 : (difference > 0 ? -width : width) * Math.floor(distance / width + 0.5)
    }

    /**
     * Proves a donor's complete polynomial B-spline lies strictly between adjacent cut lines.
     * Planar B-spline bounds calculation bounds an in-domain curve by its poles. Using the full
     * basis also bounds a trimmed subarc, without segmenting it. Extrapolation, contact within
     * the intersector tolerance, and additional periodic copies retain the full solve.
     * @param {object} curve Donor 2D curve in working parametric units.
     * @param {number[]} domain Ordered edge trim in the stored basis.
     * @param {number} seam Cutting-line U coordinate.
     * @param {number} period Grid span.
     * @returns {boolean} Whether the trimmed curve provably has no interior intersections.
     */
    static excludesSpline(curve, domain, seam, period) {
        const { degree, knotVector: knots, controlPoints: poles } = curve
        if (
            curve.type !== 'bspline_curve' || curve.periodic || curve.weights || !(period > 0) ||
            !Array.isArray(poles) || !Array.isArray(knots) || !Number.isInteger(degree) || degree < 1 ||
            poles.length <= degree || knots.length !== poles.length + degree + 1 ||
            !(knots[degree] <= domain[0] && domain[0] <= domain[1] && domain[1] <= knots[poles.length])
        ) {
            return false
        }

        let minimum = Infinity
        let maximum = -Infinity
        for (const pole of poles) {
            if (!Number.isFinite(pole?.[0]) || !Number.isFinite(pole[1])) {
                return false
            }
            minimum = Math.min(minimum, pole[0])
            maximum = Math.max(maximum, pole[0])
        }
        const shift = PeriodicCutPlacement.shift(minimum, seam, period)
        // Shell assembly's intersection tolerance is 1e-10 in the pcurve's numerical units.
        // Keep the larger parameter tolerance margin on both sides of the box.
        if (!(minimum + shift > seam - period + 1e-9 && maximum + shift < seam - 1e-9)) {
            return false
        }
        for (let index = 0; index < knots.length; index += 1) {
            if (!Number.isFinite(knots[index]) || (index && knots[index] < knots[index - 1])) {
                return false
            }
        }
        return knots[degree] < knots[poles.length]
    }
}

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
const PERIOD = 2 * Math.PI

/**
 * Intersects a retained straight pcurve after shell assembly's periodic placement.
 * Wire splitting along a line calls periodic range normalization with [seam-period,seam]
 * before 2D curve intersection intersects the translated coefficients. The interval's
 * computed width can differ from the nominal period; moving a solved parameter
 * by a period afterward does not preserve the intersection arithmetic.
 * @param {object} pcurve Stored straight pcurve, optionally retaining working units.
 * @param {number[]} domain Increasing source-curve parameter interval.
 * @param {number} seam Periodic cutting line's U coordinate.
 * @param {number} [period=Math.PI*2] Surface period.
 * @returns {number[]} Strictly interior split parameters in intersection order.
 */
export function resolvePeriodicLineCutParameters(pcurve, domain, seam, period = Math.PI * 2) {
    return resolvePeriodicGridLineCutParameters(pcurve, domain, seam, seam + period - seam)
}

/**
 * Intersects the translated raw line using the grid span stored in shell assembly setup.
 * Rectangularly trimmed surface can adjust both joints independently of the selected periodic seam.
 * @param {object} pcurve Stored straight pcurve, optionally retaining working units.
 * @param {number[]} domain Increasing source-curve parameter interval.
 * @param {number} seam Working coordinate of the vertical cutting line.
 * @param {number} compositionPeriod Actual upper joint minus lower joint.
 * @param {boolean} [includesEnds=false] Whether to report crossings that are closer to an end than the parameter tolerance.
 * @returns {number[]} Pcurve intersection parameters, strictly interior ones unless the ends are included.
 */
export function resolvePeriodicGridLineCutParameters(pcurve, domain, seam, compositionPeriod, includesEnds = false) {
    const working = pcurve?.workingUnitPcurve ?? pcurve
    // 2D curve intersection dispatches two lines to conic intersection.
    // Its line-line intersection angular threshold is 1e-15.
    if (working?.type !== 'line' || Math.abs(working.direction[0]) < 1e-15) {
        return []
    }
    const [first, last] = domain
    let origin = working.origin[0]
    const direction = working.direction[0]
    const endpoints = domain.map((parameter) => origin + parameter * direction)
    const minimum = Math.min(...endpoints)
    const maximum = Math.max(...endpoints)
    const shift = PeriodicCutPlacement.shift(minimum, seam, compositionPeriod)
    origin += shift
    const upperDifference = maximum + shift - seam
    const nextShift = upperDifference > 0 ? -compositionPeriod : compositionPeriod
    const iterations = Math.trunc(1 + Math.abs(upperDifference) / compositionPeriod)
    const cuts = []
    const margin = includesEnds ? 0 : PARAMETRIC_COINCIDENCE_TOLERANCE
    for (let iteration = 0; iteration < iterations; iteration += 1) {
        // Line coincidence test promotes an isolated
        // intersection to a segment when both trim endpoints lie within
        // the greater of the intersection and parameter tolerances of the cutting line. Shell assembly
        // handles that segment as an on-seam edge; it does not split its middle.
        const coincident =
            Math.abs(origin + first * direction - seam) < PARAMETRIC_COINCIDENCE_TOLERANCE &&
            Math.abs(origin + last * direction - seam) < PARAMETRIC_COINCIDENCE_TOLERANCE
        const parameter = (seam - origin) / direction
        if (!coincident && parameter > first + margin && parameter < last - margin) {
            cuts.push(parameter)
        }
        origin += nextShift
    }
    return cuts
}

/**
 * Applies wire splitting's endpoint reuse before allocating a cut vertex.
 * The surface point, original 3D curve point, short surface arc and UV displacement
 * must all fit the existing vertex's tolerance. A near parameter alone does
 * not justify suppressing a physical replacement.
 * @param {object} chain Original physical B-spline interval.
 * @param {object} intersection Cutting-line parameter pair.
 * @param {object} surface Periodic analytic support in source units.
 * @param {object} settings Working scale.
 * @returns {number|null} Reused endpoint index, or null for a genuine interior cut.
 */
export function resolvePeriodicCutEndpoint(chain, intersection, surface, settings) {
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
    const pcurve = chain.samples[0].pcurve
    const parameter = intersection.parameter
    const uv = ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    const point = AnalyticGeometry.evaluateSurface(surface, uv).position
    const curvePoint = BsplineCurve.evaluateParametricPosition(chain.curve, parameter)
    // For an unbounded cone, one working unit corresponds to 0.01 radians of U resolution.
    const uResolution = surface.type === 'cone' ? 0.01 : 2 * Math.asin(Math.min(1, 1 / (2 * surface.radius * scale)))
    const vScale = surface.type === 'cone' ? scale / Trigonometry.cos(surface.semiAngle) : scale
    for (const endpoint of [1, 0]) {
        const index = chain.edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
        const vertex = index === 0 ? chain.edge.start : chain.edge.end
        const tolerance = Math.max(chain.edge.vertexTolerances?.[index] ?? 0, 1e-7 / scale)
        const endParameter = chain.domain[endpoint]
        const endUv = ProjectedPcurveEvaluation.evaluateUv(pcurve, endParameter)
        const middleUv = ProjectedPcurveEvaluation.evaluateUv(pcurve, 0.5 * (parameter + endParameter))
        const endPoint = AnalyticGeometry.evaluateSurface(surface, endUv).position
        const middlePoint = AnalyticGeometry.evaluateSurface(surface, middleUv).position
        if (
            distance(point, vertex) > tolerance ||
            distance(curvePoint, vertex) > tolerance + 2e-7 / scale ||
            distance(endPoint, middlePoint) > tolerance
        ) {
            continue
        }
        const uTolerance = Math.max(1e-10, Math.min(uResolution * tolerance * scale, (Math.PI * 2) / 3))
        const vTolerance = Math.max(1e-10, tolerance * scale)
        if (
            [uv, middleUv].every(
                (value) => Math.abs(value[0] - endUv[0]) <= uTolerance && Math.abs(value[1] - endUv[1]) * vScale <= vTolerance
            )
        ) {
            return endpoint
        }
    }
    return null
}

/**
 * Computes 3D point's component-ordered distance.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} last Last sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}

/**
 * Keeps the intersections of working pcurves with shell assembly's periodic grid lines for one mesh operation.
 *
 * Wire splitting along a line consumes only the working 2D curve, its trim, the grid placement and the fixed intersection tolerance.
 * Independent face visits reconstruct those same inputs as new objects, so the records are compared by value:
 * an edited pole, knot or copied range always gets its own solve.
 */
export class SplineCutRecords {
    // Own fields of every interpolated or copied polynomial pcurve, in definition order.
    static #PLAIN_FIELDS = ['type', 'degree', 'controlPoints', 'knotVector', 'weights', 'domain']

    /**
     * Captures the inputs of one intersection query and looks up an earlier identical one.
     * A plain polynomial pcurve is compared number by number in a bucket chosen from a few of them. A rational
     * curve, or one with further fields, uses the complete exact-data key instead. The caller skips this lookup
     * while evaluations are traced.
     * @param {object} curve Working pcurve before its periodic placement.
     * @param {number[]} domain Increasing retained edge range.
     * @param {number} seam U of the cutting line.
     * @param {number} period Span between the two prepared grid joints.
     * @returns {import('./types.mjs').SplineCutQuery|null} Query with its retained intersections, or null when nothing can be retained.
     */
    static find(curve, domain, seam, period) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage) {
            return null
        }
        const inputs = SplineCutRecords.#plainInputs(curve, domain, seam, period)
        if (inputs) {
            const key = 'periodic-spline-cuts:' + SplineCutRecords.#bucket(inputs)
            const record = storage.get(key)
            return { storage, key, inputs, cuts: record && SplineCutRecords.#sameInputs(record.inputs, inputs) ? record.cuts : null }
        }
        const tuple = createExactDataTupleKey(curve, domain, seam, period)
        if (!tuple) {
            return null
        }
        const key = 'periodic-pcurve-cuts:' + tuple
        return { storage, key, inputs: null, cuts: storage.get(key)?.cuts ?? null }
    }

    /**
     * Retains the intersections of a completed solve. A different query of the same bucket replaces them.
     * @param {import('./types.mjs').SplineCutQuery} query Inputs captured before the solve.
     * @param {{parameter: number, lineParameter: number}[]} cuts Crossings in traversal order, copied for the record.
     * @returns {void}
     */
    static retain(query, cuts) {
        const bytes = query.key.length * 2 + 192 + cuts.length * 96 + (query.inputs ? query.inputs.byteLength : 0)
        query.storage.set(query.key, { inputs: query.inputs, cuts: SplineCutRecords.copy(cuts) }, bytes)
    }

    /**
     * Copies intersections, which callers may extend or relabel.
     * @param {{parameter: number, lineParameter: number}[]} cuts Crossings in traversal order.
     * @returns {{parameter: number, lineParameter: number}[]} Independent crossings in the same order.
     */
    static copy(cuts) {
        return cuts.map((cut) => ({ parameter: cut.parameter, lineParameter: cut.lineParameter }))
    }

    /**
     * Writes the trim, grid and complete polynomial basis into one binary64 list. Periodic placement replaces
     * the third pole coordinate by zero, so the intersection never reads it.
     * @param {object} curve Working pcurve.
     * @param {number[]} domain Edge range.
     * @param {number} seam U of the cutting line.
     * @param {number} period Grid span.
     * @returns {Float64Array|null} Every number the solve reads, or null unless the curve is a plain polynomial B-spline.
     */
    static #plainInputs(curve, domain, seam, period) {
        const { degree, controlPoints, knotVector } = curve
        if (
            curve.type !== 'bspline_curve' ||
            curve.weights !== null ||
            !Array.isArray(controlPoints) ||
            !Array.isArray(knotVector) ||
            !SplineCutRecords.#isPair(curve.domain) ||
            !SplineCutRecords.#isPair(domain) ||
            !SplineCutRecords.#hasPlainFields(curve)
        ) {
            return null
        }
        const inputs = new Float64Array(9 + knotVector.length + 2 * controlPoints.length)
        inputs[0] = domain[0]
        inputs[1] = domain[1]
        inputs[2] = seam
        inputs[3] = period
        inputs[4] = degree
        inputs[5] = curve.domain[0]
        inputs[6] = curve.domain[1]
        inputs[7] = knotVector.length
        inputs[8] = controlPoints.length
        let offset = 9
        for (let index = 0; index < knotVector.length; index += 1) {
            const knot = knotVector[index]
            if (typeof knot !== 'number') {
                return null
            }
            inputs[offset] = knot
            offset += 1
        }
        for (let index = 0; index < controlPoints.length; index += 1) {
            const pole = controlPoints[index]
            if (!Array.isArray(pole) || typeof pole[0] !== 'number' || typeof pole[1] !== 'number') {
                return null
            }
            inputs[offset] = pole[0]
            inputs[offset + 1] = pole[1]
            offset += 2
        }
        return inputs
    }

    /**
     * Tests for an ordinary two-number interval.
     * @param {unknown} interval Candidate interval.
     * @returns {boolean} Whether both limits are plain numbers.
     */
    static #isPair(interval) {
        return Array.isArray(interval) && interval.length === 2 && typeof interval[0] === 'number' && typeof interval[1] === 'number'
    }

    /**
     * Tests that a curve has exactly the fields written by the interpolator, so no other field can reach the solver.
     * @param {object} curve Working pcurve.
     * @returns {boolean} Whether its own enumerable fields are the plain ones in definition order.
     */
    static #hasPlainFields(curve) {
        const keys = Object.keys(curve)
        const plain = SplineCutRecords.#PLAIN_FIELDS
        if (keys.length !== plain.length) {
            return false
        }
        for (let index = 0; index < plain.length; index += 1) {
            if (keys[index] !== plain[index]) {
                return false
            }
        }
        return true
    }

    /**
     * Selects a bucket from the trim, the grid line and a few poles. Equality is always decided by `#sameInputs`.
     * @param {Float64Array} inputs Captured inputs.
     * @returns {number} Bucket number, identical for identical inputs.
     */
    static #bucket(inputs) {
        const poles = 9 + inputs[7]
        const middle = poles + 2 * (inputs[8] >>> 1)
        return (
            inputs[0] +
            3 * inputs[1] +
            5 * inputs[2] +
            7 * inputs[poles] +
            11 * inputs[poles + 1] +
            13 * inputs[middle] +
            17 * inputs[middle + 1]
        )
    }

    /**
     * Compares two captured inputs by SameValue, which keeps signed zeros and NaN distinct from other numbers.
     * @param {Float64Array} first Recorded inputs.
     * @param {Float64Array} second Current inputs.
     * @returns {boolean} Whether both queries describe the same intersection problem.
     */
    static #sameInputs(first, second) {
        if (first.length !== second.length) {
            return false
        }
        for (let index = 0; index < first.length; index += 1) {
            if (!Object.is(first[index], second[index])) {
                return false
            }
        }
        return true
    }
}

/**
 * Finds the vertex at which an edge is already divided at a place.
 *
 * On a surface, the curve of an edge can be an approximation. The seam then meets it beside the edge. Where the seams of two faces are
 * closer together than such a vertex and the edge, they share the vertex. The seam of a single face can meet the edge several times in a
 * small space, which leaves several vertices.
 * @param {object} curve Curve of the edge.
 * @param {Map<number, number[]>} seamVertices Vertices by the curve parameter of each cut.
 * @param {number} parameter Curve parameter at which the seam of a face meets the edge.
 * @param {number[]} position Place on this seam.
 * @param {{repairPrecision?: number, modelPrecision?: number, lengthUnitScale?: number}} settings Unit and precision of the face.
 * @param {number} [foreign=seamVertices.size] Number of vertices at the start of the list that are not from the same face.
 * @returns {number|null} Parameter of the nearest such cut, or null when the edge has no vertex there.
 */
export function findSeamVertex(curve, seamVertices, parameter, position, settings, foreign = seamVertices.size) {
    const precision = Number(settings.repairPrecision ?? settings.modelPrecision) || 0
    const tolerance = Math.max(precision, 1e-7 / (Number(settings.lengthUnitScale) || 1))
    /** @type {(first: number[], second: number[]) => number} Distance between two points. */
    const measure = (first, second) => Math.sqrt(PlanarGeometry.squaredDistance3D(first, second))
    /** @type {(place: number, point: number[]) => number} Distance from a point to the edge at its parameter. */
    const measureGap = (place, point) => measure(CurveGeometry.evaluatePoint(curve, place), point)
    let nearest = null
    let shortest = Infinity
    let index = 0
    for (const [cut, vertex] of seamVertices) {
        const distance = measure(position, vertex)
        const isForeign = index < foreign
        index += 1
        if (distance >= shortest) {
            continue
        }
        const gap = distance > tolerance && isForeign ? Math.max(measureGap(cut, vertex), measureGap(parameter, position)) : 0
        if (distance <= tolerance + gap) {
            nearest = cut
            shortest = distance
        }
    }
    return nearest
}

/**
 * Tells whether a place on an edge is one of its ends.
 * @param {{start: number[], end: number[]}} edge Edge with its vertices.
 * @param {number[]} position Place on the edge.
 * @param {{lengthUnitScale?: number}} settings Unit of the face.
 * @returns {boolean} Whether a vertex of the edge lies there. The precision of the model does not count, because a seam can divide an edge
 *     closely beside its end.
 */
function isAtEnd(edge, position, settings) {
    const tolerance = 1e-7 / (Number(settings.lengthUnitScale) || 1)
    return [edge.start, edge.end].some((end) => PlanarGeometry.squaredDistance3D(end, position) <= tolerance * tolerance)
}

/**
 * Tells whether a cut reuses the vertex at one end of an edge.
 * @param {{start: number[], end: number[], parentCircleOccurrence?: object}} edge Edge, or part of an edge that earlier faces have divided.
 * @param {object} curve Curve of the edge.
 * @param {{parameter: number, position: number[]}} last Vertex at this end with its curve parameter.
 * @param {{parameter: number, position: number[]}} cut Place where the seam meets the edge.
 * @param {{repairPrecision?: number, modelPrecision?: number, lengthUnitScale?: number}} settings Unit and precision of the face.
 * @returns {boolean} Whether both are the same vertex. The precision of the model counts only beside the cut of an earlier face.
 */
export function reusesEnd(edge, curve, last, cut, settings) {
    const { start, end } = edge.parentCircleOccurrence ?? edge
    const vertex = last.position
    const isSourceVertex = [start, end].some((source) => PlanarGeometry.squaredDistance3D(source, vertex) === 0)
    return isSourceVertex
        ? isAtEnd({ start: vertex, end: vertex }, cut.position, settings)
        : findSeamVertex(curve, new Map([[last.parameter, vertex]]), cut.parameter, cut.position, settings) !== null
}

/**
 * Tells whether the seam of an elementary surface can divide a circle. It does so at the exact parameter of the vertex.
 * @param {object[]} owners Faces on the circle.
 * @returns {boolean} Whether one of them is a band on such a surface.
 */
export function hasElementarySeam(owners) {
    return owners.some(
        ({ surface, faceBoundCount }) => faceBoundCount >= 2 && ['cylinder', 'cone', 'sphere', 'torus'].includes(surface?.type)
    )
}

/**
 * Lists the places where the seam of an extruded or a spline surface divides a circle.
 * @param {object} edge Circular edge.
 * @param {object} circle Supporting circle.
 * @param {object} owner Face on the edge.
 * @param {number[]} range Increasing parameters at the ends of the edge.
 * @param {object} settings Working scale and complete shared owner records.
 * @returns {{parameter: number, position: number[]}[]} Parameters within the range and the vertices at these places.
 */
export function listFreeformCircleCuts(edge, circle, owner, range, settings) {
    const owners = [owner]
    const cuts =
        owner.surface.type === 'linear_extrusion'
            ? PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, circle, settings, range, PERIOD, owners).map(
                  (parameter) => ({
                      parameter,
                      position: PeriodicExtrusionBands.resolvePeriodicHealedSplitPosition(
                          edge,
                          circle,
                          parameter,
                          range,
                          PERIOD,
                          owners,
                          settings
                      )
                  })
              )
            : listBsplinePartStarts(owner, edge.id, settings)
    const isExact = hasElementarySeam(settings.edgeOwnerSamplingInputs.get(edge.id))
    return cuts
        .map(({ parameter, position }) => {
            const [own, projected] = [parameter, isExact ? CircularCurveParameters.projectPointParameter(circle, position) : parameter].map(
                (value) => value + PeriodicReplacementRange.measureTurns(circle, value, range)
            )
            // The curve of a spline surface meets the seam a little beside the vertex. Otherwise its own parameter has no rounding error.
            return { parameter: Math.abs(projected - own) > PARAMETRIC_COINCIDENCE_TOLERANCE ? projected : own, position }
        })
        .filter(({ parameter, position }) => range[0] < parameter && parameter < range[1] && !isAtEnd(edge, position, settings))
}

/**
 * Common division of a spline edge between its faces.
 *
 * The missing seam of a closed surface divides the edges on its border. A face that knew only its own seam would have other points on a
 * shared edge than its neighbor, and a gap would open between them.
 */
export class SplineDivision {
    static #divisions = new WeakMap()

    /**
     * Lists the places where the seams of all faces divide an edge.
     * @param {object} edge Edge on a spline curve or an ellipse.
     * @param {number[]} domain Increasing curve parameters at its ends.
     * @param {object} settings Working units and shared face owners.
     * @returns {{parameter: number, position: number[], faceId: number}[]} Cuts and their vertices. Where several seams meet the edge at
     *     the same place, the parameter of an elementary surface is the exact one. It comes first.
     */
    static listCuts(edge, domain, settings) {
        const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings)
        const vertices = new Map(cuts.map(({ parameter, position }) => [parameter, position]))
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        for (const owner of settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []) {
            if (owner.surface?.type !== 'bspline_surface') {
                continue
            }
            const foreign = vertices.size
            for (const { parameter: found, position } of listBsplinePartStarts(owner, edge.id, settings)) {
                const parameter = found + PeriodicReplacementRange.measureTurns(curve, found, domain)
                const isInside = domain[0] < parameter && parameter < domain[1] && !isAtEnd(edge, position, settings)
                if (isInside && findSeamVertex(curve, vertices, parameter, position, settings, foreign) === null) {
                    vertices.set(parameter, position)
                    cuts.push({ parameter, position, faceId: owner.faceId })
                }
            }
        }
        return cuts
    }

    /**
     * Divides a spline edge at the seams of all its faces.
     * @param {object} edge Edge on the border of a face.
     * @param {object} settings Shared face owners and discretization budget.
     * @returns {{seamVertices: Map<number, number[]>, chains: {parameter: number, position: number[]}[][]}|null} Vertices by the curve
     *     parameter of each cut and the points of the parts along the curve. Null when no seam divides the edge, or when only a spline
     *     band does, whose composition prepares the parts itself.
     */
    static resolve(edge, settings) {
        const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        // Before the mesh is prepared, there is no deflection and no polygon to share.
        if (settings.bsplineMissingSeamCompositionActive || owners.length < 2 || !(settings.linearDeflection > 0)) {
            return null
        }
        const cutters = owners.filter(
            ({ surface, faceBoundCount }) =>
                surface?.type === 'sphere' || (faceBoundCount >= 2 && ['bspline_surface', 'cylinder', 'cone'].includes(surface?.type))
        )
        const [cutter] = cutters
        if (!cutter || (cutters.length === 1 && cutter.surface.type === 'bspline_surface' && cutter.faceBoundCount === 2)) {
            return null
        }
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'bspline_curve') {
            return null
        }
        const isForward = edge.curveMatchesEdgeOrientation !== false
        const [start, end] = isForward ? [edge.start, edge.end] : [edge.end, edge.start]
        const domain =
            TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ??
            [start, end].map((point) => PcurveEvaluation.resolveCurveEndpointParameter(curve, point, settings))
        const cuts = SplineDivision.listCuts(edge, domain, settings).sort((first, second) => first.parameter - second.parameter)
        if (!cuts.length) {
            return null
        }
        const places = [{ parameter: domain[0], position: start }, ...cuts, { parameter: domain[1], position: end }]
        let divisions = SplineDivision.#divisions.get(settings.edgeOwnerSamplingInputs)
        if (!divisions) {
            divisions = new Map()
            SplineDivision.#divisions.set(settings.edgeOwnerSamplingInputs, divisions)
        }
        const key = JSON.stringify([
            edge.id,
            places.map(({ parameter }) => parameter),
            settings.linearDeflection,
            settings.angularDeflection,
            settings.lengthUnitScale,
            settings.modelPrecision,
            settings.workingBaseRepairPrecision
        ])
        let division = divisions.get(key)
        if (!division) {
            const parts = places.slice(1).map((last, index) => [places[index], last])
            division = {
                seamVertices: new Map(cuts.map(({ parameter, position }) => [parameter, position])),
                chains: parts.map((ends) => SplineDivision.#samplePart(edge, curve, ends, owners, settings))
            }
            divisions.set(key, division)
        }
        return division
    }

    /**
     * Lists the points of an edge that the seam of any face divides.
     * @param {object} edge Edge on the border of a face.
     * @param {object} settings Shared face owners and discretization budget.
     * @returns {{parameter: number, position: number[]}[]|null} Points along the curve, or null for an undivided edge.
     */
    static listPoints(edge, settings) {
        const division = SplineDivision.resolve(edge, settings)
        const chains = division?.chains ?? resolveBsplineSharedSeamCuts(edge, settings)?.map(({ samples }) => samples)
        return chains?.flatMap((chain, index) => (index === 0 ? chain : chain.slice(1))) ?? null
    }

    /**
     * Samples one part of an edge for all of its faces.
     * @param {object} edge Whole edge.
     * @param {object} curve Spline curve of the edge.
     * @param {{parameter: number, position: number[]}[]} ends First and last place of the part along the curve.
     * @param {object[]} owners Faces on the edge.
     * @param {object} settings Discretization budget and working units.
     * @returns {{parameter: number, position: number[]}[]} Points of the part along the curve, with the refinements of every face.
     */
    static #samplePart(edge, curve, [first, last], owners, settings) {
        const range = [first.parameter, last.parameter]
        const part = {
            ...TransferredEdgeRange.limitEdge(edge, range),
            start: first.position,
            end: last.position,
            curveMatchesEdgeOrientation: true
        }
        const edgeSettings = resolveEdgeEndpointDeflectionSettings(part, curve, settings, range)
        const initial = TangentialDeflection.resolveBsplineParameters(curve, ...range, edgeSettings)
        const parameters = PcurveRailSampling.resolveOwnerSplitParameters(
            part,
            curve,
            owners[0].surface,
            settings,
            initial,
            null,
            initial.length,
            edgeSettings
        )
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
        return parameters.map((parameter, index) => {
            const end = index === 0 ? first : index === parameters.length - 1 ? last : null
            const working = end ? null : BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, range)
            const position = end
                ? WorkingPoint.copy(end.position, end.position.slice())
                : WorkingPoint.retain(
                      working.map((value) => value / scale),
                      working,
                      scale
                  )
            return { parameter, position: BsplineSampleParameters.retainParameter(position, edge.curve, parameter, initial.length) }
        })
    }
}

/**
 * Resolves physical ellipse intervals and cut vertices from each periodic owner.
 * @param {object} edge Shared ellipse occurrence.
 * @param {object} ellipse Analytic supporting ellipse.
 * @param {object} settings Projection, ownership and working-unit context.
 * @returns {{domain: number[], cuts: object[]}} Source interval and physical seam cuts.
 */
export function resolvePeriodicMissingSeamEllipseCuts(edge, ellipse, settings) {
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
    if (settings.bsplineMissingSeamCompositionActive) {
        // The composition of a spline band takes the cuts of all faces from the shared division of the edge.
        return { domain, cuts: [] }
    }
    const cuts = SplineDivision.listCuts(edge, domain, settings)
    const extrusionOwners = (settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter(
        (owner) => owner.surface?.type === 'linear_extrusion'
    )
    const period = Math.PI * 2
    const extrusionCuts = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(
        edge,
        ellipse,
        settings,
        domain,
        period,
        extrusionOwners
    )
    for (const parameter of extrusionCuts) {
        if (cuts.some((cut) => Math.abs(cut.parameter - parameter) <= 1e-9)) {
            continue
        }
        const position = PeriodicExtrusionBands.resolvePeriodicHealedSplitPosition(
            edge,
            ellipse,
            parameter,
            domain,
            period,
            extrusionOwners,
            settings
        )
        if (position) {
            const { faceId } = extrusionCuts.computedIntersections.find((cut) => cut.parameter === parameter) ?? {}
            cuts.push({ parameter, position, faceId })
        }
    }
    return { domain, cuts }
}

/**
 * Reads the points of an edge that all of its faces share. The seams of these faces can divide it at several places.
 * @param {object} edge Edge on the border of a face.
 * @param {object} curve Curve of the edge.
 * @param {{faceId: number, surface: object}} face Spline face that reads the points, with its support surface.
 * @param {object} settings Shared face owners and discretization budget.
 * @returns {{seamVertices: Map<number, number[]>, readSamples: function(number[], boolean): {position: number[]}[]}|null} Vertices by
 *     the parameter of each cut, and access to the samples between two of them in the direction of the edge. Null when no seam divides it,
 *     or when only the seam of this face does. The composition of the face then samples the parts for all others.
 */
export function readSharedDivision(edge, curve, { faceId, surface }, settings) {
    let seamVertices, chains, domain
    if (curve?.type === 'bspline_curve') {
        const division = SplineDivision.resolve(edge, settings)
        ;({ seamVertices, chains } = division ?? {})
        domain = division && [chains[0][0].parameter, chains.at(-1).at(-1).parameter]
    } else if (curve?.type === 'circle') {
        const division = PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings)
        if (division?.composer?.faceId === faceId) {
            return null
        }
        seamVertices = division?.seamVertices
        domain = division && [division.first, division.last]
    } else if (curve?.type === 'ellipse') {
        const division = resolvePeriodicMissingSeamEllipseCuts(edge, curve, settings)
        seamVertices = new Map(division.cuts.map(({ parameter, position }) => [parameter, position]))
        domain = division.domain
    }
    if (!seamVertices?.size) {
        return null
    }
    chains ??= RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).computedSplitSampleChains
    const ends = [domain[0], ...NumericOrder.ascending([...seamVertices.keys()]), domain[1]]
    return chains
        ? {
              seamVertices,
              readSamples: ([from, to], isForward) => {
                  const parts = chains.filter((chain, index) => ends[index] >= from - 1e-9 && ends[index + 1] <= to + 1e-9)
                  const samples = parts.flatMap((chain, index) => chain.slice(index === 0 ? 0 : 1))
                  return isForward ? samples : samples.reverse()
              }
          }
        : null
}

/**
 * Projects B-spline replacements already present in the owner's topology replacement context.
 * Each physical interval gets its own pcurve construction projection lattice; an old
 * basis is retained only when shell assembly cuts that same owner's stored pcurve.
 * @param {object} edge Original B-spline occurrence.
 * @param {object} surface Periodic analytic support.
 * @param {object} settings Working units, precision and shared owners.
 * @param {number} faceId Current healing owner.
 * @param {boolean} reversed Whether the wire traverses decreasing parameters.
 * @param {{samplePolygon?:boolean}} [options={}] Whether an edge polygon is needed in addition to its stored projection.
 * @returns {object[]|null} Independently projected physical intervals.
 */
export function buildPeriodicBsplineChains(edge, surface, settings, faceId, reversed, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const retained = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    let original =
        options.samplePolygon === false
            ? projectBsplineEdgeEndpoints(edge, curve, surface, settings)
            : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { parameterOrder: 'curve' })
    if (original.length < 2 || !original[0].pcurve) {
        return null
    }
    let domain = retained ?? [original[0].parameter, original.at(-1).parameter]
    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings, faceId)
    if (cuts.computedCopiedDomain?.some((value, index) => value !== domain[index])) {
        domain = cuts.computedCopiedDomain
        edge = TransferredEdgeRange.limitEdge(edge, domain)
        original =
            options.samplePolygon === false
                ? projectBsplineEdgeEndpoints(edge, curve, surface, settings)
                : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { parameterOrder: 'curve' })
    }
    if (!cuts.length) {
        return [{ edge, curve, domain, samples: original, reversed }]
    }
    const parameters = [domain[0], ...NumericOrder.ascending(cuts.map((cut) => cut.parameter)), domain[1]]
    const intervals = parameters.slice(1).map((last, index) => [parameters[index], last])
    const seeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    const chains = []
    let previous = null
    for (const [first, last] of reversed ? intervals.toReversed() : intervals) {
        const endpointProjectionSeeds = [first === domain[0] ? seeds[0] : null, last === domain[1] ? seeds[1] : null]
        if (previous) {
            if (first === previous.domain[1]) {
                endpointProjectionSeeds[0] = previous.samples.at(-1).uv
            }
            if (last === previous.domain[0]) {
                endpointProjectionSeeds[1] = previous.samples[0].uv
            }
        }
        const pcurve = PcurveApproximation.build({ ...curve, domain: [first, last] }, surface, {
            ...settings,
            endpointProjectionSeeds
        })
        if (!pcurve) {
            return null
        }
        const endpoints = [first, last].map(
            (parameter) =>
                cuts.find((cut) => cut.parameter === parameter)?.position ??
                original.find((sample) => sample.parameter === parameter)?.position
        )
        const replacement = {
            ...TransferredEdgeRange.limitEdge(edge, [first, last]),
            start: endpoints[edge.curveMatchesEdgeOrientation === false ? 1 : 0],
            end: endpoints[edge.curveMatchesEdgeOrientation === false ? 0 : 1]
        }
        const evaluation = {
            pcurve,
            /**
             * Evaluates the retained owner projection at a source curve parameter.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            }
        }
        const samples =
            options.samplePolygon === false
                ? projectBsplineEdgeEndpoints(replacement, curve, surface, settings, evaluation)
                : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(replacement, surface, settings, {
                      parameterOrder: 'curve',
                      retainedEvaluation: evaluation
                  })
        previous = { edge, curve, domain: [first, last], samples, reversed }
        chains.push(previous)
    }
    chains.sort((first, last) => first.domain[0] - last.domain[0])
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [chains[0].samples[0].uv, chains.at(-1).samples.at(-1).uv], surface)
    return chains
}

/**
 * Reads only a physical interval's pcurve endpoints for topology and support bounds.
 * Its geometry is identical to the meshing projection; no deflection walk is needed.
 * @param {object} edge Physical source edge with endpoint vertices.
 * @param {object} curve Source B-spline descriptor.
 * @param {object} surface Hosting periodic support.
 * @param {object} settings Transfer and owner settings.
 * @param {object|null} [retainedEvaluation=null] Independently projected replacement pcurve.
 * @returns {object[]} Increasing-parameter endpoint samples, including coincident closed vertices.
 */
function projectBsplineEdgeEndpoints(edge, curve, surface, settings, retainedEvaluation = null) {
    const { evaluation, domain } = projectBsplineEdgePcurve(edge, curve, surface, settings, { retainedEvaluation })
    if (!evaluation?.pcurve || !domain?.every(Number.isFinite)) {
        return []
    }
    return domain.map((parameter, index) => ({
        parameter,
        position: (index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? edge.start : edge.end,
        uv: evaluation.evaluateUv(parameter),
        pcurve: evaluation.pcurve
    }))
}

/**
 * Selects physical edges which have more than one pcurve occurrence on this face.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`.
 * @returns {Set<unknown>|null} Face seam identities, or null when unavailable.
 */
export function collectFaceSeamIdentities(face) {
    const seen = new Set()
    const repeated = new Set()
    for (const bound of face.bounds) {
        for (const edge of bound.edges) {
            const identity = edge.physicalEdgeIdentity ?? edge.id ?? edge
            if (seen.has(identity)) {
                repeated.add(identity)
            } else {
                seen.add(identity)
            }
        }
    }
    return repeated.size ? repeated : null
}

/**
 * Seam edge orientation correction marks a pcurve INTERNAL if both of its actual
 * endpoints agree with either end of another pcurve on the same physical edge and face.
 * This test uses the mesh repair's working UVs before mesh-node tolerance registration.
 * @param {object[]} wires Wires in face traversal order.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {Map<unknown, unknown>} Coincident seam links.
 */
export function collectCoincidentSeamLinks(wires, scale) {
    const groups = new Map()
    const fixed = new Map()
    for (const wire of wires) {
        for (const occurrence of wire.seamPcurves ?? []) {
            const group = groups.get(occurrence.identity) ?? []
            if (!group.length) {
                groups.set(occurrence.identity, group)
            }
            const endpoints = occurrence.endpoints.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale])
            group.push({ wire, polygon: occurrence.polygon, endpoints })
        }
    }
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    for (const group of groups.values()) {
        for (const current of group) {
            const coincident = group.some(
                (other) =>
                    other !== current &&
                    current.endpoints.every((point) =>
                        other.endpoints.some((endpoint) => PlanarGeometry.squaredDistance2D(point, endpoint) < coincidenceToleranceSquared)
                    )
            )
            if (!coincident) {
                continue
            }
            let keys = fixed.get(current.wire)
            if (!keys) {
                keys = new Set()
                fixed.set(current.wire, keys)
            }
            for (let index = 1; index < current.polygon.length; index++) {
                keys.add(BoundaryConstraintEdges.edgeKey(current.polygon[index - 1], current.polygon[index]))
            }
        }
    }
    return fixed
}
