import { determineLineCurveTransition, boundedLineResults } from '../../intersections/bounded-lines.mjs'
import { clipLineBsplineNullSegments } from '../../curves/line-segments.mjs'
import { intersectMonotonePcurveWithLine } from '../../pcurves/retained-owner-pcurve.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-bounds.mjs'
import { Trigonometry } from '../../surfaces/analytic/numeric/elementary-functions.mjs'
import { PlanarCircleGeometry, positionOnDomain, transitions } from '../geometry/conic-geometry.mjs'
import { PeriodicIntersection } from '../../intersections/curve-polygons.mjs'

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

/**
 * Intersects bounded lines during wire repair.
 * The tool supplies 1e-10 endpoint tolerances; the intersector independently
 * raises its geometric tolerance to parameter tolerance.
 * @param {object} first First projected line.
 * @param {number[]} firstRange First increasing parameter interval.
 * @param {object} second Second projected line.
 * @param {number[]} secondRange Second increasing parameter interval.
 * @returns {{points: number[][], segments: number[][]}} Intersection parameters.
 */
export function intersectPlanarLines(first, firstRange, second, secondRange) {
    const result = intersectPlanarLineResult(first, firstRange, second, secondRange)
    if (!result) {
        return { points: [], segments: [] }
    }
    if (result.kind === 'point') {
        return { points: [[result.u1, result.u2, result.pos1, result.pos2]], segments: [] }
    }
    return { points: [], segments: [[result.u1, result.last.u1, result.u2, result.last.u2]] }
}

/**
 * Returns the bounded line result with endpoint transition positions.
 * @param {object} first First projected line.
 * @param {number[]} firstRange First increasing parameter interval.
 * @param {object} second Second projected line.
 * @param {number[]} secondRange Second increasing parameter interval.
 * @returns {object|null} Point or bounded segment, or null when disjoint.
 */
export function intersectPlanarLineResult(first, firstRange, second, secondRange) {
    const [dx, dy] = second.direction,
        [firstParameter, lastParameter] = secondRange
    const result = boundedLineResults(
        first.origin,
        { dx: first.direction[0], dy: first.direction[1], first: firstRange[0], last: firstRange[1] },
        {
            origin: second.origin,
            dx,
            dy,
            first: firstParameter,
            last: lastParameter,
            start: [second.origin[0] + firstParameter * dx, second.origin[1] + firstParameter * dy],
            end: [second.origin[0] + lastParameter * dx, second.origin[1] + lastParameter * dy]
        },
        1e-10,
        1e-10
    )
    return result
}

/**
 * Intersects trimmed planar lines and circles with conic intersection's
 * geometric tolerance tube and retained parameter ordering.
 *
 * @param {object} line Projected line.
 * @param {number[]} lineRange Retained increasing line interval.
 * @param {object} circle Projected circle.
 * @param {number[]} circleRange Retained increasing circular interval.
 * @returns {number[][]} Line/circle parameters and endpoint positions (0=head, 1=middle, 2=end).
 */
export function intersectPlanarLineCircle(line, lineRange, circle, circleRange) {
    const tolerance = 1e-10
    const [dx, dy] = line.direction
    const offset = circle.origin.map((value, axis) => value - line.origin[axis])
    const distance = Math.abs(offset[0] * dy - offset[1] * dx)
    const radius = circle.majorRadius
    if (distance > radius + tolerance) {
        return []
    }
    let alpha = 0
    if (
        distance <= radius - tolerance ||
        (radius > distance + tolerance && 4 * (radius * radius - distance * distance) > tolerance * tolerance)
    ) {
        alpha = Math.atan2(Math.sqrt(Math.max(0, radius * radius - distance * distance)), distance)
    }
    // implicit line coefficients and signed angle between 2D directions determine the original circle phase.
    const a = dy
    const b = -dx
    const c = -(a * line.origin[0] + b * line.origin[1])
    const signedDistance = a * circle.origin[0] + b * circle.origin[1] + c
    let angle = directionAngle(circle.xAxis, line.direction) + (signedDistance > 0 ? Math.PI / 2 : -Math.PI / 2)
    if (angle < 0) {
        angle += Math.PI * 2
    } else if (angle > Math.PI * 2) {
        angle -= Math.PI * 2
    }
    const direct = circle.xAxis[0] * circle.yAxis[1] - circle.xAxis[1] * circle.yAxis[0] > 0
    const phases = alpha * radius < tolerance ? [angle] : [angle - alpha, angle + alpha]
    const result = []
    for (let phase of phases) {
        if (!direct) {
            phase = -phase
        }
        // Curve intersection's periodic interval normalizes the geometric interval before
        // intersecting the trim domain, then normalizes the resulting interval again.
        // Line projection and domain clipping evaluates that canonical representative;
        // only the exported circular parameter is shifted back into the original trim.
        while (phase > Math.PI * 2) {
            phase -= Math.PI * 2
        }
        while (phase < 0) {
            phase += Math.PI * 2
        }
        phase += Math.ceil((circleRange[0] - tolerance / radius - phase) / (Math.PI * 2)) * Math.PI * 2
        if (phase > circleRange[1] + tolerance / radius) {
            continue
        }
        const circlePosition = positionOnCurve(phase, circleRange, tolerance / radius)
        if (circlePosition !== 1) {
            phase = circleRange[circlePosition === 0 ? 0 : 1]
        }
        let projectionPhase = phase
        if (circlePosition === 1) {
            while (projectionPhase > Math.PI * 2) {
                projectionPhase -= Math.PI * 2
            }
            while (projectionPhase < 0) {
                projectionPhase += Math.PI * 2
            }
        }
        const point = circle.evaluateUv(projectionPhase)
        let parameter = (point[0] - line.origin[0]) * dx + (point[1] - line.origin[1]) * dy
        if (parameter < lineRange[0] - tolerance || parameter > lineRange[1] + tolerance) {
            continue
        }
        const linePosition = positionOnCurve(parameter, lineRange, tolerance)
        if (linePosition !== 1) {
            parameter = lineRange[linePosition === 0 ? 0 : 1]
        }
        result.push([parameter, phase, linePosition, circlePosition])
    }
    return result.sort((first, second) => first[0] - second[0])
}

/**
 * Classifies 2D intersection results endpoint tolerance without changing an interior parameter.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {number} Value.
 */
function positionOnCurve(parameter, range, tolerance) {
    if (Math.abs(parameter - range[0]) <= tolerance) {
        return 0
    }
    if (Math.abs(parameter - range[1]) <= tolerance) {
        return 2
    }
    return 1
}

/**
 * Computes the signed angle between two unit directions using asin or acos.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function directionAngle(first, second) {
    const cosine = first[0] * second[0] + first[1] * second[1]
    const sine = first[0] * second[1] - first[1] * second[0]
    if (cosine > -0.70710678118655 && cosine < 0.70710678118655) {
        return sine > 0 ? Math.acos(cosine) : -Math.acos(cosine)
    }
    if (cosine > 0) {
        return Math.asin(sine)
    }
    return sine > 0 ? Math.PI - Math.asin(sine) : -Math.PI - Math.asin(sine)
}

/**
 * Intersects a planar line with a hyperbola or parabola in its retained parameterization.
 * Curve intersection's implicit-line/parametric-conic equation is quadratic in the parabola
 * parameter, or in exp(parameter) for a hyperbola. Interval acceptance follows
 * Edge intersection check' parameter tolerance guard.
 * @param {object} line Projected line.
 * @param {number[]} lineRange Increasing line interval.
 * @param {object} conic Projected nonperiodic conic.
 * @param {number[]} conicRange Increasing conic interval.
 * @returns {number[][]} Line/conic crossing parameters.
 */
export function intersectPlanarLineConic(line, lineRange, conic, conicRange) {
    const a = line.direction[1]
    const b = -line.direction[0]
    const c = -(a * line.origin[0] + b * line.origin[1])
    const origin = a * conic.origin[0] + b * conic.origin[1] + c
    const x = a * conic.xAxis[0] + b * conic.xAxis[1]
    const y = a * conic.yAxis[0] + b * conic.yAxis[1]
    const parameters = conic.type === 'parabola'
        ? quadraticRoots(x / (4 * conic.focalLength), y, origin)
        : quadraticRoots(x * conic.majorRadius + y * conic.minorRadius, 2 * origin,
            x * conic.majorRadius - y * conic.minorRadius).filter((value) => value > 0).map(Math.log)
    const result = []
    for (const parameter of parameters) {
        if (parameter < conicRange[0] - 1e-9 || parameter > conicRange[1] + 1e-9) {
            continue
        }
        const uv = conic.evaluateUv(parameter)
        const lineParameter = (uv[0] - line.origin[0]) * line.direction[0] + (uv[1] - line.origin[1]) * line.direction[1]
        if (lineParameter < lineRange[0] - 1e-9 || lineParameter > lineRange[1] + 1e-9) {
            continue
        }
        // Points with two endpoint transitions need no adjacent repair.
        if (lineRange.some((value) => Math.abs(value - lineParameter) <= 1e-10) &&
            conicRange.some((value) => Math.abs(value - parameter) <= 1e-10)) {
            continue
        }
        result.push([lineParameter, parameter])
    }
    return result.sort((first, last) => first[0] - last[0])
}

/**
 * Uses the stable normalized quadratic branch of polynomial root solver.
 * @param {number} a First scalar in the calculation.
 * @param {number} b Second scalar in the calculation.
 * @param {number} c C used by the operation.
 * @returns {number[]} Value.
 */
function quadraticRoots(a, b, c) {
    if (Math.abs(a) <= 1e-30) {
        return Math.abs(b) <= 1e-30 ? [] : [-c / b]
    }
    const p = b / a
    const q = c / a
    let discriminant = p * p - 4 * q
    if (Math.abs(discriminant) <= 3 * Number.EPSILON * (p * p + Math.abs(4 * q))) {
        discriminant = 0
    }
    if (discriminant < 0) {
        return []
    }
    if (discriminant === 0) {
        return [-0.5 * p]
    }
    const first = -(p > 0 ? p + Math.sqrt(discriminant) : p - Math.sqrt(discriminant)) / 2
    return [first, q / first]
}

const period = Math.PI * 2
const resolution = 2.2250738585072014e-308

/**
 * Intersects the second circle with both radial boundaries of the first circle's tolerance tube.
 * @param {object} first First operand with `origin`, `majorRadius`, `xAxis`.
 * @param {object} second Second operand with `origin`, `majorRadius`, `xAxis`.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {{ intervals: unknown[][], identical: boolean }} Value.
 */
function geometricCircleIntervals(first, second, tolerance) {
    const r1 = first.majorRadius
    const r2 = second.majorRadius
    const delta = [second.origin[0] - first.origin[0], second.origin[1] - first.origin[1]]
    const distance = Math.sqrt(PlanarCircleGeometry.dot(delta, delta))
    if (distance > r1 + r2 + tolerance) {
        return { intervals: [], identical: false }
    }
    if (distance <= tolerance && Math.abs(r1 - r2) <= tolerance) {
        return { intervals: [[0, period]], identical: true }
    }
    if (distance <= Math.abs(r1 - r2) - tolerance) {
        return { intervals: [], identical: false }
    }

    /**
     * Computes one intersection phase from the radius of a tolerance boundary.
     * @param {number} radius Radius used by the operation.
     * @returns {{ phase: number, dy: number }} Value.
     */
    function boundary(radius) {
        const squared = radius * radius
        const dx = (squared + distance * distance - r2 * r2) / (distance + distance)
        const disc = squared - dx * dx
        const dy = disc >= 0 ? Math.sqrt(disc) : 0
        return { phase: Trigonometry.atan2(dy, dx), dy }
    }
    const outer = boundary(r1 + tolerance).phase
    let ranges = [[-outer, outer]]
    if (distance <= r1 + r2 - tolerance) {
        const inner = boundary(r1 - tolerance)
        if (inner.dy !== 0) {
            const lower = inner.phase < outer ? inner.phase : outer
            const upper = inner.phase > outer ? inner.phase : outer
            if (lower > 0) {
                ranges = [
                    [-upper, -lower],
                    [lower, upper]
                ]
            } else {
                ranges = [[-upper, upper]]
            }
        }
    }

    const axis = first.xAxis
    const other = distance <= resolution ? second.xAxis : delta
    const magnitude = Math.sqrt(PlanarCircleGeometry.dot(axis, axis)) * Math.sqrt(PlanarCircleGeometry.dot(other, other))
    let rotation = PlanarCircleGeometry.signedAngle(PlanarCircleGeometry.dot(axis, other) / magnitude, PlanarCircleGeometry.cross(axis, other) / magnitude, Math.SQRT1_2)
    if (!PlanarCircleGeometry.isDirect(first)) {
        rotation = -rotation
    }
    return { intervals: ranges.map(([a, b]) => PeriodicIntersection.shortInterval(a + rotation, b + rotation)), identical: false }
}

/**
 * Projects an interval onto the opposite circle, clips it, then reconstructs the first circle's solution interval.
 * @param {unknown} first First operand in the calculation.
 * @param {unknown} second Second operand in the calculation.
 * @param {unknown} firstDomain First domain used by the operation.
 * @param {unknown} secondDomain Second domain used by the operation.
 * @param {{ intervals: unknown[][], identical: boolean }} geometric Input geometric supplying `identical`, `intervals`.
 * @returns {unknown[][]} Solutions.
 */
function collectSolutions(first, second, firstDomain, secondDomain, geometric) {
    const result = []
    for (const tube of geometric.intervals) {
        for (const clipped of PeriodicIntersection.intersect(firstDomain, tube)) {
            let a = PlanarCircleGeometry.parameter(second, PlanarCircleGeometry.value(first, clipped[0]))
            const b = PlanarCircleGeometry.parameter(second, PlanarCircleGeometry.value(first, clipped[1]))
            let projected
            if (geometric.identical) {
                if (a >= period) {
                    a -= period
                }
                projected = [a, a + clipped[1] - clipped[0]]
            } else {
                projected = PeriodicIntersection.shortInterval(a, b)
            }
            for (const secondInterval of PeriodicIntersection.intersect(secondDomain, projected)) {
                const lower = PlanarCircleGeometry.parameter(first, PlanarCircleGeometry.value(second, secondInterval[0]))
                const upper = PlanarCircleGeometry.parameter(first, PlanarCircleGeometry.value(second, secondInterval[1]))
                const restored = geometric.identical ? PeriodicIntersection.interval(lower, upper) : PeriodicIntersection.shortInterval(lower, upper)
                if (geometric.identical) {
                    if (restored[1] <= restored[0]) {
                        restored[1] += period
                    }
                    if (restored[0] >= period) {
                        restored[0] -= period
                        restored[1] -= period
                    }
                }
                result.push([restored, secondInterval])
            }
        }
    }
    return result
}

/**
 * Resolves one endpoint against the original retained geometric domain and records any actual clamp.
 * @param {unknown} raw Raw used by the operation.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @returns {unknown} Value produced by the current operation.
 */
function lowerEndpoint(raw, range) {
    let phase = PeriodicIntersection.normalizeOnCircleDomain(raw, range)
    if (phase < range[0]) {
        if (raw < range[0]) {
            return [range[0], true]
        }
        phase = raw
    }
    if (phase > range[1]) {
        return raw > range[1] ? [range[1], true] : [raw, false]
    }
    return [phase, false]
}

/**
 * Intersects two circular pcurves in the plane.
 * Outputs ordered intersection events on the original scopes, including endpoint transitions.
 * @param {object} first First operand with `majorRadius`, `origin`.
 * @param {number[]} firstRange First range used by the operation.
 * @param {object} originalSecond Input original second supplying `yAxis`.
 * @param {number[]} secondRange Second range used by the operation.
 * @param {number} [tolerance] Comparison tolerance in the same space as the tested values.
 * @returns {{ points: unknown[], segments: unknown[] }} Value.
 */
export function intersectPlanarCircles(first, firstRange, originalSecond, secondRange, tolerance = 1e-10) {
    const indirect = PlanarCircleGeometry.isDirect(first) !== PlanarCircleGeometry.isDirect(originalSecond)
    const second = indirect ? { ...originalSecond, yAxis: originalSecond.yAxis.map((value) => -value) } : originalSecond
    const workingRange = indirect ? [period - secondRange[1], period - secondRange[0]] : secondRange
    const geometric = geometricCircleIntervals(first, second, tolerance)
    const points = []
    const segments = []
    if (!geometric.intervals.length) {
        return { points, segments }
    }
    const firstEnds = firstRange.map((phase) => PlanarCircleGeometry.value(first, phase))
    const secondEnds = secondRange.map((phase) => PlanarCircleGeometry.value(originalSecond, phase))
    const solutions = collectSolutions(
        first,
        second,
        PeriodicIntersection.circleIntersectionDomain(firstRange),
        PeriodicIntersection.circleIntersectionDomain(workingRange),
        geometric
    )
    const lengthTolerance = tolerance < 1e-10 ? 1e-10 : tolerance + tolerance
    const opposite =
        PlanarCircleGeometry.squareDistance(first.origin, second.origin) > first.majorRadius * first.majorRadius + second.majorRadius * second.majorRadius
    for (const [one, two] of solutions) {
        if (
            first.majorRadius * Math.abs(one[1] - one[0]) <= lengthTolerance &&
            second.majorRadius * Math.abs(two[1] - two[0]) <= lengthTolerance
        ) {
            one[0] = one[1] = (one[0] + one[1]) * 0.5
            two[0] = two[1] = (two[0] + two[1]) * 0.5
        }
        const [firstPhase, firstClamped] = lowerEndpoint(one[0], firstRange)
        const [secondPhase, secondClamped] = lowerEndpoint(two[opposite ? 1 : 0], workingRange)
        if (
            (firstClamped || secondClamped) &&
            PlanarCircleGeometry.squareDistance(PlanarCircleGeometry.value(first, firstPhase), PlanarCircleGeometry.value(second, secondPhase)) > lengthTolerance * lengthTolerance
        ) {
            continue
        }
        const start = event(firstPhase, secondPhase)
        if (one[0] === one[1] && two[0] === two[1]) {
            points.push(start)
            continue
        }
        let lastFirst = PeriodicIntersection.normalizeOnCircleDomain(one[1], firstRange)
        if (lastFirst < firstPhase) {
            lastFirst += period
        }
        const lastSecond = PeriodicIntersection.normalizeOnCircleDomain(two[opposite ? 0 : 1], workingRange)
        const end = event(lastFirst, lastSecond)
        if (!opposite && (!indirect || !geometric.identical) && lastSecond < secondPhase) {
            end.parameters[1] = indirect ? period - (lastSecond + period) : lastSecond + period
        }
        segments.push({ first: start, last: end, opposite: opposite !== indirect })
    }
    return { points, segments }

    /**
     * Constructs a transition using the unreduced working point and restores the original circle orientation.
     * @param {unknown} firstPhase First phase used by the operation.
     * @param {number} secondPhase Second phase used by the operation.
     * @returns {{ uv: unknown[], parameters: unknown[], transitions: unknown[][] }} Value.
     */
    function event(firstPhase, secondPhase) {
        const a = PlanarCircleGeometry.derivatives(first, firstPhase)
        const b = PlanarCircleGeometry.derivatives(second, secondPhase)
        if (indirect) {
            b.tangent = b.tangent.map((value) => -value)
        }
        const phase = indirect ? period - secondPhase : secondPhase
        const firstPosition = positionOnDomain(a.point, firstPhase, firstRange, firstEnds, tolerance)
        const secondPosition = positionOnDomain(b.point, phase, secondRange, secondEnds, tolerance)
        return { uv: a.point, parameters: [firstPhase, phase], transitions: transitions(a, b, firstPosition, secondPosition) }
    }
}
