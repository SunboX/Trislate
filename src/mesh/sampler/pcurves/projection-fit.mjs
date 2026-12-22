import { BsplineKnotInsertion } from '../../../brep/curves/bspline-knot-insertion.mjs'
import { BERNSTEIN_TABLES } from '../../../brep/numeric/bernstein-tables.mjs'

/** Fits sampled curve-on-surface points with the curve projection subdivision. */
export class ProjectedCurveFit {
    /**
     * Fits a smooth two-dimensional projected function using the bounded
     * Adaptive 2D curve fitting degree search and interval-cutting order.
     *
     * @param {number[]} domain Increasing curve parameter interval.
     * @param {(parameter: number) => number[]} value Projected point evaluator.
     * @param {(parameter: number) => number[]|null} derivative Projected tangent evaluator.
     * @param {number} tolerance Combined 2D fitting tolerance.
     * @param {{periods?: number[], onDecision?: (decision: object) => void}} [options={}] Periodic coordinates and optional trace observer.
     * @returns {object|null} B-spline representation, or null for an unsupported singular fit.
     */
    static fit(domain, value, derivative, tolerance, options = {}) {
        if (!(domain?.[1] > domain?.[0]) || !(tolerance > 0)) {
            return null
        }
        const [start, end] = domain
        const periods = options.periods ?? [0, 0]
        const tolParameter = Math.max((end - start) * 0.001, 1e-7)
        const accepted = []
        let first = start
        let last = end
        let begin = true
        let ok = false
        let current = null
        let kept = null
        let cuts = 0
        let improvements = 0
        while (accepted.length < 1000) {
            if (!begin) {
                if (ok) {
                    first = last
                    last = end
                    cuts = 0
                    improvements = 0
                    kept = null
                    if (Math.abs(end - first) <= Number.EPSILON) {
                        break
                    }
                } else {
                    if (!kept || current.error < kept.error) {
                        kept = current
                        improvements += 1
                    }
                    last = (first + last) / 2
                    cuts += 1
                }
            }
            const result = ProjectedCurveFit.#computeInterval(first, last, start, end, value, derivative, tolerance, periods, options.onDecision)
            if (!result) {
                return null
            }
            current = result.fit
            ok = result.accepted
            if (ok) {
                accepted.push(current)
            }
            let stopCutting = false
            if (cuts >= 10) {
                stopCutting = cuts > improvements + 1
                cuts = 0
                improvements = 0
            }
            if (!ok && (Math.abs(first - last) <= tolParameter || accepted.length >= 999 || stopCutting)) {
                if (!kept || current.error < kept.error) {
                    kept = current
                }
                accepted.push(kept)
                last = kept.last
                ok = true
            }
            begin = false
        }
        if (!accepted.length || accepted.at(-1).last !== end) {
            return null
        }
        return ProjectedCurveFit.#convertBezierSegments(accepted, domain)
    }

    /**
     * Applies ascending or descending degree selection on one interval.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {number} domainStart Domain start used by the operation.
     * @param {number} domainEnd Domain end used by the operation.
     * @param {(parameter: number) => number[]} value Input value to evaluate or validate.
     * @param {(parameter: number) => number[]|null} derivative Derivative used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {number[]} periods Periods used by the operation.
     * @param {((decision: object) => void)|undefined} onDecision Callback invoked when decision is reported.
     * @returns {{ accepted: boolean, fit: { first: unknown, last: unknown, degree: unknown, poles: number[][], error: number }|null }|null} Interval, or null when unavailable.
     */
    static #computeInterval(first, last, domainStart, domainEnd, value, derivative, tolerance, periods, onDecision) {
        const inverse = (last - first) / (domainEnd - domainStart) >= 0.05
        const degrees = inverse ? [10, 9, 8, 7, 6, 5] : [5, 6, 7, 8, 9, 10]
        let previous = null
        let current = null
        for (const degree of degrees) {
            current = ProjectedCurveFit.#fitInterval(first, last, degree, value, derivative, periods)
            if (!current) {
                return null
            }
            onDecision?.({ first, last, degree, error: current.error })
            if (current.error <= tolerance) {
                previous = current
                if (!inverse || degree === 5) {
                    return { accepted: true, fit: current }
                }
            } else if (inverse && previous) {
                return { accepted: true, fit: previous }
            } else if (inverse && degree === 10) {
                break
            }
        }
        return { accepted: false, fit: current }
    }

    /**
     * Applies continuous least-squares fit with tangent constraints and Gauss ordering.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {number} degree Degree used by the operation.
     * @param {(...args: unknown[]) => unknown} value Input value to evaluate or validate.
     * @param {(...args: unknown[]) => unknown} derivative Derivative used by the operation.
     * @param {unknown[]} periods Periods used by the operation.
     * @returns {{ first: unknown, last: unknown, degree: unknown, poles: number[][], error: number }|null} Value, or null when unavailable.
     */
    static #fitInterval(first, last, degree, value, derivative, periods) {
        const { mass, inverse, bernstein, points: gauss, weights: gaussWeights } = BERNSTEIN_TABLES[degree]
        const count = degree + 1
        const samples = []
        const weights = []
        for (let index = 0; index < gauss.length; index += 1) {
            const parameter = 0.5 * (last + first) + 0.5 * (last - first) * gauss[index]
            const target = index < (gauss.length + 1) / 2 ? gauss.length - 1 - index : index - (gauss.length + 1) / 2
            samples[target] = value(parameter)
            weights[target] = 0.5 * gaussWeights[index]
            if (!ProjectedCurveFit.#isFinitePoint(samples[target])) {
                return null
            }
        }
        ProjectedCurveFit.#fixPeriodicSamples(samples, periods)
        const right = Array.from({ length: count }, () => [0, 0])
        for (let pole = 0; pole < count; pole += 1) {
            for (let index = 0; index < samples.length; index += 1) {
                const coefficient = weights[index] * bernstein[pole][index]
                for (let axis = 0; axis < 2; axis += 1) {
                    right[pole][axis] += samples[index][axis] * coefficient
                }
            }
        }
        const poles = Array.from({ length: count }, () => [0, 0])
        poles[0] = ProjectedCurveFit.#resolveBorderPoint(first, first, last, value)
        poles[count - 1] = ProjectedCurveFit.#resolveBorderPoint(last, first, last, value)
        const firstDerivative = derivative(first)
        const lastDerivative = derivative(last)
        if (!ProjectedCurveFit.#isFinitePoint(poles[0]) || !ProjectedCurveFit.#isFinitePoint(poles[count - 1]) || !ProjectedCurveFit.#isFinitePoint(firstDerivative) || !ProjectedCurveFit.#isFinitePoint(lastDerivative)) {
            return null
        }
        for (let axis = 0; axis < 2; axis += 1) {
            for (const [pole, sample] of [
                [0, 0],
                [count - 1, samples.length - 1]
            ]) {
                const period = periods[axis]
                if (period > 0 && Math.abs(poles[pole][axis] - samples[sample][axis]) > period / 2.01) {
                    poles[pole][axis] += poles[pole][axis] < samples[sample][axis] ? period : -period
                }
            }
            const factor = (last - first) / degree
            poles[1][axis] = poles[0][axis] + firstDerivative[axis] * factor
            poles[count - 2][axis] = poles[count - 1][axis] - lastDerivative[axis] * factor
        }
        for (let row = 0; row < count; row += 1) {
            for (let axis = 0; axis < 2; axis += 1) {
                right[row][axis] -= poles[0][axis] * mass[row][0] + poles[1][axis] * mass[row][1]
                right[row][axis] -= poles[count - 1][axis] * mass[row][count - 1] + poles[count - 2][axis] * mass[row][count - 2]
            }
        }
        const reduced = Array.from({ length: count - 4 }, () => [0, 0])
        for (let row = 2; row < count - 2; row += 1) {
            for (let column = 0; column < count; column += 1) {
                for (let axis = 0; axis < 2; axis += 1) {
                    reduced[row - 2][axis] += right[column][axis] * mass[row][column]
                }
            }
        }
        for (let row = 2; row < count - 2; row += 1) {
            for (let column = 2; column < count - 2; column += 1) {
                for (let axis = 0; axis < 2; axis += 1) {
                    poles[row][axis] += inverse[row - 2][column - 2] * reduced[column - 2][axis]
                }
            }
        }
        const residual = samples.map((point) => point.slice())
        for (let pole = 0; pole < count; pole += 1) {
            for (let index = 0; index < samples.length; index += 1) {
                for (let axis = 0; axis < 2; axis += 1) {
                    residual[index][axis] -= poles[pole][axis] * bernstein[pole][index]
                }
            }
        }
        const error = Math.sqrt(Math.max(...residual.map(([u, v]) => u * u + v * v)))
        return { first, last, degree, poles, error }
    }

    /**
     * Applies continuous least-squares fitting's periodic correction in its sample visitation order.
     * @param {object[]} samples Samples used by the operation.
     * @param {unknown[]} periods Periods used by the operation.
     * @returns {void} Updates the supplied samples.
     */
    static #fixPeriodicSamples(samples, periods) {
        for (let axis = 0; axis < 2; axis += 1) {
            const period = periods[axis]
            if (!(period > 0)) {
                continue
            }
            const limit = period / 2.01
            if (Math.abs(samples[0][axis] - samples[1][axis]) > limit && Math.abs(samples[1][axis] - samples[2][axis]) < limit) {
                samples[0][axis] += samples[0][axis] < samples[1][axis] ? period : -period
            }
            for (let index = 0; index < samples.length - 1; index += 1) {
                if (Math.abs(samples[index][axis] - samples[index + 1][axis]) > limit) {
                    samples[index + 1][axis] += samples[index][axis] > samples[index + 1][axis] ? period : -period
                }
            }
        }
    }

    /**
     * Evaluates continuous least-squares fitting's limiting endpoint probe before choosing its stored pole.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {(...args: unknown[]) => unknown} value Input value to evaluate or validate.
     * @returns {unknown} Value produced by the current border point.
     */
    static #resolveBorderPoint(parameter, first, last, value) {
        const endpoint = value(parameter)
        let previous = null
        let previousDistance = 1
        let delta = ((last - first) / 2) * (parameter - first > last - parameter ? -1 : 1)
        for (let iteration = 1; iteration < 15; iteration += 1) {
            delta *= 0.1
            const next = value(parameter + delta)
            if (!ProjectedCurveFit.#isFinitePoint(next)) {
                return endpoint
            }
            let distance = 1
            if (iteration > 1) {
                const dx = next[0] - previous[0]
                const dy = next[1] - previous[1]
                distance = Math.sqrt(dx * dx + dy * dy)
                if (iteration > 2 && distance / previousDistance > 10) {
                    break
                }
            }
            previous = next
            previousDistance = distance
            if (distance <= Number.EPSILON) {
                break
            }
        }
        if (!ProjectedCurveFit.#isFinitePoint(endpoint) || !previous) {
            return endpoint
        }
        const dx = previous[0] - endpoint[0]
        const dy = previous[1] - endpoint[1]
        return Math.sqrt(dx * dx + dy * dy) > 0.1 ? previous : endpoint
    }

    /**
     * Reports whether a two-dimensional point or vector is finite.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {boolean} Whether the input meets the finite point condition.
     */
    static #isFinitePoint(point) {
        return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
    }

    /**
     * Elevates a Bezier by the repeated average of duplicated control polygons.
     * @param {number[][]} points Points used by the operation.
     * @param {number} targetDegree Target degree used by the operation.
     * @returns {number[][]} Value produced by the current operation.
     */
    static #elevateBezier(points, targetDegree) {
        let poles = points.map((point) => point.slice())
        for (let degree = poles.length - 1; degree < targetDegree; degree += 1) {
            const elevated = Array.from({ length: degree + 2 }, () => [0, 0])
            for (let step = 0; step <= degree; step += 1) {
                let offset = 0
                for (let index = 0; index <= degree; index += 1) {
                    for (let axis = 0; axis < 2; axis += 1) {
                        elevated[offset][axis] += poles[index][axis]
                    }
                    offset += 1
                    if (index === step) {
                        for (let axis = 0; axis < 2; axis += 1) {
                            elevated[offset][axis] += poles[index][axis]
                        }
                        offset += 1
                    }
                }
            }
            poles = elevated.map((point) => point.map((component) => component / (degree + 1)))
        }
        return poles
    }

    /**
     * Converts tangent-connected Bezier segments to the final reparameterized B-spline.
     * @param {({ first: unknown, last: unknown, degree: unknown, poles: number[][], error: number }|null)[]} segments Segments used by the operation.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {{ type: string, degree: number, controlPoints: unknown[], knots: number[], multiplicities: number[], knotVector: unknown[], domain: unknown, weights: null }|null} Bezier segments, or null when unavailable.
     */
    static #convertBezierSegments(segments, domain) {
        const degree = Math.max(...segments.map((segment) => segment.degree))
        const poles = []
        const multiplicities = []
        const widths = []
        const knots = [0]
        let determinant = 0
        let previousPole = null
        for (let index = 0; index < segments.length; index += 1) {
            const points = ProjectedCurveFit.#elevateBezier(segments[index].poles, degree)
            if (index === 0) {
                for (let pole = 0; pole < degree; pole += 1) {
                    poles.push(points[pole])
                }
                widths.push(1)
                multiplicities.push(degree + 1)
                determinant = 1
            } else {
                const firstVector = points[0].map((value, axis) => value - previousPole[axis])
                const secondVector = points[1].map((value, axis) => value - points[0][axis])
                const firstSquared = firstVector[0] * firstVector[0] + firstVector[1] * firstVector[1]
                const secondSquared = secondVector[0] * secondVector[0] + secondVector[1] * secondVector[1]
                if (
                    degree > 1 &&
                    firstSquared > 2.2250738585072014e-308 &&
                    secondSquared > 2.2250738585072014e-308 &&
                    ProjectedCurveFit.#areParallelVectors(firstVector, secondVector, firstSquared, secondSquared)
                ) {
                    multiplicities.push(degree - 1)
                    widths.push(widths[index - 1] * Math.sqrt(secondSquared / firstSquared))
                } else {
                    poles.push(points[0])
                    multiplicities.push(degree)
                    widths.push(1)
                }
                determinant += widths[index]
                for (let pole = 1; pole < degree; pole += 1) {
                    poles.push(points[pole])
                }
            }
            if (index === segments.length - 1) {
                poles.push(points[degree])
                multiplicities.push(degree + 1)
            }
            previousPole = points[degree - 1]
        }
        for (let index = 1; index < segments.length; index += 1) {
            knots.push(knots[index - 1] + widths[index - 1] / determinant)
        }
        knots.push(1)
        if (!ProjectedCurveFit.#reparameterizeOrderedKnots(knots, domain)) {
            return null
        }
        return {
            type: 'bspline_curve',
            degree,
            controlPoints: poles,
            knots,
            multiplicities,
            knotVector: knots.flatMap((knot, i) => Array(multiplicities[i]).fill(knot)),
            domain: domain.slice(),
            weights: null
        }
    }

    /**
     * Applies signed angle between 2D vectors and parallelism test at the converter's angular tolerance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @param {number} firstSquared First squared used by the operation.
     * @param {number} secondSquared Second squared used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #areParallelVectors(first, second, firstSquared, secondSquared) {
        const norm = Math.sqrt(firstSquared) * Math.sqrt(secondSquared)
        const cosine = (first[0] * second[0] + first[1] * second[1]) / norm
        const sine = (first[0] * second[1] - first[1] * second[0]) / norm
        let angle
        if (cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2) {
            angle = sine > 0 ? Math.acos(cosine) : -Math.acos(cosine)
        } else if (cosine > 0) {
            angle = Math.asin(sine)
        } else {
            angle = sine > 0 ? Math.PI - Math.asin(sine) : -Math.PI - Math.asin(sine)
        }
        angle = Math.abs(angle)
        return angle <= 1e-4 || Math.PI - angle <= 1e-4
    }

    /**
     * Applies B-spline curve evaluation's uniform/nonuniform knot reparameterization.
     * @param {number[]} knots Knots used by the operation.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #reparameterizeOrderedKnots(knots, domain) {
        let previousStep = Math.abs(Math.abs(knots[1]) - Math.abs(knots[0]))
        let epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[0]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[1]) + BsplineKnotInsertion.knotComparisonEpsilon(previousStep)
        let uniform = true
        for (let index = 1; index < knots.length - 1; index += 1) {
            const step = Math.abs(Math.abs(knots[index + 1]) - Math.abs(knots[index]))
            if (Math.abs(step - previousStep) > epsilon) {
                uniform = false
                break
            }
            previousStep = step
            epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[index]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[index + 1]) + BsplineKnotInsertion.knotComparisonEpsilon(step)
        }
        const length = domain[1] - domain[0]
        if (uniform) {
            const step = length / (knots.length - 1)
            knots[0] = domain[0]
            for (let index = 1; index < knots.length; index += 1) {
                knots[index] = knots[index - 1] + step
            }
        } else {
            let old = knots[0]
            const oldLength = knots.at(-1) - old
            knots[0] = domain[0]
            for (let index = 1; index < knots.length; index += 1) {
                const next = knots[index]
                knots[index] = knots[index - 1] + length * ((next - old) / oldLength)
                if (knots[index] - knots[index - 1] <= BsplineKnotInsertion.knotComparisonEpsilon(knots[index - 1])) {
                    return false
                }
                old = next
            }
        }
        knots[knots.length - 1] = domain[1]
        return true
    }
}
