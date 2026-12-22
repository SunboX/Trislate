import { determineLineCurveTransition } from '../../intersections/line-curve-transition.mjs'
import { clipLineBsplineNullSegments } from '../../curves/line-bspline-null-segments.mjs'
import { intersectMonotonePcurveWithLine } from '../../pcurves/monotone-pcurve-line-intersections.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-adaptor.mjs'

/**
 * Applies bounded line/spline intersections, null segments and C1 interval endpoint pairs.
 * @param {object} line Normalized planar line adaptor.
 * @param {number[]} lineRange Retained line parameter domain.
 * @param {object} spline Polynomial B-spline pcurve.
 * @param {number[]} splineRange Retained pcurve parameter domain.
 * @param {object} [options={}] Adaptor, tolerance and output-order options.
 * @returns {number[][]|null} Point parameters and positions, or null for the general path.
 */
export function intersectPlanarLineBspline(line, lineRange, spline, splineRange, options = {}) {
    if (spline.periodic === true || spline.weights) {
        return null
    }
    const tolerance = options.lineTolerance ?? 1e-10,
        curveTolerance = options.curveTolerance ?? 1e-10
    const bounds = options.adaptorBounds ?? spline.domain,
        adaptor = createPlanarBsplineAdaptor(spline, bounds)
    /**
     * Computes line value for line B-spline intersections.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value produced by the current operation.
     */
    const lineValue = (parameter) => line.origin.map((coordinate, axis) => coordinate + parameter * line.direction[axis])
    const lineEnds = lineRange.map(lineValue),
        splineEnds = splineRange.map((p) => adaptor.value(p))
    const interiorKnots = [...new Set(spline.knotVector)].filter((knot) => knot > bounds[0] && knot < bounds[1])
    const composite = interiorKnots.some((knot) => spline.knotVector.filter((value) => value === knot).length >= spline.degree)
    const result = [],
        segmentResults = []
    let unsupported = false
    /**
     * Inserts traversal ordered points, retaining transition-distinct coincidences.
     * Merge matching transitions only when both parameter differences are below 1e-8.
     * @param {number[]} point Intersection parameters and positions.
     * @param {number[]} direction Transition types, situations and tangent direction flag.
     * @returns {void}
     */
    const insert = (point, direction) => {
        for (const existing of result) {
            if (
                Math.abs(existing[0] - point[0]) < 1e-8 &&
                Math.abs(existing[1] - point[1]) < 1e-8 &&
                existing[2] === point[2] &&
                existing[3] === point[3] &&
                existing.slice(4).every((value, index) => value === direction[index])
            ) {
                return
            }
        }
        const orderAxis = options.curveFirst ? 1 : 0
        const index = result.findIndex((other) => other[orderAxis] >= point[orderAxis])
        if (index < 0) {
            result.push([...point, ...direction])
        } else {
            result.splice(index, 0, [...point, ...direction])
        }
    }
    /**
     * Handles the roots and endpoint checks belonging to one C1 interval.
     * @param {number[]} interval Current curve interval.
     * @param {number[]} roots Root parameters.
     * @param {number[][]|undefined} endpoints Interval endpoint points.
     * @param {object} _adaptor Shared stateful evaluator.
     * @param {number[][]} intervals Null intervals before line-domain clipping.
     * @returns {void}
     */
    function onInterval(interval, roots, endpoints, _adaptor, intervals) {
        if (!endpoints) {
            endpoints = splineEnds
        }
        const seenLine = [false, false],
            seenSpline = [false, false]
        /**
         * Applies transition classification and inserts the resulting point.
         * Implicit and parametric curve intersection uses squared derivative tolerance 1e-12 and angular tolerance 1e-8.
         * @param {number} lineParameter Parameter on the line.
         * @param {number} parameter Parameter on the spline.
         * @param {number} linePosition Line-domain position.
         * @param {number} splinePosition Spline-domain position.
         * @returns {void}
         */
        function add(lineParameter, parameter, linePosition, splinePosition) {
            const transition = determineLineCurveTransition(line.direction, adaptor.derivatives(parameter, 2))
            if (
                composite &&
                splinePosition !== 1 &&
                Math.abs(parameter - bounds[0]) >= 1e-8 &&
                Math.abs(parameter - bounds[1]) >= 1e-8 &&
                parameter > bounds[0] &&
                parameter < bounds[1]
            ) {
                splinePosition = 1
            }
            insert([lineParameter, parameter, linePosition, splinePosition], transition)
        }
        for (const parameter of roots) {
            const p = adaptor.value(parameter)
            const lineParameter = (p[0] - line.origin[0]) * line.direction[0] + (p[1] - line.origin[1]) * line.direction[1]
            if (lineParameter < lineRange[0] && distance(p, lineEnds[0]) > tolerance) {
                continue
            }
            if (lineParameter > lineRange[1] && distance(p, lineEnds[1]) > tolerance) {
                continue
            }
            const derivativePoint = adaptor.derivatives(parameter, 2)[0]
            const linePosition = position(lineValue(lineParameter), lineParameter, lineEnds, lineRange, tolerance)
            const splinePosition = position(derivativePoint, parameter, endpoints, interval, curveTolerance)
            if (linePosition === 0) {
                seenLine[0] = true
            } else if (linePosition === 2) {
                seenLine[1] = true
            }
            if (splinePosition === 0) {
                seenSpline[0] = true
            } else if (splinePosition === 2) {
                seenSpline[1] = true
            }
            add(lineParameter, parameter, linePosition, splinePosition)
        }
        for (const pairs of clipLineBsplineNullSegments(spline, adaptor, bounds, intervals, line, lineRange, tolerance)) {
            const hits = pairs.map(([u, v]) => {
                const p = adaptor.derivatives(v, 2)[0]
                const lp = position(lineValue(u), u, lineEnds, lineRange, tolerance)
                const sp = position(p, v, endpoints, interval, curveTolerance)
                return [
                    u,
                    v,
                    lp,
                    sp,
                    ...(options.includeTransitions ? determineLineCurveTransition(line.direction, adaptor.derivatives(v, 2)) : [])
                ]
            })
            const onlyOnePoint =
                distance(lineValue(hits[0][0]), lineValue(hits[1][0])) <= (options.coincidenceTolerance ?? 1e-10) &&
                distance(adaptor.value(hits[0][1]), adaptor.value(hits[1][1])) <= (options.coincidenceTolerance ?? 1e-10)
            for (const [, , lp, sp] of onlyOnePoint ? hits.slice(0, 1) : hits) {
                if (lp === 0) {
                    seenLine[0] = true
                } else if (lp === 2) {
                    seenLine[1] = true
                }
                if (sp === 0) {
                    seenSpline[0] = true
                } else if (sp === 2) {
                    seenSpline[1] = true
                }
            }
            if (onlyOnePoint) {
                add(...hits[0])
            } else {
                segmentResults.push(hits)
            }
        }
        for (let i = 0; i < 2; i += 1) {
            if (!seenLine[i]) {
                for (let j = 0; j < 2; j += 1) {
                    if (!seenSpline[j]) {
                        if (distance(lineEnds[i], endpoints[j]) <= Math.max(tolerance, curveTolerance)) {
                            add(lineRange[i], interval[j], i ? 2 : 0, j ? 2 : 0)
                        }
                    }
                }
            }
        }
    }
    const roots = intersectMonotonePcurveWithLine(spline, splineRange, line, {
        ...options,
        adaptor,
        endpoints: splineEnds,
        onInterval,
        allowIntervals: true
    })
    options.onSegments?.(segmentResults)
    return roots === null || unsupported
        ? null
        : [
              ...result.map((entry) => entry.slice(0, options.includeTransitions ? 9 : 4)),
              ...(options.includeSegmentFirstPoints ? segmentResults.map((segment) => segment[0]) : [])
          ]
}

/**
 * Classifies endpoint positions by comparing distances to the domain limits.
 * @param {number[]} point Intersection point.
 * @param {number} parameter Intersection parameter.
 * @param {number[][]} endpoints Domain endpoint points.
 * @param {number[]} range Domain endpoint parameters.
 * @param {number} tolerance Endpoint tolerance.
 * @returns {number} Head, middle or end position.
 */
function position(point, parameter, endpoints, range, tolerance) {
    let result = distance(point, endpoints[0]) <= tolerance ? 0 : 1
    if (distance(point, endpoints[1]) <= tolerance && (result !== 0 || Math.abs(parameter - range[1]) < Math.abs(parameter - range[0]))) {
        result = 2
    }
    return result
}
/**
 * Computes the 2D Euclidean distance.
 * @param {number[]} first First point.
 * @param {number[]} second Second point.
 * @returns {number} Euclidean distance.
 */
function distance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1]
    return Math.sqrt(x * x + y * y)
}
