import { BsplineKnotInsertion } from '../../../brep/curves/bspline-knots.mjs'
import { BERNSTEIN_TABLES } from '../../../brep/numeric/bernstein-tables.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { measureSharedParameterPcurveTolerance } from './shared-parameters.mjs'
import { transferCurveGeometry } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveStepNonperiodicConicWorkingRange, TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { resolveFaceRepairSettings, orderMeshingPcurveOwners } from '../wires/shape-tolerances.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { hasBoundedSpeedRatio } from '../../../brep/surfaces/bspline/curves/curve-cache-evaluation.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection, StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { BsplineOwnerTolerance } from '../bspline/owner-seams.mjs'
import { TorusFacePcurveContext } from '../torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-wires.mjs'
import { resolveCylinderOwnerTolerance } from '../cylinder/validated-face.mjs'
import { resolvePlanarOwnerTolerance } from '../planar/transferred-tolerances.mjs'
import { resolveSphericalOwnerTolerance } from '../sphere/edge-amplification.mjs'
import { resolveExtrusionOwnerTolerance } from '../extrusion/working-geometry.mjs'
import { ConeEndpointPcurve } from '../cone/wire-pcurves.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { CylinderEndpointPcurve } from '../cylinder/edge-pcurves.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'

/** Fits sampled curve-on-surface points with the curve projection subdivision. */
class ProjectedCurveFit {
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

/** Builds a conic owner pcurve with parameter refinement and tolerance. */
export class NonperiodicConicPcurve {
    /**
     * Builds the stored cone pcurve for a transferred hyperbola or parabola.
     * Pcurve construction tries line fitting before interpolating its uniform projection lattice.
     * @param {object} edge Source occurrence.
     * @param {object} curve Source conic.
     * @param {object} surface Source cone.
     * @param {object} settings Transfer settings.
     * @returns {{pcurve: object, parameterScale: number, workingRange: number[]}|null} Retained representation and its physical interval.
     */
    static buildOwnerPcurve(edge, curve, surface, settings) {
        if (surface.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
            return null
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const parameterScale = curve.type === 'parabola' ? scale : 1
        const workingCurveDomain = resolveStepNonperiodicConicWorkingRange(edge, curve, scale).sort((a, b) => a - b)
        const domain = workingCurveDomain.map((parameter) => parameter / parameterScale)
        const pcurve = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, { ...settings, workingCurveDomain })
        return pcurve ? { pcurve, parameterScale, workingRange: workingCurveDomain } : null
    }

    /**
     * Applies curve tessellation's owner pcurve passes after the initial 3D conic walk.
     * Each owner snapshots the original node-count prefix of the evolving polygon.
     * @param {object} edge Source occurrence.
     * @param {object} curve Source conic.
     * @param {number[]} parameters Initial transferred curve parameters.
     * @param {object} settings Shared edge meshing and owner context.
     * @returns {number[]} Shared parameters including surface-deflection insertions.
     */
    static refineOwnerParameters(edge, curve, parameters, settings) {
        const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? [])
        const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
            ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
            : settings
        let refined = parameters.slice()
        for (const owner of owners) {
            const retained = NonperiodicConicPcurve.buildOwnerPcurve(
                owner.edge,
                curve,
                owner.surface,
                resolveFaceRepairSettings(owner, splitSettings)
            )
            if (!retained) {
                continue
            }
            const { pcurve } = retained
            refined = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(refined, curve, owner.surface, splitSettings, {
                initialNodeCount: parameters.length,
                evaluation: {
                    pcurve,
                    /**
                     * Evaluates UV.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} UV.
                     */
                    evaluateParameters: (parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                }
            })
        }
        return refined
    }

    /**
     * Validates the retained conical pcurve against its original nonperiodic 3D conic.
     * Edge validation preserves the error of a generated straight UV segment, including the
     * interior deviation of a spatial hyperbola or parabola relative to that interpolated trim.
     * @param {object} edge Owner-local STEP edge occurrence.
     * @param {object} surface Document-space cone.
     * @param {object} options Transfer and face precision.
     * @returns {number|null} Edge tolerance in document units when this pcurve is supported.
     */
    static resolveOwnerTolerance(edge, surface, options) {
        // Supplied STEP pcurves use their own retained validation and edge range alignment path.
        if (edge?.pcurve) {
            return null
        }
        const curve = AnalyticGeometry.describeCurve(edge?.curve)
        if (curve?.type !== 'hyperbola' && curve?.type !== 'parabola') {
            return null
        }
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
        const settings = { ...options, lengthUnitScale: scale }
        const retained = NonperiodicConicPcurve.buildOwnerPcurve(edge, curve, surface, settings)
        if (!retained) {
            return null
        }
        const pcurve = retained.pcurve.workingUnitPcurve ?? retained.pcurve
        const workingCurve = transferCurveGeometry(curve, scale)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain: retained.workingRange })
        // Topological tolerance reads every physical edge at least at linear tolerance.
        return tolerance === null ? null : Math.max(1e-7, tolerance) / scale
    }
}

/**
 * Evaluates a copied pcurve through 2D curve evaluator's actual trim bounds.
 * Local position evaluation uses the stored spline at either trim endpoint and its polynomial
 * span cache only inside; the complete knot basis survives edge range copy.
 * @param {object} pcurve Stored line or B-spline, optionally in working UV units.
 * @param {number} parameter Source 3D curve parameter.
 * @param {number[]} domain Copied increasing edge range.
 * @returns {number[]} Retained document-coordinate UV.
 */
export function evaluateTrimmedPeriodicPcurveUv(pcurve, parameter, domain) {
    if (pcurve.type === 'line') {
        return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    }
    const working = pcurve.workingUnitPcurve ?? pcurve
    const uv = BsplineCurve.evaluateAdaptorPoint(working, parameter, domain).slice(0, 2)
    return pcurve.workingUnitPcurve && pcurve.parameterScaleFactor
        ? WorkingUv.retain(
              uv.map((value, axis) => value / pcurve.parameterScaleFactor[axis]),
              uv,
              pcurve.parameterScaleFactor
          )
        : uv
}

/**
 * Validates the actual generated analytic pcurve against its supporting 3D curve.
 *
 * Curve projection onto a surface may accept a straight UV chord whose deviation remains
 * below the transfer precision. Edge parameter consistency check then validates that stored
 * representation, not a newly projected nearest surface point. Edge validation uses 22
 * control spans and enlarges the largest sampled distance by 1.00001.
 *
 * @param {object} edge Analytic topological edge.
 * @param {object} surface B-spline supporting surface in document coordinates.
 * @param {object} settings STEP transfer and working-unit settings.
 * @returns {number|null} Generated pcurve tolerance in document units, or null for another path.
 */
export function resolveGeneratedAnalyticPcurveTolerance(edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (edge?.pcurve || surface?.type !== 'bspline_surface' || !['line', 'circle', 'ellipse'].includes(curve?.type)) {
        return null
    }
    const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end])
    const pcurve = samples[0]?.pcurve
    if (!pcurve?.domain) {
        return null
    }

    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
        ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
        ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
    }
    const workingSurface = scale === 1 ? surface : {
        ...surface,
        controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
    }
    const [first, last] = pcurve.domain
    let maximumSquaredDistance = 0
    for (let index = 0; index <= 22; index += 1) {
        const parameter = ((22 - index) * first + index * last) / 22
        const curvePoint = CurveGeometry.evaluatePoint(workingCurve, parameter)
        const uv = pcurve.type === 'line'
            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
            : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        const surfacePoint = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        const dx = curvePoint[0] - surfacePoint[0]
        const dy = curvePoint[1] - surfacePoint[1]
        const dz = curvePoint[2] - surfacePoint[2]
        maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
    }
    const tolerance = Math.sqrt(maximumSquaredDistance) * 1.00001 / scale
    return Number.isFinite(tolerance) ? tolerance : null
}

/**
 * Projects an analytic trim with pcurve construction's predecessor endpoint cache.
 * line fitting calls projection from the previous UV for a cached endpoint before fitting its line;
 * independent extrema projection loses the retained continuation representative.
 * @param {object} edge Oriented source edge.
 * @param {object} curve Analytic circle or ellipse descriptor.
 * @param {object} surface Owner support.
 * @param {number[]} domain Retained increasing parameter interval.
 * @param {object} settings Transfer units, precision and owner scope.
 * @returns {object|null} Generated retained pcurve.
 */
export function buildOwnerAnalyticPcurve(edge, curve, surface, domain, settings) {
    // A caller may give a fragment its own transferredParameterRange while
    // retaining the original edge's working range. Compare with the latter so
    // a fragment is not projected as though it were the complete edge.
    const current =
        TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, Number(settings.lengthUnitScale) || 1, 'curve') ??
        TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    const projection = TransferredEdgeRange.resolveEdgeParameterRange(TransferredEdgeRange.resolvePcurveProjectionEdge(edge), 'curve')
    // Pcurve construction projects before shell assembly copies the 3D edge range.
    // The copied edge retains that pcurve even if its upper parameter rounds.
    const projectionDomain = current && projection && domain.every((value, index) => value === current[index]) ? projection : domain
    const pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...projectionDomain, {
        ...settings,
        debugEdgeId: edge.id,
        reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
        endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    })
    if (pcurve?.projectionEndpointUvs) {
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, pcurve.projectionEndpointUvs, surface)
    }
    return pcurve
}

const ownerContexts = new WeakMap()

/**
 * Measures the actual healed pcurve of a supported topological edge owner.
 *
 * Transfer and wire healing precede same-parameter validation. Cache their immutable
 * result per face and working-unit/precision context, independently of meshing budgets.
 * @param {object} edge Owner-local edge occurrence.
 * @param {object} surface Owner support in document coordinates.
 * @param {{owningFace?: object, workingLengthScale?: number, lengthUnitScale?: number, modelPrecision?: number}} options Transfer context.
 * @returns {number|null} Owner tolerance in document coordinates, or null for unsupported transfer.
 */
export function resolveOwnerPcurveTolerance(edge, surface, options) {
    if (surface?.type === 'cone') {
        return NonperiodicConicPcurve.resolveOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'plane') {
        return resolvePlanarOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'surface_of_revolution') {
        return RevolutionWireTolerance.resolveRevolutionOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'cylinder') {
        return resolveCylinderOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'bspline_surface') {
        return BsplineOwnerTolerance.resolve(edge, surface, options)
    }
    if (surface?.type === 'sphere') {
        return resolveSphericalOwnerTolerance(edge, surface, options)
    }
    if (surface?.type === 'linear_extrusion') {
        return resolveExtrusionOwnerTolerance(edge, surface, options)
    }
    const face = options?.owningFace
    if (surface?.type !== 'torus' || !face) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
    const key = `${scale}|${options.modelPrecision ?? 'default'}`
    let contexts = ownerContexts.get(face)
    if (!contexts) {
        contexts = new Map()
        ownerContexts.set(face, contexts)
    }
    if (!contexts.has(key)) {
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, { ...options, workingUnitScale: scale })
        contexts.set(key, { context, entries: LongLists.group(context?.entries ?? [], (entry) => entry.edge) })
    }
    const { context, entries } = contexts.get(key)
    const entry = entries.get(edge)?.[0]
    if (!entry) {
        return null
    }
    const parameterScale = entry.curve.type === 'line' ? context.workingUnitScale : 1
    const tolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
        domain: entry.domain.map((parameter) => parameter * parameterScale),
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv: (parameter) => entry.evaluateUv(parameter / parameterScale)
    })
    return tolerance === null ? null : tolerance / context.workingUnitScale
}

/** Projects 3D curves directly onto elementary surfaces to build pcurves. */
export class AnalyticCurveProjection {
    /** Ratio between the mean speeds of two knot spans above which pcurve construction projects the curve directly. */
    static #UNEVEN_SPEED_RATIO = 1500

    /**
     * Projects an unevenly parameterized B-spline using the analytic curve projection fitter.
     *
     * The current implementation handles cone and cylinder curves whose positive-weight control hull lies
     * entirely on one side of the surface's parameter seam. A cone hull must also stay on
     * one side of its apex branch. These invariants make the periodic-bound and
     * endpoint-jump adjustment unnecessary for the whole curve. Other
     * supports and seam-crossing hulls remain on the existing projection path until their
     * periodic bounds can also be replayed.
     * @param {object} curve Transferred 3D B-spline descriptor.
     * @param {object} surface Cone or cylinder descriptor.
     * @param {number[]} domain Increasing edge parameter range.
     * @param {object} [options={}] Working units and optional diagnostic observer.
     * @returns {object|null} Stored source-unit pcurve, or null when this path is unsupported or not selected by the solver.
     */
    static build(curve, surface, domain, options = {}) {
        if (curve?.type !== 'bspline_curve' || !['cone', 'cylinder'].includes(surface?.type) || !(domain?.[1] > domain?.[0])) {
            return null
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const [first, last] = domain
        // Nearly every curve is evenly parameterized and ends here. The owners of an edge ask again for the same interval
        // throughout healing and meshing, so an importer-owned curve remembers the intervals that need no direct projection.
        const state = StepMeshingScope.getUnobservedGeometryState(curve)
        const evenIntervals = state && (state.evenIntervals ??= [])
        if (evenIntervals?.some((known) => known.first === first && known.last === last && known.scale === scale)) {
            return null
        }
        if (hasBoundedSpeedRatio(curve, first, last, AnalyticCurveProjection.#UNEVEN_SPEED_RATIO)) {
            evenIntervals?.push({ first, last, scale })
            return null
        }
        const workingCurve = { ...ConeEndpointPcurve.scaleConeSourceCurve(curve, scale), domain: domain.slice() }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        if (!AnalyticCurveProjection.#hasSeamFreeControlHull(workingCurve, workingSurface)) {
            return null
        }
        const uneven = PcurveCache.resolveUnevenParameterization(curve, domain, scale, () =>
            AnalyticCurveProjection.hasUnevenParameterization(workingCurve, domain)
        )
        if (!uneven) {
            evenIntervals?.push({ first, last, scale })
            return null
        }
        return PcurveCache.resolvePcurve(
            curve,
            surface,
            options,
            () => AnalyticCurveProjection.#fitAnalyticProjection(workingCurve, workingSurface, domain, scale, options),
            ['analytic-projection', domain],
            { lengthUnitScale: scale }
        )
    }

    /**
     * Checks the pcurve construction per-knot-span speed ratio in working units.
     * @param {object} curve Transferred B-spline descriptor.
     * @param {number[]} domain Increasing trimmed range.
     * @returns {boolean} Whether the solver selects direct curve projection.
     */
    static hasUnevenParameterization(curve, domain) {
        const knots = [...new Set(curve?.knotVector ?? [])]
        if (knots.length < 2 || !(domain?.[1] > domain?.[0])) {
            return false
        }
        let first = domain[0]
        let minimumSpeed = Infinity
        let minimumMean = Infinity
        let maximumMean = 0
        for (let index = 1; index < knots.length && first < domain[1]; index += 1) {
            if (!(knots[index] > first)) {
                continue
            }
            const last = Math.min(domain[1], knots[index])
            let count = 23
            const ratio = (last - first) / (knots[index] - knots[index - 1])
            if (ratio < 0.01) {
                count = Math.max(2, Math.trunc((ratio / 0.01) * count))
            }
            const step = (last - first) / (count - 1)
            let point = BsplineCurve.evaluateAdaptorPoint(curve, first)
            let length = 0
            for (let sample = 1; sample < count; sample += 1) {
                const next = BsplineCurve.evaluateAdaptorPoint(curve, first + step * sample)
                const dx = next[0] - point[0]
                const dy = next[1] - point[1]
                const dz = next[2] - point[2]
                const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
                length += distance
                minimumSpeed = Math.min(minimumSpeed, distance / step)
                point = next
            }
            const mean = length / (last - first)
            if (Math.abs(mean) > 2.2250738585072014e-308) {
                minimumMean = Math.min(minimumMean, mean)
                maximumMean = Math.max(maximumMean, mean)
            }
            first = last
        }
        return maximumMean / minimumMean > AnalyticCurveProjection.#UNEVEN_SPEED_RATIO && minimumSpeed > 1e-7
    }

    /**
     * Constructs the curve projection result after the support and speed checks.
     * @param {unknown} workingCurve Working curve used by the operation.
     * @param {object} workingSurface Input working surface supplying `radius`, `xAxis`, `yAxis`.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {object} options Optional overrides for this operation with `onProjectionFitDecision`.
     * @returns {object|null} Value, or null when unavailable.
     */
    static #fitAnalyticProjection(workingCurve, workingSurface, domain, scale, options) {
        const surface = workingSurface
        const cosine = surface.type === 'cone' ? Trigonometry.cos(surface.semiAngle) : 1
        const project = surface.type === 'cone' ? ConeEndpointPcurve.projectConeParameters : CylinderEndpointPcurve.projectCylinderParameters
        /**
         * Evaluates the value at the requested parameter.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const value = (parameter) => project(workingSurface, BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter))
        /**
         * Computes derivative for the analytic pcurve.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]|null} Value, or null when unavailable.
         */
        const derivative = (parameter) => {
            const uv = value(parameter)
            const curveDerivative = BsplineCurve.evaluateDerivatives(workingCurve, parameter, 1)?.[1]
            if (!curveDerivative) {
                return null
            }
            const uCosine = Trigonometry.cos(uv[0])
            const uSine = Trigonometry.sin(uv[0])
            const angleSine = surface.type === 'cone' ? Trigonometry.sin(surface.semiAngle) : 0
            const radius = workingSurface.radius + uv[1] * angleSine
            const a1 = radius * uCosine
            const a2 = radius * uSine
            const r1 = angleSine * uCosine
            const r2 = angleSine * uSine
            // First-order cone evaluation scales each coefficient before combining frame
            // components. Reassociating through the axial JS parameter changes first derivative.
            const u = workingSurface.xAxis.map((component, axis) => -a2 * component + a1 * workingSurface.yAxis[axis])
            const v = workingSurface.xAxis.map(
                (component, axis) => r1 * component + r2 * workingSurface.yAxis[axis] + cosine * workingSurface.zAxis[axis]
            )
            const uNorm = AnalyticCurveProjection.#dot(u, u)
            const vNorm = AnalyticCurveProjection.#dot(v, v)
            if (uNorm < Number.EPSILON || vNorm < Number.EPSILON) {
                return null
            }
            return [AnalyticCurveProjection.#dot(curveDerivative, u) / uNorm, AnalyticCurveProjection.#dot(curveDerivative, v) / vNorm]
        }
        // An unbounded cone's U resolution(linear tolerance) is
        // Parameter tolerance conversion(linear tolerance); V resolution is linear tolerance.
        const uTolerance =
            surface.type === 'cone'
                ? 1e-9
                : Math.min(workingSurface.radius > 1e-7 ? 2 * Math.asin(1e-7 / (2 * workingSurface.radius)) : 0, 0.02 * Math.PI)
        const vTolerance = 1e-7
        const tolerance = Math.max(Math.sqrt(uTolerance * uTolerance + vTolerance * vTolerance), 1e-9)
        const workingPcurve = ProjectedCurveFit.fit(domain, value, derivative, tolerance, {
            periods: [2 * Math.PI, 0],
            onDecision: options.onProjectionFitDecision
        })
        if (!workingPcurve) {
            return null
        }
        const uvScale = scale / cosine
        return {
            ...workingPcurve,
            controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / uvScale, 0]),
            workingUnitPcurve: workingPcurve,
            parameterScaleFactor: [1, uvScale],
            usesAnalyticProjection: true
        }
    }

    /**
     * Checks that a positive-weight B-spline hull cannot intersect the periodic surface seam.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `weights`.
     * @param {object} surface Support surface descriptor for this operation with `yAxis`, `origin`, `zAxis`.
     * @returns {boolean} Whether the input meets the seam free control hull condition.
     */
    static #hasSeamFreeControlHull(curve, surface) {
        if (!curve.controlPoints?.length || curve.weights?.some((weight) => !(weight > 0))) {
            return false
        }
        const origin = AnalyticCurveProjection.#dot(surface.yAxis, surface.origin)
        const axialOrigin = surface.type === 'cone' ? AnalyticCurveProjection.#dot(surface.zAxis, surface.origin) : 0
        const slope = surface.type === 'cone' ? Trigonometry.tan(surface.semiAngle) : 0
        let positive = true
        let negative = true
        let beyondApex = null
        for (const point of curve.controlPoints) {
            const ordinate = AnalyticCurveProjection.#dot(surface.yAxis, point) - origin
            positive &&= ordinate > 0
            negative &&= ordinate < 0
            if (surface.type === 'cone') {
                // Cone parameter recovery switches U by pi on the other side of
                // this axial plane. A positive-weight control hull on both sides
                // cannot use the seam-free periodic treatment above.
                const isBeyondApex = -surface.radius > (AnalyticCurveProjection.#dot(surface.zAxis, point) - axialOrigin) * slope
                if (beyondApex !== null && beyondApex !== isBeyondApex) {
                    return false
                }
                beyondApex = isBeyondApex
            }
        }
        return positive || negative
    }

    /**
     * Computes 3D vector's ordered three-component scalar product.
     * @param {number[]} left Left sequence in the calculation.
     * @param {unknown[]} right Right sequence in the calculation.
     * @returns {number} Value.
     */
    static #dot(left, right) {
        return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
    }
}
