import { StraightPcurve } from './straight-pcurve.mjs'
import { BsplineBasis } from '../../../../brep/surfaces/bspline/evaluation/basis-evaluation.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { GeometryMath } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'
import { ProjectedCurveOnSurface } from './approximation.mjs'
import { ProjectionGeometry, SurfaceDerivatives } from './derivative-state.mjs'
import { resolvePcurveParameterBasis } from '../../pcurves/shared-parameters.mjs'

/** Identifies isoparametric projected curves and supplies sampling and tangent information. */
export class IsoPcurve {
    /**
     * Determines the number of samples for projecting a B-spline onto a surface.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`.
     * @param {object} surface Support surface descriptor for this operation.
     * @returns {number} Projected B-spline curve on surface sample count.
     */
    static resolveSampleCount(curve, surface) {
        const controlPointCount = curve?.controlPoints?.length ?? 0
        if (surface?.type === 'linear_extrusion') {
            return Math.max(384, Math.min(2048, controlPointCount * 128))
        }

        return Math.max(96, Math.min(256, controlPointCount * 24))
    }

    /**
     * Determines the approximation degree for a projected B-spline.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `degree`.
     * @param {object} surface Support surface descriptor for this operation.
     * @returns {number} Projected B-spline curve on surface approximation degree.
     */
    static resolveApproximationDegree(curve, surface) {
        const controlPointCount = curve?.controlPoints?.length ?? 0
        if (controlPointCount <= 1) {
            return 1
        }

        const sourceDegree = Math.max(Number(curve?.degree) || 1, 1)
        if (surface?.type === 'plane') {
            return Math.min(sourceDegree, controlPointCount - 1)
        }

        if (surface?.type === 'bspline_surface') {
            return Math.min(3, controlPointCount - 1)
        }

        return Math.max(1, Math.min(Math.max(sourceDegree, 5), controlPointCount - 1))
    }

    /**
     * Resolves endpoint UV tangency constraints for one projected pcurve approximation.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projected UV samples.
     * @returns {{startDerivative: number[]|null, endDerivative: number[]|null}} Endpoint UV tangents.
     */
    static resolveEndpointDerivatives(curve, surface, projectedSamples) {
        const [domainStart, domainEnd] = curve?.domain?.slice?.() ?? [0, 0]

        return {
            startDerivative: IsoPcurve.resolveUvDerivative(curve, surface, domainStart, projectedSamples),
            endDerivative: IsoPcurve.resolveUvDerivative(curve, surface, domainEnd, projectedSamples)
        }
    }

    /**
     * Resolves the projected UV derivative for one exact projected curve-on-surface probe.
     *
     * Use analytic first derivatives when available. Otherwise, evaluate a centered
     * difference at projected UV samples so that the derivative does not include
     * the error of an already approximated spline.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projected UV samples.
     * @returns {number[]|null} Projected UV derivative or `null`.
     */
    static resolveUvDerivative(curve, surface, parameter, projectedSamples) {
        const analyticDerivative = IsoPcurve.#resolveAnalyticUvDerivative(curve, surface, parameter)
        if (analyticDerivative) {
            return analyticDerivative
        }

        return IsoPcurve.#resolveFiniteDifferenceUvDerivative(curve, surface, parameter, projectedSamples)
    }

    /**
     * Computes the UV derivative from the analytic surface and curve tangents.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]|null} Analytic projected UV derivative or `null`.
     */
    static #resolveAnalyticUvDerivative(curve, surface, parameter) {
        if (!['plane', 'cylinder', 'cone', 'sphere', 'torus'].includes(surface?.type)) {
            return null
        }

        const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 1)
        const point = derivatives[0] ?? null
        const tangent = derivatives[1] ?? null
        if (!point || !tangent) {
            return null
        }

        const uv = AnalyticGeometry.projectToSurface(surface, point)
        const surfaceState = SurfaceDerivatives.evaluateSurface(surface, uv)
        const squaredFirstU = ProjectionGeometry.dotVector(surfaceState.firstU, surfaceState.firstU)
        const squaredFirstV = ProjectionGeometry.dotVector(surfaceState.firstV, surfaceState.firstV)
        if (squaredFirstU <= 1e-12 || squaredFirstV <= 1e-12) {
            return null
        }

        return [ProjectionGeometry.dotVector(tangent, surfaceState.firstU) / squaredFirstU, ProjectionGeometry.dotVector(tangent, surfaceState.firstV) / squaredFirstV]
    }

    /**
     * Resolves the projected UV derivative by centered finite differences on exact projected samples.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projected UV samples.
     * @returns {number[]|null} Finite-difference projected UV derivative or `null`.
     */
    static #resolveFiniteDifferenceUvDerivative(curve, surface, parameter, projectedSamples) {
        const [domainStart, domainEnd] = curve?.domain?.slice?.() ?? [parameter, parameter]
        const step = IsoPcurve.#resolveApproximationStep(curve, parameter, projectedSamples)
        if (!Number.isFinite(step) || step <= 1e-12) {
            return null
        }

        const lowerParameter = Math.max(domainStart, parameter - step)
        const upperParameter = Math.min(domainEnd, parameter + step)
        if (upperParameter - lowerParameter <= 1e-12) {
            return null
        }

        const evaluateProjectedUv =
            Array.isArray(projectedSamples) && projectedSamples.length >= 2
                ? (probeParameter) => ProjectedCurveOnSurface.interpolateSequenceUv(projectedSamples, surface, probeParameter)
                : (probeParameter) => AnalyticGeometry.projectToSurface(surface, BsplineCurve.evaluatePoint(curve, probeParameter))

        const [lowerUv, middleUv, upperUv] = PeriodicUv.unwrapCoordinates(
            [{ uv: evaluateProjectedUv(lowerParameter) }, { uv: evaluateProjectedUv(parameter) }, { uv: evaluateProjectedUv(upperParameter) }],
            ProjectionGeometry.resolvePeriodicAxes(surface)
        )

        if (parameter - lowerParameter <= 1e-12) {
            return [
                (upperUv[0] - middleUv[0]) / Math.max(upperParameter - parameter, 1e-12),
                (upperUv[1] - middleUv[1]) / Math.max(upperParameter - parameter, 1e-12)
            ]
        }
        if (upperParameter - parameter <= 1e-12) {
            return [
                (middleUv[0] - lowerUv[0]) / Math.max(parameter - lowerParameter, 1e-12),
                (middleUv[1] - lowerUv[1]) / Math.max(parameter - lowerParameter, 1e-12)
            ]
        }

        return [(upperUv[0] - lowerUv[0]) / (upperParameter - lowerParameter), (upperUv[1] - lowerUv[1]) / (upperParameter - lowerParameter)]
    }

    /**
     * Resolves a stable finite-difference step for one projected UV derivative probe.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projected UV samples.
     * @returns {number} Finite-difference step.
     */
    static #resolveApproximationStep(curve, parameter, projectedSamples) {
        const [domainStart, domainEnd] = curve?.domain?.slice?.() ?? [parameter, parameter]
        const domainLength = Math.max(domainEnd - domainStart, 1e-9)
        let lower = domainStart
        let upper = domainEnd

        for (const sample of projectedSamples ?? []) {
            const sampleParameter = Number(sample?.parameter)
            if (!Number.isFinite(sampleParameter)) {
                continue
            }
            if (sampleParameter < parameter - 1e-12) {
                lower = sampleParameter
            } else if (sampleParameter > parameter + 1e-12) {
                upper = sampleParameter
                break
            }
        }

        return Math.max(Math.min((upper - lower) * 0.5, domainLength * 0.02), domainLength * 1e-6, 1e-7)
    }
}

/** Fits and validates projected pcurves using sparse samples and endpoint constraints. */
export class ProjectedPcurveFit {
    /**
     * Fits one least-squares UV B-spline to the projected sample chain over the edge interval.
     *
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree Target B-spline degree.
     * @param {number[]} knotVector Approximation knot vector over the source parameter interval.
     * @param {{startDerivative?: number[]|null, endDerivative?: number[]|null}} [options] Optional endpoint tangency constraints.
     * @returns {number[][]} Fitted UV control points.
     */
    static fitUvs(samples, controlPointCount, degree, knotVector, options = {}) {
        const normalMatrix = Array.from({ length: controlPointCount }, () => Array(controlPointCount).fill(0))
        const rightHandSideU = Array(controlPointCount).fill(0)
        const rightHandSideV = Array(controlPointCount).fill(0)

        for (const sample of samples) {
            ProjectedPcurveFit.accumulateNormalEquation(
                normalMatrix,
                rightHandSideU,
                rightHandSideV,
                controlPointCount,
                degree,
                knotVector,
                sample.parameter,
                sample.uv,
                1
            )
        }

        const firstSample = samples[0]
        const lastSample = samples[samples.length - 1]
        ProjectedPcurveFit.accumulateNormalEquation(
            normalMatrix,
            rightHandSideU,
            rightHandSideV,
            controlPointCount,
            degree,
            knotVector,
            firstSample.parameter,
            firstSample.uv,
            1e6
        )
        ProjectedPcurveFit.accumulateNormalEquation(
            normalMatrix,
            rightHandSideU,
            rightHandSideV,
            controlPointCount,
            degree,
            knotVector,
            lastSample.parameter,
            lastSample.uv,
            1e6
        )
        if (Array.isArray(options?.startDerivative)) {
            ProjectedPcurveFit.accumulateDerivativeNormalEquation(
                normalMatrix,
                rightHandSideU,
                rightHandSideV,
                controlPointCount,
                degree,
                knotVector,
                firstSample.parameter,
                options.startDerivative,
                1e4
            )
        }
        if (Array.isArray(options?.endDerivative)) {
            ProjectedPcurveFit.accumulateDerivativeNormalEquation(
                normalMatrix,
                rightHandSideU,
                rightHandSideV,
                controlPointCount,
                degree,
                knotVector,
                lastSample.parameter,
                options.endDerivative,
                1e4
            )
        }

        const [controlUs, controlVs] = ProjectedPcurveFit.solveLinearSystems(normalMatrix, [rightHandSideU, rightHandSideV])

        return controlUs.map((u, controlPointIndex) => [u, controlVs[controlPointIndex]])
    }

    /**
     * Accumulates one weighted projected-curve fitting sample into the normal equations.
     *
     * @param {number[][]} normalMatrix Normal-equation matrix updated in place.
     * @param {number[]} rightHandSideU U right-hand side updated in place.
     * @param {number[]} rightHandSideV V right-hand side updated in place.
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree Target B-spline degree.
     * @param {number[]} knotVector Approximation knot vector.
     * @param {number} parameter Sample parameter.
     * @param {number[]} uv Projected UV sample.
     * @param {number} weight Sample weight.
     * @returns {void}
     */
    static accumulateNormalEquation(
        normalMatrix,
        rightHandSideU,
        rightHandSideV,
        controlPointCount,
        degree,
        knotVector,
        parameter,
        uv,
        weight
    ) {
        const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
        const basis = BsplineBasis.evaluateBasisFunctions(knotVector, span, parameter, degree)
        const firstControlIndex = span - degree

        for (let localRowIndex = 0; localRowIndex <= degree; localRowIndex += 1) {
            const rowIndex = firstControlIndex + localRowIndex
            const rowValue = basis[localRowIndex]
            rightHandSideU[rowIndex] += weight * rowValue * uv[0]
            rightHandSideV[rowIndex] += weight * rowValue * uv[1]
            const matrixRow = normalMatrix[rowIndex]
            for (let localColumnIndex = 0; localColumnIndex <= degree; localColumnIndex += 1) {
                const columnIndex = firstControlIndex + localColumnIndex
                matrixRow[columnIndex] += weight * rowValue * basis[localColumnIndex]
            }
        }
    }

    /**
     * Accumulates one weighted derivative constraint into the projected-curve normal equations.
     *
     * Anchor both endpoint derivatives to preserve tangency at the trim boundaries.
     * This constrains the fit near the first and last tessellation samples.
     *
     * @param {number[][]} normalMatrix Normal-equation matrix updated in place.
     * @param {number[]} rightHandSideU U right-hand side updated in place.
     * @param {number[]} rightHandSideV V right-hand side updated in place.
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree Target B-spline degree.
     * @param {number[]} knotVector Approximation knot vector.
     * @param {number} parameter Sample parameter.
     * @param {number[]} derivative Target projected UV derivative.
     * @param {number} weight Constraint weight.
     * @returns {void}
     */
    static accumulateDerivativeNormalEquation(
        normalMatrix,
        rightHandSideU,
        rightHandSideV,
        controlPointCount,
        degree,
        knotVector,
        parameter,
        derivative,
        weight
    ) {
        const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
        const basisDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, 1)
        const derivativeBasis = basisDerivatives[1]
        const firstControlIndex = span - degree
        const derivativeU = derivative?.[0] ?? 0
        const derivativeV = derivative?.[1] ?? 0

        for (let localRowIndex = 0; localRowIndex <= degree; localRowIndex += 1) {
            const rowIndex = firstControlIndex + localRowIndex
            const rowValue = derivativeBasis?.[localRowIndex] ?? 0
            rightHandSideU[rowIndex] += weight * rowValue * derivativeU
            rightHandSideV[rowIndex] += weight * rowValue * derivativeV
            const matrixRow = normalMatrix[rowIndex]
            for (let localColumnIndex = 0; localColumnIndex <= degree; localColumnIndex += 1) {
                const columnIndex = firstControlIndex + localColumnIndex
                matrixRow[columnIndex] += weight * rowValue * (derivativeBasis?.[localColumnIndex] ?? 0)
            }
        }
    }

    /**
     * Builds one B-spline basis row for the given interpolation parameter.
     *
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree B-spline degree.
     * @param {number[]} knotVector Full knot vector.
     * @param {number} parameter Evaluation parameter.
     * @returns {number[]} Basis row.
     */
    static buildBasisRow(controlPointCount, degree, knotVector, parameter) {
        const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
        const basis = BsplineBasis.evaluateBasisFunctions(knotVector, span, parameter, degree)
        const row = Array(controlPointCount).fill(0)

        for (let localIndex = 0; localIndex <= degree; localIndex += 1) {
            row[span - degree + localIndex] = basis[localIndex]
        }

        return row
    }

    /**
     * Builds one B-spline first-derivative basis row for the given interpolation parameter.
     *
     * @param {number} controlPointCount Target control-point count.
     * @param {number} degree B-spline degree.
     * @param {number[]} knotVector Full knot vector.
     * @param {number} parameter Evaluation parameter.
     * @returns {number[]} First-derivative basis row.
     */
    static buildDerivativeBasisRow(controlPointCount, degree, knotVector, parameter) {
        const span = GeometryMath.findBsplineSpan(knotVector, controlPointCount - 1, degree, parameter)
        const basisDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, 1)
        const derivativeRow = Array(controlPointCount).fill(0)

        for (let localIndex = 0; localIndex <= degree; localIndex += 1) {
            derivativeRow[span - degree + localIndex] = basisDerivatives[1]?.[localIndex] ?? 0
        }

        return derivativeRow
    }

    /**
     * Solves one dense projected-curve normal equation with Gaussian elimination.
     *
     * @param {number[][]} matrix Normal-equation matrix.
     * @param {number[]} rightHandSide Right-hand side vector.
     * @returns {number[]} Solved control-point component values.
     */
    static solveLinearSystem(matrix, rightHandSide) {
        return ProjectedPcurveFit.solveLinearSystems(matrix, [rightHandSide])[0]
    }

    /**
     * Solves multiple projected-curve systems that share one coefficient matrix.
     *
     * Pivot selection and matrix elimination are independent of the right-hand side. Applying the same
     * row operations to every component retains the scalar solve arithmetic while avoiding duplicate
     * factorization for U and V control coordinates.
     *
     * @param {number[][]} matrix Shared normal-equation matrix.
     * @param {number[][]} rightHandSides Right-hand side vectors.
     * @returns {number[][]} Solved control-point component vectors.
     */
    static solveLinearSystems(matrix, rightHandSides) {
        const coefficientMatrix = matrix
        const solutions = ProjectedPcurveFit.#solveLinearSystemsOnce(
            coefficientMatrix.map((row) => row.slice()),
            rightHandSides.map((rightHandSide) => rightHandSide.slice())
        )
        const refinableSystems = solutions.map((solution) => !solution.some((value) => !Number.isFinite(value)))

        // One or two steps of iterative refinement reduce the residual left by
        // dense elimination without changing the solver interface.
        for (let iteration = 0; iteration < 2; iteration += 1) {
            const activeSystemIndexes = []
            const activeResiduals = []
            for (let systemIndex = 0; systemIndex < solutions.length; systemIndex += 1) {
                if (!refinableSystems[systemIndex]) {
                    continue
                }
                const residual = ProjectedPcurveFit.#resolveLinearResidual(
                    coefficientMatrix,
                    rightHandSides[systemIndex],
                    solutions[systemIndex]
                )
                const maximumResidual = Math.max(...residual.map((value) => Math.abs(value)), 0)
                if (!Number.isFinite(maximumResidual) || maximumResidual <= 1e-12) {
                    refinableSystems[systemIndex] = false
                    continue
                }
                activeSystemIndexes.push(systemIndex)
                activeResiduals.push(residual)
            }
            if (activeSystemIndexes.length === 0) {
                break
            }

            const corrections = ProjectedPcurveFit.#solveLinearSystemsOnce(
                coefficientMatrix.map((row) => row.slice()),
                activeResiduals
            )
            for (let activeIndex = 0; activeIndex < activeSystemIndexes.length; activeIndex += 1) {
                const systemIndex = activeSystemIndexes[activeIndex]
                const correction = corrections[activeIndex]
                if (correction.some((value) => !Number.isFinite(value))) {
                    refinableSystems[systemIndex] = false
                    continue
                }
                solutions[systemIndex] = solutions[systemIndex].map((value, index) => value + correction[index])
            }
        }

        return solutions
    }

    /**
     * Resolves the linear residual for one projected pcurve solve.
     *
     * @param {number[][]} matrix Coefficient matrix.
     * @param {number[]} rightHandSide Right-hand side vector.
     * @param {number[]} solution Current solved vector.
     * @returns {number[]} Residual vector `b - A * x`.
     * @private
     */
    static #resolveLinearResidual(matrix, rightHandSide, solution) {
        return matrix.map((row, rowIndex) => {
            let value = rightHandSide[rowIndex]
            for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
                value -= row[columnIndex] * solution[columnIndex]
            }
            return value
        })
    }

    /**
     * Solves multiple right-hand sides through one in-place coefficient elimination.
     *
     * @param {number[][]} matrix Owned mutable coefficient matrix.
     * @param {number[][]} rightHandSides Owned mutable right-hand side vectors.
     * @returns {number[][]} Mutated solved vectors.
     * @private
     */
    static #solveLinearSystemsOnce(matrix, rightHandSides) {
        const dimension = matrix.length

        for (let pivotColumn = 0; pivotColumn < dimension; pivotColumn += 1) {
            let pivotRow = pivotColumn
            for (let rowIndex = pivotColumn + 1; rowIndex < dimension; rowIndex += 1) {
                if (Math.abs(matrix[rowIndex][pivotColumn]) > Math.abs(matrix[pivotRow][pivotColumn])) {
                    pivotRow = rowIndex
                }
            }

            if (Math.abs(matrix[pivotRow][pivotColumn]) < 1e-12) {
                continue
            }

            if (pivotRow !== pivotColumn) {
                const swappedRow = matrix[pivotColumn]
                matrix[pivotColumn] = matrix[pivotRow]
                matrix[pivotRow] = swappedRow
                for (let systemIndex = 0; systemIndex < rightHandSides.length; systemIndex += 1) {
                    const swappedValue = rightHandSides[systemIndex][pivotColumn]
                    rightHandSides[systemIndex][pivotColumn] = rightHandSides[systemIndex][pivotRow]
                    rightHandSides[systemIndex][pivotRow] = swappedValue
                }
            }

            const pivot = matrix[pivotColumn][pivotColumn]
            for (let columnIndex = pivotColumn; columnIndex < dimension; columnIndex += 1) {
                matrix[pivotColumn][columnIndex] /= pivot
            }
            for (let systemIndex = 0; systemIndex < rightHandSides.length; systemIndex += 1) {
                rightHandSides[systemIndex][pivotColumn] /= pivot
            }

            for (let rowIndex = 0; rowIndex < dimension; rowIndex += 1) {
                if (rowIndex === pivotColumn) {
                    continue
                }

                const factor = matrix[rowIndex][pivotColumn]
                if (Math.abs(factor) < 1e-12) {
                    continue
                }

                for (let columnIndex = pivotColumn; columnIndex < dimension; columnIndex += 1) {
                    matrix[rowIndex][columnIndex] -= factor * matrix[pivotColumn][columnIndex]
                }
                for (let systemIndex = 0; systemIndex < rightHandSides.length; systemIndex += 1) {
                    rightHandSides[systemIndex][rowIndex] -= factor * rightHandSides[systemIndex][pivotColumn]
                }
            }
        }

        return rightHandSides
    }
}

/** Evaluates fitted pcurves and locates their continuity intervals. */
export class ProjectedPcurveEvaluation {
    /**
     * Evaluates one projected face-local B-spline UV at the given parameter.
     *
     * @param {object} pcurve Projected B-spline UV curve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} Face-local UV coordinates.
     */
    static evaluateUv(pcurve, parameter) {
        parameter *= pcurve?.parameterUnitScale ?? 1
        pcurve = resolvePcurveParameterBasis(pcurve)
        if (pcurve?.type === 'line') {
            return StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
        }
        if (pcurve?.workingUnitPcurve && pcurve.parameterScaleFactor) {
            const uv = BsplineCurve.evaluateAdaptorPoint(pcurve.workingUnitPcurve, parameter, pcurve.workingUnitPcurve.domain)
            return WorkingUv.create(
                uv[0] / pcurve.parameterScaleFactor[0],
                uv[1] / pcurve.parameterScaleFactor[1],
                uv[0],
                uv[1],
                pcurve.parameterScaleFactor[0],
                pcurve.parameterScaleFactor[1]
            )
        }
        // Evaluate the curve locally at the endpoints and use the cached
        // span polynomial for interior points.
        return BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, pcurve.domain).slice(0, 2)
    }

    /**
     * Evaluates the stored 2D B-spline directly at the requested parameter.
     *
     * The 2D deflection splitter receives the stored 2D curve directly rather than its
     * adaptor, so its endpoint UV probes intentionally bypass the adaptor polynomial cache.
     *
     * @param {object} pcurve Projected B-spline pcurve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {boolean} [retainWorkingUv=true] Keep transferred coordinate provenance for mesh and projection consumers.
     * @returns {number[]} Face-local UV coordinates.
     */
    static evaluateParameters(pcurve, parameter, retainWorkingUv = true) {
        parameter *= pcurve?.parameterUnitScale ?? 1
        pcurve = resolvePcurveParameterBasis(pcurve)
        if (pcurve?.type === 'line') {
            return StraightPcurve.evaluateSurfaceCurve(pcurve, parameter, retainWorkingUv)
        }
        if (pcurve?.workingUnitPcurve && pcurve.parameterScaleFactor) {
            const uv = BsplineCurve.evaluateParametricPosition(pcurve.workingUnitPcurve, parameter)
            if (retainWorkingUv === false) {
                return [uv[0] / pcurve.parameterScaleFactor[0], uv[1] / pcurve.parameterScaleFactor[1]]
            }
            return WorkingUv.create(
                uv[0] / pcurve.parameterScaleFactor[0],
                uv[1] / pcurve.parameterScaleFactor[1],
                uv[0],
                uv[1],
                pcurve.parameterScaleFactor[0],
                pcurve.parameterScaleFactor[1]
            )
        }
        return BsplineCurve.evaluateParametricPosition(pcurve, parameter).slice(0, 2)
    }

    /**
     * Evaluates one projected face-local B-spline back onto the hosting surface.
     *
     * @param {object} pcurve Projected B-spline UV curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} Lifted 3D point on the hosting surface.
     */
    static evaluatePoint(pcurve, surface, parameter) {
        return AnalyticGeometry.evaluateSurface(surface, ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)).position
    }

    /**
     * Evaluates exact lifted first and second derivatives for one projected face-local B-spline.
     *
     * @param {object} pcurve Projected B-spline UV curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Lifted derivative state.
     */
    static evaluateDerivativeState(pcurve, surface, parameter) {
        const derivatives =
            pcurve?.type === 'line'
                ? [StraightPcurve.evaluateSurfaceCurve(pcurve, parameter), pcurve.direction, [0, 0, 0]]
                : BsplineCurve.evaluateDerivatives(pcurve, parameter, 2)
        const uv = derivatives[0]?.slice(0, 2) ?? [0, 0]
        const firstUvDerivative = derivatives[1]?.slice(0, 2) ?? [0, 0]
        const secondUvDerivative = derivatives[2]?.slice(0, 2) ?? [0, 0]
        const surfaceState = SurfaceDerivatives.evaluateSurface(surface, uv)

        return {
            point: surfaceState.point,
            tangent: ProjectionGeometry.addVectors(ProjectionGeometry.scaleVector(surfaceState.firstU, firstUvDerivative[0]), ProjectionGeometry.scaleVector(surfaceState.firstV, firstUvDerivative[1])),
            secondDerivative: ProjectionGeometry.addVectors(
                ProjectionGeometry.scaleVector(surfaceState.firstU, secondUvDerivative[0]),
                ProjectionGeometry.scaleVector(surfaceState.firstV, secondUvDerivative[1]),
                ProjectionGeometry.scaleVector(surfaceState.secondU, firstUvDerivative[0] * firstUvDerivative[0]),
                ProjectionGeometry.scaleVector(surfaceState.secondUV, 2 * firstUvDerivative[0] * firstUvDerivative[1]),
                ProjectionGeometry.scaleVector(surfaceState.secondV, firstUvDerivative[1] * firstUvDerivative[1])
            )
        }
    }

    /**
     * Determines the continuity intervals of one curve lifted onto its supporting surface.
     *
     * @param {object} pcurve Projected face-local UV curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} startParameter Interval start parameter.
     * @param {number} endParameter Interval end parameter.
     * @returns {number[]} Sorted continuity intervals.
     */
    static resolveContinuityIntervals(pcurve, surface, startParameter, endParameter) {
        const lower = Math.min(startParameter, endParameter)
        const upper = Math.max(startParameter, endParameter)
        const parameters = [lower, upper, ...ProjectionGeometry.resolveCurveIntervals(pcurve, lower, upper)]
        const { uTargets, vTargets } = ProjectionGeometry.resolveSurfaceTargets(surface)

        for (const target of uTargets) {
            ProjectionGeometry.appendCoordinateRoots(parameters, pcurve, 0, target, lower, upper)
        }
        for (const target of vTargets) {
            ProjectionGeometry.appendCoordinateRoots(parameters, pcurve, 1, target, lower, upper)
        }

        return ProjectionGeometry.dedupeSortedParameters(parameters)
    }
}
