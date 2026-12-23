import { GeometryMath, CurveGeometry } from '../surfaces/analytic/vector-utils.mjs'
import { solveScalarFunctionRoot, solveBracketedFunctionRoot } from '../numeric/scalar-roots.mjs'
import { InverseTrigonometry } from '../surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'

/** Projects a point onto a finite curve, searching each interval of continuous second derivatives separately. */
export class AdaptorCurveProjection {
    /**
     * Refines a closest-point estimate by sampling the curve and solving for a stationary distance.
     * Accept the global minimum within tolerance. Otherwise sample 25 equal parameter segments
     * and start a local search near the best sample. Later passes narrow the interval around the
     * retained parameter and compare new samples with the best sampled distance.
     * @param {number[]} point Target in working coordinates.
     * @param {object|null} extremaProjection Global candidate with squared distance, or null if no stationary point was found.
     * @param {number[]} curveBounds Limits of the initial parameter search.
     * @param {number} precision Maximum distance in working units for accepting a sample immediately.
     * @param {object} adaptor Provides point evaluation, a local distance search and optional residual evaluation.
     * @param {import('../surfaces/bspline/curves/types.mjs').ProjectedSegmentSampler|null} [sampleSegments=null] Optional batch point evaluator.
     * @returns {object} Retained parameter, point and squared distance, with a residual when available.
     */
    static refineGeometricProjection(point, extremaProjection, curveBounds, precision, adaptor, sampleSegments = null) {
        const debugIsoCurveRoot = typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1'
        const oldDistance = Math.sqrt(Math.max(extremaProjection?.distance ?? Infinity, 0))
        if (debugIsoCurveRoot) {
            console.log(
                'CURVE_PROJECTION',
                JSON.stringify({
                    stage: 'begin',
                    point,
                    curveBounds,
                    precision,
                    oldProjection: extremaProjection,
                    oldDistance
                })
            )
        }
        if (extremaProjection && oldDistance <= precision) {
            return extremaProjection
        }

        const initial = { parameter: 0, point: null, residual: Infinity, distance: Infinity }
        let { projection: segmentProjection, bounds: segmentBounds } = AdaptorCurveProjection.#sampleGeometricCurveSegments(
            point,
            25,
            [Math.min(...curveBounds), Math.max(...curveBounds)],
            initial,
            adaptor,
            sampleSegments
        )
        if (debugIsoCurveRoot) {
            console.log('CURVE_PROJECTION', JSON.stringify({ stage: 'sample-25', point, segmentProjection, segmentBounds }))
        }
        if (Math.sqrt(Math.max(segmentProjection.distance, 0)) <= precision) {
            return segmentProjection
        }

        const localProjection = adaptor.locate(segmentProjection.parameter, segmentBounds)
        if (debugIsoCurveRoot) {
            console.log(
                'CURVE_PROJECTION',
                JSON.stringify({ stage: 'local', point, localProjection, oldProjection: extremaProjection })
            )
        }
        if (localProjection && Math.sqrt(Math.max(localProjection.distance, 0)) < oldDistance) {
            return localProjection
        }
        if (localProjection) {
            // Keep the local point and parameter even on a tie. Subsequent samples must
            // still improve on the distance measured in the initial 25-segment pass.
            segmentProjection = { ...localProjection, gap: segmentProjection.gap ?? Math.sqrt(segmentProjection.distance) }
        }

        for (const segmentCount of [40, 20, 25, 40]) {
            const sample = AdaptorCurveProjection.#sampleGeometricCurveSegments(point, segmentCount, segmentBounds, segmentProjection, adaptor, sampleSegments)
            segmentProjection = sample.projection
            segmentBounds = sample.bounds
            if ((segmentProjection.gap ?? Math.sqrt(Math.max(segmentProjection.distance, 0))) <= precision) {
                return segmentProjection
            }
        }

        const sampledGap = segmentProjection.gap ?? Math.sqrt(Math.max(segmentProjection.distance, 0))
        return extremaProjection && sampledGap > oldDistance ? extremaProjection : segmentProjection
    }

    /**
     * Searches for a local extremum by bounded Newton iteration on smooth intervals.
     * Also checks one-sided slopes at knots where derivatives can jump.
     * @param {{seed: number, bounds: number[]}[]} attempts Starting parameters and C² intervals in search order.
     * @param {number} tolerance Parameter-step tolerance.
     * @param {object} adaptor Evaluates slopes, stationarity residuals and derivatives and constructs projection results.
     * @returns {object|null} First accepted projection, or null when no interval yields a usable extremum.
     */
    static locateCurveExtremum(attempts, tolerance, adaptor) {
        if (!attempts.length) {
            return null
        }
        const initialBounds = attempts[0].bounds
        let lowerSlope, upperSlope
        for (let index = 0; index < attempts.length; index += 1) {
            const attempt = attempts[index]
            if (index > 0) {
                if (index === 1) {
                    lowerSlope = adaptor.slope(initialBounds[0])
                    upperSlope = adaptor.slope(initialBounds[1])
                }
                const right = attempt.bounds[0] >= initialBounds[1]
                const boundaryParameter = right ? attempt.bounds[0] : attempt.bounds[1]
                const boundarySlope = adaptor.slope(boundaryParameter)
                const previousSlope = right ? upperSlope : lowerSlope
                // Check for a slope reversal at the knot before searching the next smooth interval.
                // Use the dot product with the unnormalized tangent on each side.
                if (!Number.isFinite(boundarySlope) || !Number.isFinite(previousSlope)) {
                    return null
                }
                if (previousSlope * boundarySlope <= Number.EPSILON) {
                    return adaptor.result(boundaryParameter, true)
                }
                const outerSlope = adaptor.slope(right ? attempt.bounds[1] : attempt.bounds[0])
                if (right) {
                    upperSlope = outerSlope
                } else {
                    lowerSlope = outerSlope
                }
            }
            let retainedParameter = attempt.seed
            const fn = {
                /**
                 * Evaluates stationarity using the curve tangent and remembers the last probe.
                 * @param {number} parameter Trial parameter in the current smooth interval.
                 * @returns {number} Scalar stationarity residual.
                 */
                value(parameter) {
                    retainedParameter = parameter
                    return adaptor.value(parameter)
                },
                /**
                 * Records the parameter used to construct the result if the solver converges.
                 * @param {number} parameter Trial parameter in the current smooth interval.
                 * @returns {{value: number, derivative: number}|null} Stationarity residual and slope, or null on evaluation failure.
                 */
                values(parameter) {
                    retainedParameter = parameter
                    return adaptor.values(parameter)
                }
            }
            const root = solveScalarFunctionRoot(fn, attempt.seed, attempt.bounds, tolerance)
            if (root === null) {
                continue
            }
            const result = adaptor.result(retainedParameter, false)
            if (result && Math.abs(result.residual) < 1e-7) {
                return result
            }
        }
        return null
    }

    /**
     * Clips the curve's C² intervals to the search range and orders them from the seed outward.
     * @param {number[]} splitParameters Ordered boundaries of the full curve's smooth intervals.
     * @param {number} seedParameter Starting estimate, clamped to the search range.
     * @param {number[]} curveBounds Search limits in either order.
     * @returns {{seed: number, bounds: number[]}[]} Seed interval followed by adjacent intervals with midpoint seeds.
     */
    static c2ProjectionAttempts(splitParameters, seedParameter, curveBounds) {
        const lowerBound = Math.min(curveBounds[0], curveBounds[1])
        const upperBound = Math.max(curveBounds[0], curveBounds[1])
        // Clip each full-curve interval in place in the search order. Even empty intersections
        // count toward the offsets of neighboring intervals and the stopping condition.
        const clampedSeed = GeometryMath.clampToRange(seedParameter, [lowerBound, upperBound])
        const count = splitParameters.length - 1
        /**
         * Clips one adaptor interval to the supplied search bounds.
         * @param {number} index Position of the lower boundary in the split array.
         * @returns {number[]} Clipped limits, possibly reversed for an empty intersection.
         */
        const intervalBounds = (index) => [Math.max(splitParameters[index], lowerBound), Math.min(splitParameters[index + 1], upperBound)]
        let containingInterval = count
        for (let intervalIndex = 0; intervalIndex < count; intervalIndex += 1) {
            const [first, last] = intervalBounds(intervalIndex)
            if (clampedSeed >= first && clampedSeed < last) {
                containingInterval = intervalIndex
                break
            }
        }
        const initial = intervalBounds(Math.min(containingInterval, count - 1))
        const attempts = [{ seed: clampedSeed, bounds: initial }]
        if (containingInterval === count) {
            return attempts
        }
        // Visit the right neighbor first at each offset. Finish that pair before stopping
        // when either side has run out of intervals.
        for (let offset = 1; offset <= Math.min(containingInterval + 1, count - containingInterval); offset += 1) {
            for (const index of [containingInterval + offset, containingInterval - offset]) {
                if (index < 0 || index >= count) {
                    continue
                }
                const bounds = intervalBounds(index)
                if (bounds[0] < bounds[1]) {
                    attempts.push({ seed: (bounds[0] + bounds[1]) * 0.5, bounds })
                }
            }
        }
        return attempts
    }

    /**
     * Samples uniformly in parameter space and narrows the search to one step on either side of the best parameter.
     *
     * @param {number[]} point Fixed projection point.
     * @param {number} segmentCount Number of equal parameter segments.
     * @param {number[]} bounds Current search bounds.
     * @param {{parameter: number, point: number[]|null, residual: number, distance: number, gap?: number}} previousProjection Candidate and optional sampled distance.
     * @param {object} adaptor Curve evaluation callbacks.
     * @param {import('../surfaces/bspline/curves/types.mjs').ProjectedSegmentSampler|null} sampleSegments Batch evaluator, or null to sample one point at a time.
     * @returns {{projection: {parameter: number, point: number[]|null, residual: number, distance: number, gap: number}, bounds: number[]}} Updated projection and interval.
     * @private
     */
    static #sampleGeometricCurveSegments(point, segmentCount, bounds, previousProjection, adaptor, sampleSegments) {
        const start = bounds[0]
        const end = bounds[1]
        const step = (end - start) / segmentCount
        let bestParameter = previousProjection.parameter
        let bestPoint = null
        // Square the saved sampling distance at the start of each pass. The local solver
        // may have changed the candidate point since this distance was measured.
        const previousGap = previousProjection.gap ?? Math.sqrt(Math.max(previousProjection.distance, 0))
        let minimumSquaredDistance = previousGap * previousGap
        let changed = false
        if (sampleSegments) {
            const nearest = sampleSegments(point, start, step, segmentCount, minimumSquaredDistance)
            if (nearest) {
                changed = true
                minimumSquaredDistance = nearest.distance
                bestParameter = nearest.parameter
                bestPoint = nearest.point
            }
        } else {
            for (let sampleIndex = 0; sampleIndex <= segmentCount; sampleIndex += 1) {
                const parameter = start + step * sampleIndex
                // Evaluate positions separately from the derivatives used in the root search.
                // At extended endpoints the two calculations can round differently, changing
                // which sample wins the strict distance comparison.
                const sampledPoint = adaptor.point(parameter)
                const distance = GeometryMath.pointDistanceSquared(point, sampledPoint)
                if (distance < minimumSquaredDistance) {
                    minimumSquaredDistance = distance
                    changed = true
                    bestParameter = parameter
                    bestPoint = sampledPoint
                }
            }
        }
        // Only the winning sample needs a residual. Equal distances keep the previous candidate.
        const projection = changed
            ? {
                  parameter: bestParameter,
                  point: bestPoint,
                  residual: adaptor.sampleResidual?.(bestParameter) ?? Infinity,
                  distance: minimumSquaredDistance,
                  gap: Math.sqrt(minimumSquaredDistance)
              }
            : { ...previousProjection, gap: previousGap }
        return {
            projection,
            bounds: [Math.max(start, bestParameter - step), Math.min(end, bestParameter + step)]
        }
    }
}

/** Projects points onto full and trimmed circles and resolves angles at the periodic seam. */
export class CircularCurveParameters {
    /**
     * Projects a vertex onto the circle plane and normalizes its radial direction.
     * Compute the signed angle with arcsine near parallel or opposite directions and
     * arccosine elsewhere. The branch affects rounding near the seam. Dividing the
     * linear tolerance of 1e-7 working units by the radius gives the angular tolerance.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} point Vertex coordinates.
     * @returns {number} Circle angle in [0, 2π), or zero for an axial point.
     */
    static projectPointParameter(circle, point) {
        let parameter = CircularCurveParameters.projectPointAngle(circle, point)
        if (parameter === null) {
            return 0
        }
        if (parameter < 0) {
            parameter += Math.PI * 2
        }
        const angularTolerance = 1e-7 / circle.radius
        return parameter <= angularTolerance || Math.PI * 2 - parameter <= angularTolerance ? 0 : parameter
    }

    /**
     * Selects the closest circle parameter for a STEP vertex. If snapping the radial angle
     * to the seam places the point outside transfer tolerance, also test the unsnapped
     * angle from the in-plane direction. The unsnapped angle wins equal-distance ties.
     * @param {object} circle Circle in transferred working units.
     * @param {number[]} point Vertex in working units.
     * @param {number} precision STEP transfer precision in working units.
     * @returns {number} Selected increasing-period circle parameter.
     */
    static projectTransferParameter(circle, point, precision) {
        const initial = CircularCurveParameters.projectPointParameter(circle, point)
        /**
         * Measures the error between the circle and the original vertex.
         * @param {number} parameter Trial angle in radians.
         * @returns {number} Squared Euclidean distance in working units.
         */
        const squareDistance = (parameter) => {
            const value = CurveGeometry.evaluatePoint(circle, parameter)
            const delta = value.map((coordinate, axis) => coordinate - point[axis])
            return Vector3.dot(delta, delta)
        }
        const initialDistance = squareDistance(initial)
        if (Math.sqrt(initialDistance) <= precision) {
            return initial
        }
        // A double cross product removes the axial component before computing the signed angle.
        const delta = point.map((value, axis) => value - circle.origin[axis])
        const normal = circle.zAxis
        const projected = Vector3.cross(normal, Vector3.cross(delta, normal))
        const modulus = Math.sqrt(Vector3.dot(projected, projected))
        if (!(modulus > 0)) {
            return initial
        }
        let parameter = CircularCurveParameters.directionAngleWithReference(circle.xAxis, projected.map((value) => value / modulus), normal)
        if (parameter < -2.2250738585072014e-308) {
            parameter += Math.PI * 2
        }
        if (parameter < 0) {
            parameter = 0
        }
        return initialDistance < squareDistance(parameter) ? initial : parameter
    }

    /**
     * Wraps the projected angle into the period beginning at the lower trim and tests both bounds.
     * @param {object} circle Circle descriptor in working units.
     * @param {number[]} point Point to project.
     * @param {number} first Lower trimmed parameter.
     * @param {number} last Upper trimmed parameter.
     * @param {number} [precision=1e-7] Linear tolerance in working units, converted to radians using the radius.
     * @returns {number|null} Minimum parameter inside the interval, or null.
     */
    static projectPointParameterInRange(circle, point, first, last, precision = 1e-7) {
        let parameter = CircularCurveParameters.projectPointAngle(circle, point, precision)
        if (parameter === null) {
            return null
        }
        const upper = first + Math.PI * 2
        const period = upper - first
        const tolerance = precision / circle.radius
        let lower = first
        lower -= Math.floor((lower - first) / period) * period
        if (upper - lower < tolerance) {
            lower -= period
        }
        parameter -= Math.floor((parameter - lower) / period) * period
        if (parameter - lower < tolerance) {
            parameter += period
        }
        if (Math.abs(parameter - Math.PI * 2 - first) < tolerance) {
            parameter = first
        }
        return first - parameter < tolerance && parameter - last < tolerance ? parameter : null
    }

    /**
     * Computes the signed circle extremum angle before periodic interval adjustment.
     * @param {object} circle Circle descriptor.
     * @param {number[]} point Point to project.
     * @param {number} [precision=1e-7] Minimum radial distance needed to determine a direction.
     * @returns {number|null} Signed minimum angle, or null at the circle axis.
     */
    static projectPointAngle(circle, point, precision = 1e-7) {
        const delta = point.map((value, axis) => value - circle.origin[axis])
        const axialDistance = -Vector3.dot(delta, circle.zAxis)
        const projected = point.map((value, axis) => value + circle.zAxis[axis] * axialDistance - circle.origin[axis])
        const modulus = Math.sqrt(Vector3.dot(projected, projected))
        if (modulus < precision) {
            return null
        }
        const direction = projected.map((value) => value / modulus)
        let parameter = CircularCurveParameters.directionAngleWithReference(circle.xAxis, direction, circle.zAxis)
        if (parameter + Math.PI < 1e-12) {
            parameter = -Math.PI
        } else if (parameter - Math.PI > -1e-12) {
            parameter = Math.PI
        }
        return parameter
    }

    /**
     * Computes the angle between unit directions, taking its sign from the cross product and orientation axis.
     *
     * @param {number[]} first First unit direction.
     * @param {number[]} second Second unit direction.
     * @param {number[]} reference Orientation reference direction.
     * @returns {number} Signed reference angle.
     */
    static directionAngleWithReference(first, second, reference) {
        const cross = [
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0]
        ]
        const cosine = Vector3.dot(first, second)
        const sine = Math.sqrt(Vector3.dot(cross, cross))
        const angle =
            cosine > -0.70710678118655 && cosine < 0.70710678118655
                ? InverseTrigonometry.acos(cosine)
                : cosine < 0
                  ? Math.PI - InverseTrigonometry.asin(sine)
                  : InverseTrigonometry.asin(sine)
        return Vector3.dot(cross, reference) >= 0 ? angle : -angle
    }
}

/** Finds distinct bracketed roots of the curve extrema equation. */
export class CurveExtremaRoots {
    static #FUNCTION_TOLERANCE = 1e-10

    /**
     * Finds roots by bracketing sign changes, inspecting exact sample zeros and testing the interval endpoints.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} firstParameter Search start.
     * @param {number} lastParameter Search end.
     * @param {number} sampleCount Requested sample count, doubled with a minimum of 20 subdivisions.
     * @param {number} parameterTolerance Parameter resolution for root refinement.
     * @param {(parameter: number) => number} [evaluateValue] Scalar residual evaluator. Defaults to the value from evaluateState.
     * @param {number[]|null} [sampledValues=null] Optional residuals at every subdivision boundary in increasing order.
     * @returns {number[]} Root parameters.
     */
    static findRoots(
        evaluateState,
        firstParameter,
        lastParameter,
        sampleCount,
        parameterTolerance,
        evaluateValue = (parameter) => evaluateState(parameter).value,
        sampledValues = null
    ) {
        const lower = Math.min(firstParameter, lastParameter)
        const upper = Math.max(firstParameter, lastParameter)
        const count = Math.max(sampleCount * 2, 20)
        const duplicateTolerance = 1e-10 * (Math.abs(lower) + Math.abs(upper))
        const tolerance = Math.max(parameterTolerance, duplicateTolerance)
        const step = (upper - lower) / count
        const values = sampledValues ?? []
        if (!sampledValues) {
            CurveExtremaRoots.visitRootSamples(lower, upper, count, (sample) => values.push(evaluateValue(sample)))
        }

        const roots = []
        let parameter = lower
        for (let sampleIndex = 0; sampleIndex < count; sampleIndex += 1, parameter += step) {
            const nextParameter = Math.min(parameter + step, upper)
            if ((values[sampleIndex] < 0 && values[sampleIndex + 1] > 0) || (values[sampleIndex] >= 0 && values[sampleIndex + 1] < 0)) {
                const root = CurveExtremaRoots.solveBracketedCurveRoot(
                    evaluateState,
                    parameter,
                    values[sampleIndex],
                    nextParameter,
                    values[sampleIndex + 1],
                    tolerance,
                    evaluateValue
                )
                CurveExtremaRoots.appendDistinctRoot(roots, root, duplicateTolerance)
            }
        }

        // Repeated step addition and multiplication by the sample index can round differently.
        // Reconstruct the parameter by multiplication for an exact zero, then check the half-step
        // to its right. Both probes stay inside the search interval.
        for (let sampleIndex = 0; sampleIndex <= count; sampleIndex += 1) {
            if (values[sampleIndex] !== 0) {
                continue
            }
            const sampledParameter = Math.min(lower + sampleIndex * step, upper)
            let firstProbe = step * 0.5
            let lastProbe = sampledParameter + firstProbe
            firstProbe += sampledParameter
            firstProbe = Math.max(lower, Math.min(upper, firstProbe))
            lastProbe = Math.max(lower, Math.min(upper, lastProbe))
            const firstValue = evaluateValue(firstProbe)
            const lastValue = evaluateValue(lastProbe)
            if (firstValue * lastValue < 0) {
                CurveExtremaRoots.appendDistinctRoot(
                    roots,
                    CurveExtremaRoots.solveBracketedCurveRoot(evaluateState, firstProbe, firstValue, lastProbe, lastValue, tolerance, evaluateValue),
                    duplicateTolerance
                )
            } else if (firstValue !== 0 || lastValue !== 0) {
                CurveExtremaRoots.appendDistinctRoot(roots, sampledParameter, duplicateTolerance)
            }
        }

        if (Math.abs(values[0]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE) {
            CurveExtremaRoots.appendDistinctRoot(roots, lower, duplicateTolerance)
        }
        if (Math.abs(values[values.length - 1]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE) {
            CurveExtremaRoots.appendDistinctRoot(roots, upper, duplicateTolerance)
        }
        return roots
    }

    /**
     * Tests whether {@link CurveExtremaRoots.findRoots} can return a root for a sampled lattice. Its three passes
     * react to a sign change between neighbors, to an exact zero and to an end value within the function tolerance.
     * @param {number[]} values Function values on the complete parameter grid.
     * @returns {boolean} False only when `findRoots` returns an empty list without evaluating the function.
     */
    static mayContainRoot(values) {
        const last = values.length - 1
        if (
            Math.abs(values[0]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE ||
            Math.abs(values[last]) <= CurveExtremaRoots.#FUNCTION_TOLERANCE
        ) {
            return true
        }
        let previous = values[0]
        for (let index = 1; index <= last; index += 1) {
            const value = values[index]
            if (value === 0 || (previous < 0 && value > 0) || (previous > 0 && value < 0)) {
                return true
            }
            previous = value
        }
        return false
    }

    /**
     * Visits samples in increasing parameter order, accumulating the step after each evaluation.
     * Shared pcurve adaptors can evaluate multiple targets on this identical lattice.
     * @param {number} lower First parameter.
     * @param {number} upper Last parameter.
     * @param {number} count Number of subdivisions.
     * @param {function(number): void} visit Evaluates a sample.
     * @returns {void}
     */
    static visitRootSamples(lower, upper, count, visit) {
        const step = (upper - lower) / count
        let parameter = lower
        for (let index = 0; index <= count; index += 1, parameter += step) {
            if (parameter > upper) {
                parameter = upper
            }
            visit(parameter)
        }
    }

    /**
     * Refines a sign-changing bracket with Brent's method, then accepts Newton steps that reduce the residual.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} firstParameter Bracket start.
     * @param {number} firstValue Function value at the start.
     * @param {number} lastParameter Bracket end.
     * @param {number} lastValue Function value at the end.
     * @param {number} tolerance Parameter tolerance.
     * @param {(parameter: number) => number} evaluateValue Scalar residual for bracket updates.
     * @returns {number} Root parameter.
     */
    static solveBracketedCurveRoot(evaluateState, firstParameter, firstValue, lastParameter, lastValue, tolerance, evaluateValue) {
        let a = firstParameter
        let b = lastParameter
        let c = lastParameter
        let d = 0
        let e = 0
        let valueA = firstValue
        let valueB = lastValue
        let valueC = lastValue
        const halfTolerance = tolerance * 0.5

        for (let iteration = 1; iteration <= 100; iteration += 1) {
            if ((valueB > 0 && valueC > 0) || (valueB < 0 && valueC < 0)) {
                c = a
                valueC = valueA
                e = b - a
                d = e
            }
            if (Math.abs(valueC) < Math.abs(valueB)) {
                a = b
                b = c
                c = a
                valueA = valueB
                valueB = valueC
                valueC = valueA
            }

            const activeTolerance = 2e-14 * Math.abs(b) + halfTolerance
            const midpoint = 0.5 * (c - b)
            if (Math.abs(midpoint) < activeTolerance || valueB === 0) {
                return CurveExtremaRoots.#polishCurveRoot(evaluateState, firstParameter, lastParameter, b, valueB, evaluateValue)
            }

            if (Math.abs(e) >= activeTolerance && Math.abs(valueA) > Math.abs(valueB)) {
                const ratio = valueB / valueA
                let numerator
                let denominator
                if (a === c) {
                    numerator = midpoint * ratio
                    numerator += numerator
                    denominator = 1 - ratio
                } else {
                    denominator = valueA / valueC
                    const secondRatio = valueB / valueC
                    numerator = ratio * ((midpoint + midpoint) * denominator * (denominator - secondRatio) - (b - a) * (secondRatio - 1))
                    denominator = (denominator - 1) * (secondRatio - 1) * (ratio - 1)
                }
                if (numerator > 0) {
                    denominator = -denominator
                }
                numerator = Math.abs(numerator)
                const firstLimit = 3 * midpoint * denominator - Math.abs(activeTolerance * denominator)
                const secondLimit = Math.abs(e * denominator)
                if (numerator + numerator < (firstLimit < secondLimit ? firstLimit : secondLimit)) {
                    e = d
                    d = numerator / denominator
                } else {
                    d = midpoint
                    e = d
                }
            } else {
                d = midpoint
                e = d
            }

            a = b
            valueA = valueB
            b += Math.abs(d) > activeTolerance ? d : midpoint >= 0 ? Math.abs(activeTolerance) : -Math.abs(activeTolerance)
            valueB = evaluateValue(b)
        }
        return b
    }

    /**
     * Appends a finite root if no stored root lies within the duplicate tolerance.
     *
     * @param {number[]} roots Existing roots, extended in place.
     * @param {number} root Candidate root.
     * @param {number} tolerance Duplicate tolerance.
     * @returns {void}
     */
    static appendDistinctRoot(roots, root, tolerance) {
        if (Number.isFinite(root) && !roots.some((candidate) => Math.abs(candidate - root) <= tolerance)) {
            roots.push(root)
        }
    }

    /**
     * Applies bounded Newton steps to the Brent estimate while the absolute residual strictly decreases.
     *
     * @param {(parameter: number) => {value: number, derivative: number}} evaluateState Stationarity residual and derivative.
     * @param {number} lower Bracket lower bound.
     * @param {number} upper Bracket upper bound.
     * @param {number} initialParameter Brent result.
     * @param {number} initialValue Function value at the Brent result.
     * @param {(parameter: number) => number} evaluateValue Scalar residual for testing each trial parameter.
     * @returns {number} Best accepted root.
     */
    static #polishCurveRoot(evaluateState, lower, upper, initialParameter, initialValue, evaluateValue) {
        let root = initialParameter
        let rootValue = initialValue
        let parameter = initialParameter
        let iterationsLeft = 5
        let accepted
        do {
            accepted = false
            const state = evaluateState(parameter)
            if (state.derivative > 1e-10 || state.derivative < -1e-10) {
                parameter -= state.value / state.derivative
            }
            if (parameter <= upper && parameter >= lower) {
                const value = evaluateValue(parameter)
                if (Math.abs(value) < Math.abs(rootValue)) {
                    root = parameter
                    rootValue = value
                    accepted = true
                }
            }
        } while (accepted && --iterationsLeft >= 0)
        return root
    }
}

/**
 * Locates a stationary point with Brent's method applied to the first derivative.
 * @param {(parameter: number) => {derivative: number}} evaluate Returns the derivative at a trial parameter.
 * @param {number} bound1 First end of the derivative bracket.
 * @param {number} bound2 Other end of the bracket.
 * @param {number} tolerance Absolute parameter tolerance.
 * @returns {{root: number, value: number}|null} Stationary parameter and derivative, or null without a bracket or convergence.
 */
function bracketDerivative(evaluate, bound1, bound2, tolerance) {
    let a = bound1,
        root = bound2,
        fa = evaluate(a).derivative,
        error = evaluate(root).derivative
    if (fa * error > 0) {
        return null
    }
    let c = 0,
        d = 0,
        e = 0,
        fc = error
    for (let i = 1; i <= 100; i += 1) {
        if (error * fc > 0) {
            c = a
            fc = fa
            d = root - a
            e = d
        }
        if (Math.abs(fc) < Math.abs(fa)) {
            a = root
            root = c
            c = a
            fa = error
            error = fc
            fc = fa
        }
        const tol = 2 * 1e-12 * Math.abs(root) + 0.5 * tolerance,
            mid = 0.5 * (c - root)
        if (Math.abs(mid) <= tol || error === 0) {
            return { root, value: error }
        }
        if (Math.abs(e) >= tol && Math.abs(fa) > Math.abs(error)) {
            const s = error / fa
            let p, q
            if (a === c) {
                p = 2 * mid * s
                q = 1 - s
            } else {
                q = fa / fc
                const r = error / fc
                p = s * (2 * mid * q * (q - r) - (root - a) * (r - 1))
                q = (q - 1) * (r - 1) * (s - 1)
            }
            if (p > 0) {
                q = -q
            }
            p = Math.abs(p)
            const min1 = 3 * mid * q - Math.abs(tol * q),
                min2 = Math.abs(e * q)
            if (2 * p < (min1 < min2 ? min1 : min2)) {
                e = d
                d = p / q
            } else {
                d = mid
                e = d
            }
        } else {
            d = mid
            e = d
        }
        a = root
        fa = error
        root += Math.abs(d) > tol ? d : mid > 0 ? Math.abs(tol) : -Math.abs(tol)
        error = evaluate(root).derivative
    }
    return null
}

/**
 * Refines a sampled extremum with a derivative bracket and a golden-section search.
 * Retain any additional roots bracketed along the way and use slope magnitude to break close ties.
 * @param {(parameter: number) => {residual: number, derivative: number}} evaluate Signed line residual and derivative.
 * @param {(parameter: number) => number} value Scalar residual used for the golden-section search.
 * @param {number} lower First allowed curve parameter.
 * @param {number} upper Last allowed curve parameter.
 * @param {number} center Parameter of the sampled extremum.
 * @param {number} step Parameter spacing between neighboring samples.
 * @param {number} before Residual at the preceding sample.
 * @param {number} after Residual at the following sample.
 * @param {number} tolerance Parameter tolerance for sign-changing brackets.
 * @param {number} minimumStep Base step for the golden-section stopping criteria.
 * @param {number} rawTolerance Absolute parameter tolerance for locating a derivative zero.
 * @param {number} epsF Maximum absolute residual for accepting a stationary point as a root.
 * @param {typeof solveBracketedFunctionRoot} [solveRoot=solveBracketedFunctionRoot] Refines additional sign changes.
 * @returns {number[]} Parameters of the bracketed roots and any accepted tangency, or an empty array.
 */
export function resolveLineSampleExtremum(
    evaluate,
    value,
    lower,
    upper,
    center,
    step,
    before,
    after,
    tolerance,
    minimumStep,
    rawTolerance,
    epsF,
    solveRoot = solveBracketedFunctionRoot
) {
    let x0 = Math.max(lower, center - step),
        x3 = Math.min(upper, center + step)
    const out = [],
        derivativeRoot = bracketDerivative(evaluate, x0, x3, rawTolerance)
    let xDerivative = 0,
        valDerivative = 0,
        derivativeAtRoot = 0,
        hasDerivative = false
    if (derivativeRoot) {
        xDerivative = derivativeRoot.root
        valDerivative = Math.abs(value(xDerivative))
        if (valDerivative < epsF) {
            hasDerivative = true
            derivativeAtRoot = derivativeRoot.value
        }
    }
    const R = 0.61803399,
        C = 1 - R,
        tolCR = minimumStep * 10,
        tolX = 0.001 * minimumStep
    let f0 = before,
        f3 = after,
        x1,
        x2
    const minimize = f0 > 0
    if (Math.abs(x3 - center) > Math.abs(x0 - center)) {
        x1 = center
        x2 = center + C * (x3 - center)
    } else {
        x2 = center
        x1 = center - C * (center - x0)
    }
    let f1 = value(x1),
        f2 = value(x2)
    while (Math.abs(x3 - x0) > tolCR * (Math.abs(x1) + Math.abs(x2)) && Math.abs(x1 - x2) > tolX) {
        if ((minimize && f2 < f1) || (!minimize && f2 > f1)) {
            x0 = x1
            x1 = x2
            x2 = R * x1 + C * x3
            f0 = f1
            f1 = f2
            f2 = value(x2)
        } else {
            x3 = x2
            x2 = x1
            x1 = R * x2 + C * x0
            f3 = f2
            f2 = f1
            f1 = value(x1)
        }
        if (f1 * f0 < 0) {
            out.push(solveRoot(evaluate, x0, f0, x1, f1, tolerance))
        }
        if (f2 * f3 < 0) {
            out.push(solveRoot(evaluate, x2, f2, x3, f3, tolerance))
        }
    }
    let xGolden,
        valGolden,
        hasGolden = false
    if ((minimize && f1 < f2) || (!minimize && f1 > f2)) {
        if (Math.abs(f1) < epsF) {
            hasGolden = true
            xGolden = x1
            valGolden = Math.abs(f1)
        }
    } else if (Math.abs(f2) < epsF) {
        hasGolden = true
        xGolden = x2
        valGolden = Math.abs(f2)
    }
    if (hasDerivative && hasGolden) {
        if (valGolden - valDerivative > epsF) {
            out.push(xDerivative)
        } else if (valDerivative - valGolden > epsF) {
            out.push(xGolden)
        } else if (Math.abs(derivativeAtRoot) < Math.abs(evaluate(xGolden).derivative)) {
            out.push(xDerivative)
        } else {
            out.push(xGolden)
        }
    } else if (hasDerivative) {
        out.push(xDerivative)
    } else if (hasGolden) {
        out.push(xGolden)
    }
    return out
}
