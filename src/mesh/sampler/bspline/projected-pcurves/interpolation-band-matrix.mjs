import { registerProjectionSurface, resolveUnseededProjection } from '../../../../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { BsplineRevolutionParameters } from '../../../../brep/surfaces/analytic/adaptors/bspline-revolution-parameters.mjs'
import { ProjectionCurveSamples } from './projection-curve-samples.mjs'
import { WorkingExtrusionGeometry } from '../../extrusion/working-geometry.mjs'
import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ExtrusionIsoProjection } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-isos.mjs'
import { WorkingTangentialCurve } from '../rails/working-tangential-curve-evaluation.mjs'
import { CircularRevolutionParameters } from '../../../../brep/surfaces/analytic/adaptors/circular-revolution-parameters.mjs'
import { LineRevolutionGeometry } from '../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfaceProjection } from '../../../../brep/surfaces/bspline/projection/surface-projection.mjs'
import { BsplineSurfaceExtrema } from '../../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { GeometryMath } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PeriodicUv } from '../../periodic/uv-coordinates.mjs'
import { ProjectedCurveOnSurface } from './eligibility.mjs'
import { IsoPcurve } from './iso-pcurve.mjs'
import { ProjectionGeometry, SurfaceDerivatives } from './derivative-state.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../../brep/surfaces/bspline/adaptors/extrusion-adaptor.mjs'
import { projectPointOnAnalyticExtrusion } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-point-projection.mjs'
import { shouldRestartProjectedBsplineSurfaceWalkAtC0Knot } from './continuation.mjs'

/** Assembles, factors, and solves the pcurve interpolation system. */
export class PcurveBandMatrix {
    /**
     * Builds the ordered banded interpolation matrix for one cubic stored pcurve.
     *
     * @param {number} controlPointCount Target pole count.
     * @param {number} degree Interpolation degree.
     * @param {number[]} knotVector Full interpolation knot vector.
     * @param {number[]} parameters Contact parameters, including duplicated endpoint tangent rows.
     * @param {number[]} contactOrders Contact-order flags for each row.
     * @param {number} lowerBandWidth Lower band width.
     * @param {number} upperBandWidth Upper band width.
     * @returns {number[][]} Banded interpolation matrix.
     * @internal
     */
    static buildInterpolationBandMatrix(
        controlPointCount,
        degree,
        knotVector,
        parameters,
        contactOrders,
        lowerBandWidth,
        upperBandWidth
    ) {
        const bandWidth = lowerBandWidth + upperBandWidth + 1
        const matrix = Array.from({ length: parameters.length }, () => Array(bandWidth).fill(0))

        for (let rowIndex = 0; rowIndex < parameters.length; rowIndex += 1) {
            const parameter = parameters[rowIndex]
            const contactOrder = contactOrders[rowIndex] ?? 0
            const surfaceBasis = PcurveBandMatrix.evaluateBsplineBasis(
                contactOrder,
                degree + 1,
                knotVector,
                parameter,
                controlPointCount
            )
            if (!surfaceBasis) {
                return []
            }

            const basis = surfaceBasis.rows[contactOrder] ?? []
            const firstNonZeroIndex = surfaceBasis.firstNonZeroIndex
            const bandStart = lowerBandWidth + firstNonZeroIndex - rowIndex

            for (let localIndex = 0; localIndex <= degree; localIndex += 1) {
                const matrixIndex = bandStart + localIndex
                if (matrixIndex >= 0 && matrixIndex < bandWidth) {
                    matrix[rowIndex][matrixIndex] = basis[localIndex] ?? 0
                }
            }
        }

        return matrix
    }

    /**
     * Evaluates the active B-spline basis functions and requested derivatives at one curve parameter.
     * @param {number} derivativeRequest Highest derivative order requested, capped at the spline degree.
     * @param {number} order Spline degree plus one.
     * @param {number[]} flatKnots Knot sequence with repeated values for multiplicities.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} controlPointCount Number of poles defining the spline.
     * @returns {{firstNonZeroIndex:number, rows:number[][]}|null} First active basis index and rows by derivative order, or null on failure.
     */
    static evaluateBsplineBasis(
        derivativeRequest,
        order,
        flatKnots,
        parameter,
        controlPointCount
    ) {
        const localRequest = Math.min(Math.max(derivativeRequest, 0), order - 1)
        const span = GeometryMath.findBsplineSpan(flatKnots, controlPointCount - 1, order - 1, parameter)
        const firstNonZeroIndex = span - order + 1
        const rows = Array.from({ length: localRequest + 1 }, () => Array(order).fill(0))
        rows[0][0] = 1

        for (let qq = 2; qq <= order - localRequest; qq += 1) {
            rows[0][qq - 1] = 0

            for (let pp = 1; pp <= qq - 1; pp += 1) {
                const knotDelta = flatKnots[span + pp] - flatKnots[span - qq + pp + 1]
                if (Math.abs(knotDelta) <= 1e-18) {
                    return null
                }

                const factor = (parameter - flatKnots[span - qq + pp + 1]) / knotDelta
                const saved = factor * rows[0][pp - 1]
                rows[0][pp - 1] *= 1 - factor
                rows[0][pp - 1] += rows[0][qq - 1]
                rows[0][qq - 1] = saved
            }
        }

        for (let qq = order - localRequest + 1; qq <= order; qq += 1) {
            for (let pp = 1; pp <= qq - 1; pp += 1) {
                rows[order - qq + 1][pp - 1] = rows[0][pp - 1]
            }
            rows[0][qq - 1] = 0

            for (let ss = order - localRequest + 1; ss <= qq; ss += 1) {
                rows[order - ss + 1][qq - 1] = 0
            }

            for (let pp = 1; pp <= qq - 1; pp += 1) {
                const knotDelta = flatKnots[span + pp] - flatKnots[span - qq + pp + 1]
                if (Math.abs(knotDelta) <= 1e-18) {
                    return null
                }

                const inverse = 1 / knotDelta
                const factor = (parameter - flatKnots[span - qq + pp + 1]) * inverse
                let saved = factor * rows[0][pp - 1]
                rows[0][pp - 1] *= 1 - factor
                rows[0][pp - 1] += rows[0][qq - 1]
                rows[0][qq - 1] = saved
                const localInverse = (qq - 1) * inverse

                for (let ss = order - localRequest + 1; ss <= qq; ss += 1) {
                    const rowIndex = order - ss + 1
                    saved = localInverse * rows[rowIndex][pp - 1]
                    rows[rowIndex][pp - 1] *= -localInverse
                    rows[rowIndex][pp - 1] += rows[rowIndex][qq - 1]
                    rows[rowIndex][qq - 1] = saved
                }
            }
        }

        return {
            firstNonZeroIndex,
            rows
        }
    }

    /**
     * Factors one ordered banded interpolation matrix in place.
     *
     * @param {number[][]} matrix Banded interpolation matrix.
     * @param {number} upperBandWidth Upper band width.
     * @param {number} lowerBandWidth Lower band width.
     * @returns {boolean} `true` when factorization succeeded.
     * @internal
     */
    static factorBandMatrix(matrix, upperBandWidth, lowerBandWidth) {
        const bandWidth = upperBandWidth + lowerBandWidth + 1

        for (let rowIndex = 1; rowIndex < matrix.length; rowIndex += 1) {
            const minimumBandIndex = Math.max(lowerBandWidth - rowIndex, 0)
            const row = matrix[rowIndex]

            for (let bandIndex = minimumBandIndex; bandIndex < lowerBandWidth; bandIndex += 1) {
                const pivotRowIndex = rowIndex - lowerBandWidth + bandIndex
                const pivotRow = matrix[pivotRowIndex]
                const pivot = pivotRow[lowerBandWidth]
                if (Math.abs(pivot) <= 1e-18) {
                    return false
                }

                row[bandIndex] *= -1 / pivot
                const maximumBandIndex = bandWidth - 1 + pivotRowIndex - rowIndex
                for (let updateIndex = bandIndex + 1; updateIndex <= maximumBandIndex; updateIndex += 1) {
                    row[updateIndex] += row[bandIndex] * pivotRow[updateIndex + rowIndex - pivotRowIndex]
                }
            }
        }

        return true
    }

    /**
     * Solves one factored ordered banded interpolation system.
     *
     * @param {number[][]} matrix Factored banded interpolation matrix.
     * @param {number} upperBandWidth Upper band width.
     * @param {number} lowerBandWidth Lower band width.
     * @param {number[]} rightHandSide Right-hand side vector.
     * @returns {number[]} Solved vector.
     * @internal
     */
    static solveBandSystem(matrix, upperBandWidth, lowerBandWidth, rightHandSide) {
        const solution = rightHandSide.slice()

        for (let rowIndex = 1; rowIndex < matrix.length; rowIndex += 1) {
            const minimumRowIndex = Math.max(rowIndex - lowerBandWidth, 0)
            const row = matrix[rowIndex]

            for (let sourceRowIndex = minimumRowIndex; sourceRowIndex < rowIndex; sourceRowIndex += 1) {
                solution[rowIndex] += solution[sourceRowIndex] * row[sourceRowIndex - rowIndex + lowerBandWidth]
            }
        }

        for (let rowIndex = matrix.length - 1; rowIndex >= 0; rowIndex -= 1) {
            const maximumRowIndex = Math.min(rowIndex + upperBandWidth, matrix.length - 1)
            const row = matrix[rowIndex]

            for (let sourceRowIndex = maximumRowIndex; sourceRowIndex > rowIndex; sourceRowIndex -= 1) {
                solution[rowIndex] -= solution[sourceRowIndex] * row[sourceRowIndex - rowIndex + lowerBandWidth]
            }

            const divisor = row[lowerBandWidth]
            if (Math.abs(divisor) <= 1e-16) {
                return []
            }

            const inverse = 1 / divisor
            solution[rowIndex] *= inverse
        }

        return solution
    }

    /**
     * Stores one exact interpolation constraint row.
     *
     * @param {number[][]} matrix Interpolation matrix updated in place.
     * @param {number[]} rightHandSideU U right-hand side updated in place.
     * @param {number[]} rightHandSideV V right-hand side updated in place.
     * @param {number} rowIndex Target row index.
     * @param {number[]} row Constraint row values.
     * @param {number[]} uv Constraint UV value.
     * @returns {void}
     */
    static setInterpolationConstraint(matrix, rightHandSideU, rightHandSideV, rowIndex, row, uv) {
        matrix[rowIndex] = row
        rightHandSideU[rowIndex] = uv[0]
        rightHandSideV[rowIndex] = uv[1]
    }
}

/** Samples projected pcurves while retaining the active surface and continuation direction. */
export class PcurveProjectionWalk {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Samples one projected curve-on-surface UV walk over the source edge parameter interval.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{linearDeflection?: number}} [options] Evaluation options.
     * @returns {{parameter: number, uv: number[]}[]} Projected UV samples in source-parameter order.
     */
    static sampleUvs(curve, surface, options = {}) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const domainLength = domainEnd - domainStart
        if (!Number.isFinite(domainLength) || Math.abs(domainLength) < 1e-9) {
            return []
        }

        if (surface?.type && surface.type !== 'plane') {
            return PcurveProjectionWalk.#sampleAdaptiveUvs(curve, surface, options)
        }

        const sampleCount = IsoPcurve.resolveSampleCount(curve, surface)
        const samples = []
        for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex += 1) {
            const ratio = sampleIndex / sampleCount
            const parameter = domainStart + domainLength * ratio
            samples.push({
                parameter,
                uv: AnalyticGeometry.projectToSurface(surface, BsplineCurve.evaluatePoint(curve, parameter))
            })
        }

        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const unwrappedUvs = PeriodicUv.unwrapCoordinates(
            samples.map((sample) => ({
                uv: sample.uv
            })),
            periodicAxes,
            { preserveDirectedBranch: true }
        )

        return samples.map((sample, sampleIndex) => ({
            parameter: sample.parameter,
            uv: unwrappedUvs[sampleIndex]
        }))
    }

    /**
     * Samples a projected UV curve with adaptive source-parameter steps.
     * Derivative-based spacing preserves local branches near the trim endpoints that
     * a fixed lattice could smooth away before the pcurve is fitted.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{modelPrecision?: number, onNewtonTrace?: (trace: object) => void}} [options={}] Projection options.
     * @returns {{parameter: number, uv: number[]}[]} Adaptive projected UV samples.
     * @private
     */
    static #sampleAdaptiveUvs(curve, surface, options = {}) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const domainLength = Math.max(domainEnd - domainStart, 0)
        if (!Number.isFinite(domainLength) || domainLength < 1e-9) {
            return []
        }

        const minimumStep = Math.min(domainLength * 0.1, Math.max(domainLength * 0.01, 1e-4))
        const maximumStep = Math.max(minimumStep, domainLength * 0.1)
        const globalMinimumStep = Math.max(1e-4, domainLength * 1e-4)
        const samples = []
        let currentState = PcurveProjectionWalk.#resolveWalkState(curve, surface, domainStart, null, null, options)
        if (!currentState) {
            return []
        }

        samples.push({
            parameter: currentState.parameter,
            uv: currentState.uv.slice()
        })

        let previousState = null
        let previousStep = 0
        let step = PcurveProjectionWalk.#resolveWalkStep(currentState, minimumStep, maximumStep)
        let parameter = Math.min(domainEnd, currentState.parameter + step)
        let safety = 0

        while (parameter < domainEnd - 1e-12 && safety < 4096) {
            safety += 1
            const continuationUv = PcurveProjectionWalk.#resolveContinuationUv(
                previousState,
                currentState,
                parameter,
                step,
                previousStep
            )
            const nextState = PcurveProjectionWalk.#resolveWalkState(
                curve,
                surface,
                parameter,
                currentState.uv,
                continuationUv,
                options
            )
            if (!nextState) {
                step *= 0.5
                if (step <= globalMinimumStep) {
                    parameter = Math.min(domainEnd, currentState.parameter + globalMinimumStep)
                } else {
                    parameter = Math.min(domainEnd, currentState.parameter + step)
                }
                continue
            }

            if (nextState.parameter - currentState.parameter <= 1e-10) {
                break
            }

            samples.push({
                parameter: nextState.parameter,
                uv: nextState.uv.slice()
            })
            previousState = currentState
            previousStep = nextState.parameter - currentState.parameter
            currentState = nextState
            step = PcurveProjectionWalk.#resolveWalkStep(currentState, minimumStep, maximumStep)
            parameter = currentState.parameter + step
            if (parameter > domainEnd - minimumStep * 0.5) {
                parameter = domainEnd
            }
        }

        const finalContinuationUv = PcurveProjectionWalk.#resolveContinuationUv(
            previousState,
            currentState,
            domainEnd,
            Math.max(domainEnd - currentState.parameter, 0),
            previousStep
        )
        const lastState = PcurveProjectionWalk.#resolveWalkState(
            curve,
            surface,
            domainEnd,
            currentState.uv,
            finalContinuationUv,
            options
        )
        if (lastState && domainEnd - samples[samples.length - 1].parameter > 1e-12) {
            samples.push({
                parameter: domainEnd,
                uv: lastState.uv.slice()
            })
        }

        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const unwrappedUvs = PeriodicUv.unwrapCoordinates(
            samples.map((sample) => ({
                uv: sample.uv
            })),
            periodicAxes,
            { preserveDirectedBranch: true }
        )

        return samples.map((sample, sampleIndex) => ({
            parameter: sample.parameter,
            uv: unwrappedUvs[sampleIndex]
        }))
    }

    /**
     * Extrapolates the next projected UV seed from the two previously accepted walk states.
     *
     * Projected curve initialization predicts the next `(u, v)` from the last two retained
     * samples before asking the local projector to refine it. Reusing that continuation seed on the
     * JS extrusion walk keeps the retained source-parameter sequence on the same local branch.
     *
     * @param {{parameter: number, uv: number[]}|null} previousState Previous accepted walk state.
     * @param {{parameter: number, uv: number[]}|null} currentState Current accepted walk state.
     * @param {number} nextParameter Next source-curve parameter.
     * @param {number} nextStep Proposed parameter step.
     * @param {number} previousStep Last accepted parameter step.
     * @returns {number[]|null} Extrapolated UV seed or `null` when one cannot be formed.
     * @private
     */
    static #resolveContinuationUv(previousState, currentState, nextParameter, nextStep, previousStep) {
        if (!previousState?.uv || !currentState?.uv) {
            return currentState?.uv?.slice?.() ?? null
        }

        const lastDelta = currentState.parameter - previousState.parameter
        const denominator = Math.max(Math.abs(previousStep) > 1e-12 ? previousStep : lastDelta, 1e-12)
        const ratio = Math.abs(nextStep) > 1e-12 ? nextStep / denominator : (nextParameter - currentState.parameter) / denominator

        return [
            currentState.uv[0] + ratio * (currentState.uv[0] - previousState.uv[0]),
            currentState.uv[1] + ratio * (currentState.uv[1] - previousState.uv[1])
        ]
    }

    /**
     * Resolves one exact projected walk state at the supplied source-curve parameter.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number[]|null} [previousUv=null] Previously accepted unwrapped UV sample.
     * @param {{modelPrecision?: number, lengthUnitScale?: number}} [options={}] Projection options.
     * @param {null} [continuationUv=null] Continuation UV used by the operation.
     * @returns {{parameter: number, uv: number[], point: number[], tangent: number[], secondDerivative: number[]}|null} Adaptive projected walk state.
     * @private
     */
    static #resolveWalkState(
        curve,
        surface,
        parameter,
        previousUv = null,
        continuationUv = null,
        options = {}
    ) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [parameter, parameter]
        const clampedParameter = ProjectionGeometry.clampParameter(parameter, [domainStart, domainEnd])
        if (surface?.type === 'linear_extrusion') {
            const currentUv = PcurveProjectionWalk.resolveWalkUv(
                surface,
                curve,
                clampedParameter,
                BsplineCurve.evaluatePoint(curve, clampedParameter),
                continuationUv ?? previousUv,
                options
            )
            return {
                parameter: clampedParameter,
                uv: currentUv,
                ...PcurveProjectionWalk.evaluateImplicitDerivativeStateAtUv(curve, surface, clampedParameter, currentUv)
            }
        }

        const derivativeStep = Math.max((domainEnd - domainStart) * 1e-4, 1e-6)
        const lowerParameter = Math.max(domainStart, clampedParameter - derivativeStep)
        const upperParameter = Math.min(domainEnd, clampedParameter + derivativeStep)
        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const lowerRawUv = PcurveProjectionWalk.resolveWalkUv(
            surface,
            curve,
            lowerParameter,
            BsplineCurve.evaluatePoint(curve, lowerParameter),
            continuationUv ?? previousUv,
            options
        )
        const currentRawUv = PcurveProjectionWalk.resolveWalkUv(
            surface,
            curve,
            clampedParameter,
            BsplineCurve.evaluatePoint(curve, clampedParameter),
            lowerRawUv,
            options
        )
        const upperRawUv = PcurveProjectionWalk.resolveWalkUv(
            surface,
            curve,
            upperParameter,
            BsplineCurve.evaluatePoint(curve, upperParameter),
            currentRawUv,
            options
        )
        const unwrappedUvs = PeriodicUv.unwrapCoordinates(
            [
                {
                    uv: previousUv?.slice?.() ?? lowerRawUv
                },
                {
                    uv: lowerRawUv
                },
                {
                    uv: currentRawUv
                },
                {
                    uv: upperRawUv
                }
            ],
            periodicAxes
        )
        const lowerUv = unwrappedUvs[1]
        const currentUv = unwrappedUvs[2]
        const upperUv = unwrappedUvs[3]
        const lowerPoint = AnalyticGeometry.evaluateSurface(surface, lowerUv).position
        const currentPoint = AnalyticGeometry.evaluateSurface(surface, currentUv).position
        const upperPoint = AnalyticGeometry.evaluateSurface(surface, upperUv).position
        const firstDenominator = Math.max(upperParameter - lowerParameter, 1e-9)
        const averageStep = Math.max(
            (Math.max(clampedParameter - lowerParameter, 1e-9) + Math.max(upperParameter - clampedParameter, 1e-9)) * 0.5,
            1e-9
        )

        return {
            parameter: clampedParameter,
            uv: currentUv,
            point: currentPoint,
            tangent: [
                (upperPoint[0] - lowerPoint[0]) / firstDenominator,
                (upperPoint[1] - lowerPoint[1]) / firstDenominator,
                (upperPoint[2] - lowerPoint[2]) / firstDenominator
            ],
            secondDerivative: [
                (upperPoint[0] - 2 * currentPoint[0] + lowerPoint[0]) / (averageStep * averageStep),
                (upperPoint[1] - 2 * currentPoint[1] + lowerPoint[1]) / (averageStep * averageStep),
                (upperPoint[2] - 2 * currentPoint[2] + lowerPoint[2]) / (averageStep * averageStep)
            ]
        }
    }

    /**
     * Resolves one exact projected UV sample for the adaptive source-parameter walk.
     *
     * Extrapolate the last two accepted UV samples to stay on the same local
     * branch. Restarting a global closest-point search at each sample could
     * move the fitted pcurve to another branch.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {object} curve Source edge curve descriptor.
     * @param {number} parameter Source edge curve parameter.
     * @param {number[]} point Target 3D point on the source curve.
     * @param {number[]|null} [previousUv=null] Previously accepted UV sample.
     * @param {{modelPrecision?: number, maxPrecision?: number, lengthUnitScale?: number, previousProjectionGap?: number,
     *     onNewtonTrace?: Function, onProjectionResult?: Function}} [options={}] Transfer scale, projection tolerances,
     *     previous working gap and optional B-spline Newton and projection observers.
     * @returns {number[]} Projected UV coordinates.
     * @internal
     */
    static resolveWalkUv(surface, curve, parameter, point, previousUv = null, options = {}) {
        if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'bspline_curve') {
            const projectionOptions = { precision: options.modelPrecision }
            return Array.isArray(previousUv)
                ? BsplineRevolutionParameters.refineProjection(surface, point, previousUv, projectionOptions)
                : BsplineRevolutionParameters.projectOntoGeometry(surface, point, projectionOptions)
        }
        if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'circle') {
            const projectionOptions = { precision: options.modelPrecision }
            const uv = Array.isArray(previousUv)
                ? CircularRevolutionParameters.refineProjection(surface, point, previousUv, projectionOptions)
                : CircularRevolutionParameters.projectOntoGeometry(surface, point, projectionOptions)
            if (uv) {
                return uv
            }
        }
        if (surface?.type === 'surface_of_revolution' && surface.basisCurve?.type === 'line' && Array.isArray(previousUv)) {
            return LineRevolutionGeometry.refineLineRevolutionParameters(surface, point, previousUv, { precision: options.modelPrecision })
        }
        if (surface?.type === 'linear_extrusion') {
            const workingUnitScale = Math.max(Math.abs(Number(options?.lengthUnitScale) || 1), 1e-12)
            const usesWorkingScale = Math.abs(workingUnitScale - 1) > 1e-15
            const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, workingUnitScale)
            // Scale the STEP basis curve and normalize the extrusion VECTOR in working
            // coordinates. Reusing the document direction changes Newton's endpoint roots.
            const { workingSurface } = WorkingExtrusionGeometry.buildExtrusion(surface, [], options)
            // Evaluate the original curve only after scaling its poles into working units.
            // Scaling an already evaluated document-unit point changes endpoint roots by several ULPs.
            const workingPoint = ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter)
            const domain = curve?.domain ?? [parameter, parameter]
            const isEndpoint = parameter === domain[0] || parameter === domain[1]
            if (isEndpoint) {
                const modelPrecision = Number(options?.modelPrecision)
                const workingPrecision =
                    Number.isFinite(modelPrecision) && modelPrecision > 0
                        ? modelPrecision * (usesWorkingScale ? workingUnitScale : 1)
                        : undefined
                // A preceding wire edge may already have projected this endpoint. Use its UV
                // to seed the chord fit because the endpoint affects all interior evaluations.
                const cachedUv = Array.isArray(previousUv)
                    ? PcurveProjectionWalk.#continueExtrusionProjection(
                          workingSurface,
                          workingPoint,
                          WorkingUv.read(previousUv, [1, workingUnitScale]) ?? [previousUv[0], previousUv[1] * workingUnitScale],
                          workingPrecision,
                          surface.basisCurve.type === 'bspline_curve' ? workingPrecision : undefined
                      )
                    : null
                if (cachedUv) {
                    return WorkingUv.retain([cachedUv[0], cachedUv[1] / workingUnitScale], cachedUv, [1, workingUnitScale])
                }
                const surfaceUv =
                    surface.basisCurve.type === 'bspline_curve'
                        ? PcurveProjectionWalk.#projectPointOnExtrusion(surface, workingSurface, workingPoint, workingPrecision)
                        : BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(workingSurface, workingPoint, {
                              precision: workingPrecision
                          })?.uv
                if (surfaceUv) {
                    return WorkingUv.retain([surfaceUv[0], surfaceUv[1] / workingUnitScale], surfaceUv, [1, workingUnitScale])
                }
            }

            const continuationSeed =
                Array.isArray(previousUv) && ['bspline_curve', 'circle', 'ellipse'].includes(surface.basisCurve.type)
                    ? (WorkingUv.read(previousUv, [1, workingUnitScale]) ?? [previousUv[0], previousUv[1] * workingUnitScale])
                    : null
            const traceParameter = globalThis.process?.env?.TRACE_CAD_EXTRUSION_PARAMETER
            const debugSteps = traceParameter !== undefined && Number(traceParameter) === parameter ? [] : null
            // Refine the extrusion parameters with a Newton step in both U and V.
            // A separate closest-curve solve has different termination arithmetic near a root.
            const continuedUv = continuationSeed
                ? PcurveProjectionWalk.#continueExtrusionProjection(
                      workingSurface,
                      workingPoint,
                      continuationSeed,
                      Number(options.modelPrecision) * workingUnitScale,
                      Number.isFinite(options.previousProjectionGap) ? 1e-7 + 1000 * options.previousProjectionGap : undefined,
                      debugSteps
                  )
                : null
            // If Newton refinement fails, search globally without retaining the
            // periodic branch of the rejected seed.
            const workingUv =
                continuedUv ??
                PcurveProjectionWalk.#projectPointOnExtrusion(
                    surface,
                    workingSurface,
                    workingPoint,
                    Number(options.modelPrecision) * workingUnitScale
                ) ??
                BsplineSurfaceProjection.projectPointToLinearExtrusion(workingSurface, workingPoint, continuationSeed ? null : (previousUv?.[0] ?? null))
            if (debugSteps) {
                console.error(
                    'TRACE_EXTRUSION_PROJECTION',
                    JSON.stringify({
                        parameter,
                        workingPoint,
                        analyticSeed: continuationSeed,
                        continuedUv,
                        workingUv,
                        debugSteps
                    })
                )
            }
            return WorkingUv.retain([workingUv[0], workingUv[1] / workingUnitScale], workingUv, [1, workingUnitScale])
        }

        if (surface?.type === 'bspline_surface') {
            if (shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, previousUv)) {
                const uv = BsplineSurfaceProjection.projectPointToSurface(surface, point, null, {
                    precision: options?.modelPrecision,
                    snapToBounds: false
                })
                // Restarting at a C0 knot updates the projection gap. Use it to
                // bound the permitted distance for the next interpolation sample.
                const projected = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, PcurveProjectionWalk.#UNCLAMPED_SURFACE_VALUE)
                const delta = point.map((value, axis) => value - projected[axis])
                options.onProjectionResult?.({ uv, gap: Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) })
                return uv
            }

            return BsplineSurfaceProjection.projectCurveParameterToSurface(surface, curve, parameter, previousUv, {
                continuationOnly: Array.isArray(previousUv) && previousUv.length >= 2,
                allowOutOfBounds: true,
                snapToBounds: false,
                precision: options?.modelPrecision,
                maxPrecision: options?.maxPrecision,
                curvePoint: point,
                onNewtonTrace: options?.onNewtonTrace,
                onProjectionResult: options?.onProjectionResult
            })
        }

        return AnalyticGeometry.projectToSurface(surface, point)
    }

    /**
     * Resolves the independent point-to-surface projection fallback on an extrusion.
     * Each seeded visit first tries Newton refinement. Only the subsequent global search
     * depends solely on the surface, target and precision. Compare all three before reusing
     * a result and disable reuse if diagnostics expose the geometry.
     * @param {object} source Original extrusion in document units, used to identify private STEP ownership.
     * @param {object} working Transferred extrusion with its working direction and basis curve.
     * @param {number[]} point Evaluated 3D curve target in working units.
     * @param {number|undefined} precision Working tolerance, defaulting to linear tolerance for missing or invalid values.
     * @returns {number[]|null} Independent working UV pair, or null if the global projection fails.
     */
    static #projectPointOnExtrusion(source, working, point, precision) {
        if (working.basisCurve.type !== 'bspline_curve') {
            return projectPointOnAnalyticExtrusion(working, point, precision)?.uv ?? null
        }
        const tolerance = Number.isFinite(precision) && precision > 0 ? precision : 1e-7
        return resolveUnseededProjection(
            registerProjectionSurface(source, working),
            point,
            tolerance,
            () => projectPointOnAnalyticExtrusion(working, point, tolerance)?.uv ?? null
        )
    }

    /**
     * Extrapolates the next projected-curve hint from the last accepted UV pair.
     *
     * After each accepted interior sample, use `2 * current - previous` to seed
     * the next projection on the same local branch.
     *
     * @param {number[]|null} previousAcceptedUv Previously accepted UV sample.
     * @param {number[]|null} currentAcceptedUv Current accepted UV sample.
     * @returns {number[]|null} Extrapolated next hint or the current sample when no previous sample exists.
     * @internal
     */
    static projectContinuationUv(previousAcceptedUv, currentAcceptedUv) {
        if (!Array.isArray(currentAcceptedUv) || currentAcceptedUv.length < 2) {
            return null
        }

        if (!Array.isArray(previousAcceptedUv) || previousAcceptedUv.length < 2) {
            return currentAcceptedUv.slice()
        }

        return [currentAcceptedUv[0] * 2 - previousAcceptedUv[0], currentAcceptedUv[1] * 2 - previousAcceptedUv[1]]
    }

    /**
     * Evaluates the projected derivative at one UV sample on a linear extrusion.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting linear-extrusion surface descriptor.
     * @param {number} parameter Source-curve parameter.
     * @param {number[]} uv Face-local UV coordinates.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Lifted derivative state.
     * @internal
     */
    static evaluateImplicitDerivativeStateAtUv(curve, surface, parameter, uv) {
        const curveState = SurfaceDerivatives.evaluateSupportingCurve(curve, parameter)
        const surfaceState = SurfaceDerivatives.evaluateSurface(surface, uv, 3)
        const curvePoint = curveState.point
        const firstCurveDerivative = curveState.tangent
        const secondCurveDerivative = curveState.secondDerivative
        const surfacePoint = surfaceState.point
        const firstU = surfaceState.firstU
        const firstV = surfaceState.firstV
        const secondU = surfaceState.secondU
        const secondV = surfaceState.secondV
        const secondUV = surfaceState.secondUV
        const thirdU = surfaceState.thirdU ?? [0, 0, 0]
        const thirdV = surfaceState.thirdV ?? [0, 0, 0]
        const thirdUUV = surfaceState.thirdUUV ?? [0, 0, 0]
        const thirdUVV = surfaceState.thirdUVV ?? [0, 0, 0]
        const ortho = ProjectionGeometry.subtractVectors(surfacePoint, curvePoint)
        const dEdt = [-ProjectionGeometry.dotVector(firstCurveDerivative, firstU), -ProjectionGeometry.dotVector(firstCurveDerivative, firstV)]
        const dEdu = [ProjectionGeometry.dotVector(firstU, firstU) + ProjectionGeometry.dotVector(ortho, secondU), ProjectionGeometry.dotVector(firstU, firstV) + ProjectionGeometry.dotVector(ortho, secondUV)]
        const dEdv = [ProjectionGeometry.dotVector(firstV, firstU) + ProjectionGeometry.dotVector(ortho, secondUV), ProjectionGeometry.dotVector(firstV, firstV) + ProjectionGeometry.dotVector(ortho, secondV)]
        const firstUvDerivative = ProjectedCurveOnSurface.solve2x2(
            dEdu,
            dEdv,
            dEdt.map((value) => -value)
        )
        const d2Edt = [-ProjectionGeometry.dotVector(secondCurveDerivative, firstU), -ProjectionGeometry.dotVector(secondCurveDerivative, firstV)]
        const d2E1dtdX = [-ProjectionGeometry.dotVector(firstCurveDerivative, secondU), -ProjectionGeometry.dotVector(firstCurveDerivative, secondUV)]
        const d2E2dtdX = [-ProjectionGeometry.dotVector(firstCurveDerivative, secondUV), -ProjectionGeometry.dotVector(firstCurveDerivative, secondV)]
        const sourceAcceleration = [
            2 * (d2E1dtdX[0] * firstUvDerivative[0] + d2E1dtdX[1] * firstUvDerivative[1]),
            2 * (d2E2dtdX[0] * firstUvDerivative[0] + d2E2dtdX[1] * firstUvDerivative[1])
        ]
        const row11 = [
            3 * ProjectionGeometry.dotVector(firstU, secondU) + ProjectionGeometry.dotVector(ortho, thirdU),
            2 * ProjectionGeometry.dotVector(firstU, secondUV) + ProjectionGeometry.dotVector(firstV, secondU) + ProjectionGeometry.dotVector(ortho, thirdUUV)
        ]
        const row12 = [row11[1], ProjectionGeometry.dotVector(secondV, firstU) + 2 * ProjectionGeometry.dotVector(firstV, secondUV) + ProjectionGeometry.dotVector(ortho, thirdUVV)]
        const row21 = [
            ProjectionGeometry.dotVector(secondU, firstV) + 2 * ProjectionGeometry.dotVector(firstU, secondUV) + ProjectionGeometry.dotVector(ortho, thirdUUV),
            2 * ProjectionGeometry.dotVector(secondUV, firstV) + ProjectionGeometry.dotVector(firstU, secondV) + ProjectionGeometry.dotVector(ortho, thirdUVV)
        ]
        const row22 = [row21[1], 3 * ProjectionGeometry.dotVector(firstV, secondV) + ProjectionGeometry.dotVector(ortho, thirdV)]
        const quadraticAcceleration = [
            firstUvDerivative[0] * (row11[0] * firstUvDerivative[0] + row12[0] * firstUvDerivative[1]) +
                firstUvDerivative[1] * (row11[1] * firstUvDerivative[0] + row12[1] * firstUvDerivative[1]),
            firstUvDerivative[0] * (row21[0] * firstUvDerivative[0] + row22[0] * firstUvDerivative[1]) +
                firstUvDerivative[1] * (row21[1] * firstUvDerivative[0] + row22[1] * firstUvDerivative[1])
        ]
        const secondUvDerivative = ProjectedCurveOnSurface.solve2x2(dEdu, dEdv, [
            -(d2Edt[0] + sourceAcceleration[0] + quadraticAcceleration[0]),
            -(d2Edt[1] + sourceAcceleration[1] + quadraticAcceleration[1])
        ])

        return {
            point: surfacePoint,
            tangent: ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(firstU, firstUvDerivative[0]), ProjectionGeometry.scaleVector(firstV, firstUvDerivative[1])),
            secondDerivative: ProjectionGeometry.addVectors(
                ProjectionGeometry.scaleVector(secondU, firstUvDerivative[0] * firstUvDerivative[0]),
                ProjectionGeometry.scaleVector(firstU, secondUvDerivative[0]),
                ProjectionGeometry.scaleVector(secondUV, 2 * firstUvDerivative[0] * firstUvDerivative[1]),
                ProjectionGeometry.scaleVector(secondV, firstUvDerivative[1] * firstUvDerivative[1]),
                ProjectionGeometry.scaleVector(firstV, secondUvDerivative[1])
            )
        }
    }

    /**
     * Determines the next parameter step for adaptive projection.
     *
     * @param {{tangent: number[], secondDerivative: number[]}} state Adaptive projected walk state.
     * @param {number} minimumStep Minimum allowed parameter step.
     * @param {number} maximumStep Maximum allowed parameter step.
     * @returns {number} Adaptive continuation step.
     * @private
     */
    static #resolveWalkStep(state, minimumStep, maximumStep) {
        const firstMagnitude = Math.sqrt(ProjectionGeometry.dotVector(state?.tangent ?? [0, 0, 0], state?.tangent ?? [0, 0, 0]))
        const secondMagnitude = Math.sqrt(ProjectionGeometry.dotVector(state?.secondDerivative ?? [0, 0, 0], state?.secondDerivative ?? [0, 0, 0]))

        if (!Number.isFinite(firstMagnitude) || !Number.isFinite(secondMagnitude) || secondMagnitude <= 1e-12) {
            return maximumStep
        }

        return Math.min(maximumStep, Math.max(minimumStep, (0.1 * firstMagnitude) / secondMagnitude))
    }

    /**
     * Runs seeded surface projection on a transferred extrusion.
     * The gap limit is the working precision at a cached endpoint and the linear
     * tolerance plus 1000 times the previous gap at an interior sample. Both cases
     * prefer an equally close isoline projection, which can affect the last bit.
     * @param {object} surface Transferred extrusion.
     * @param {number[]} point Point on the transferred 3D curve.
     * @param {number[]} seed Previous projected UV in working units.
     * @param {number} precision Working tolerance for pcurve construction.
     * @param {number} [maxPrecision] Maximum accepted Newton gap.
     * @param {object[]|null} [debugSteps] Optional projection observations.
     * @returns {number[]|null} Accepted working UV, or null when a global projection is needed.
     */
    static #continueExtrusionProjection(surface, point, seed, precision, maxPrecision, debugSteps) {
        const splineBasis = surface.basisCurve.type === 'bspline_curve'
        const state = splineBasis ? {} : null
        const uv = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, point, seed, { precision, newtonResult: state, debugSteps })
        if (!uv || (!state?.checkIso && !(maxPrecision > 0))) {
            return uv
        }
        const projected = splineBasis ? evaluateBsplineExtrusionAdaptorPoint(surface, uv) : AnalyticGeometry.evaluateSurface(surface, uv).position
        const gap = Math.sqrt(PlanarGeometry.squaredDistance3D(point, projected))
        if (state?.checkIso || (maxPrecision > 0 && gap - maxPrecision > 1e-7)) {
            const iso = ExtrusionIsoProjection.refineFromIsoCurves(surface, point, uv, precision)
            if (gap >= iso.distance) {
                return iso.uv
            }
        }
        return uv
    }
}
