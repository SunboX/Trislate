import { GeometryMath } from '../surfaces/analytic/vector-utils.mjs'
import { solveScalarFunctionRoot } from '../numeric/scalar-function-root.mjs'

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
