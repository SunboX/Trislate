import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { RailCurveDerivatives } from './curve-derivative-state.mjs'
import { evaluateEllipseDerivatives } from '../../../../brep/surfaces/analytic/conics/ellipse-derivatives.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

/** Evaluates tangential deflection inputs in working coordinates. */
export class WorkingTangentialCurve {
    /**
     * Builds the transferred, placed 3D curve adaptor used by edge tessellation.
     *
     * The solver scales the stored STEP poles before building its derivative cache, evaluates curve points
     * in those working coordinates, and only then applies the edge location. Keeping all three
     * operations in the same order prevents unit-invariant predicates from drifting by a few ulps.
     *
     * @param {object} curve B-spline curve descriptor in document units.
     * @param {{lengthUnitScale?: number, supportTransform?: number[][], workingSurfaceTransform?: number[][]}|null} settings Meshing and placement settings.
     * @param {number[]|null} [adaptorBounds=null] Retained topological edge interval.
     * @returns {{coordinatesInWorkingUnits: boolean, derivativesInWorkingUnits: boolean, evaluatePoint: (parameter: number) => number[], evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}}|null} Working evaluator, or `null` for an unchanged local curve.
     */
    static buildOrderedEvaluation(curve, settings, adaptorBounds = null) {
        if (curve?.type !== 'bspline_curve' || !Array.isArray(curve.controlPoints)) {
            return null
        }

        const workingScale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, workingScale)
        const workingTransform = WorkingTangentialCurve.resolveTransform(
            settings?.supportTransform,
            workingScale,
            settings?.workingSurfaceTransform
        )
        if (workingCurve === curve && !workingTransform && !adaptorBounds) {
            return null
        }

        /**
         * Computes transform working point for working tangential curve evaluation.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number[]} Point components after applying the working-coordinate transform.
         */
        const transformWorkingPoint = (point) => (workingTransform ? AffineTransform.point(point, workingTransform) : point)
        /**
         * Computes transform working vector for working tangential curve evaluation.
         * @param {number[]} vector Direction or displacement components used by the computation.
         * @returns {number[]} Transformed vector components in working coordinates.
         */
        const transformWorkingVector = (vector) =>
            workingTransform ? WorkingTangentialCurve.#multiplyTangentialDeflectionMatrixVector(workingTransform, vector) : vector
        return {
            coordinatesInWorkingUnits: true,
            derivativesInWorkingUnits: true,
            /**
             * Evaluates point.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                // Evaluate the curve locally at the retained trim endpoints.
                // Brent constructs its chord from those values, independently of second derivative.
                return transformWorkingPoint(BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, adaptorBounds))
            },
            /**
             * Evaluates derivative state.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: unknown, tangent: unknown, secondDerivative: unknown }} Derivative state.
             */
            evaluateDerivativeState(parameter) {
                const state = RailCurveDerivatives.evaluateBsplineCurveDerivativeState(workingCurve, parameter, { adaptorBounds })
                return {
                    point: transformWorkingPoint(state.point),
                    tangent: transformWorkingVector(state.tangent),
                    secondDerivative: transformWorkingVector(state.secondDerivative)
                }
            }
        }
    }

    /**
     * Builds the derivative adapter for tangential-deflection ellipse sampling.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], majorRadius: number, minorRadius: number}} ellipse
     * Analytic ellipse in document units.
     * @returns {{evaluatePoint: (parameter: number) => number[],
     * evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]},
     * resolveContinuityIntervals: (first: number, last: number) => number[]}} Local evaluator with one continuous interval.
     */
    static buildLocalEllipseEvaluation(ellipse) {
        return {
            /**
             * Evaluates point.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint: (parameter) => AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter),
            /**
             * Evaluates the ellipse and its first two derivatives in the local frame. As in the placed adaptor, use
             * the linked libm values for both derivatives. One ULP can change curve parameter step estimation
             * and every later parameter of the shared polygon.
             * @param {number} parameter Angular parameter in radians.
             * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Local position and first two derivatives.
             */
            evaluateDerivativeState(parameter) {
                const [point, tangent, secondDerivative] = evaluateEllipseDerivatives(ellipse, parameter)
                return { point, tangent, secondDerivative }
            },
            /**
             * Resolves continuity intervals.
             * @param {number} firstParameter First parameter in the requested interval.
             * @param {number} lastParameter Last parameter in the requested interval.
             * @returns {number[]} Continuity intervals.
             */
            resolveContinuityIntervals: (firstParameter, lastParameter) => [
                Math.min(firstParameter, lastParameter),
                Math.max(firstParameter, lastParameter)
            ]
        }
    }

    /**
     * Builds the transferred, placed analytic ellipse adaptor used by edge tessellation.
     *
     * STEP transfer scales the ellipse center and radii before the curve adaptor
     * evaluates the conic. Applying that scale to an already evaluated point is algebraically equal,
     * but it changes the arithmetic ordering used by the final tangential-deflection refinement.
     *
     * @param {object} ellipse Ellipse descriptor in document units.
     * @param {{lengthUnitScale?: number, supportTransform?: number[][], workingSurfaceTransform?: number[][]}|null} settings Meshing and placement settings.
     * @returns {{coordinatesInWorkingUnits: boolean, derivativesInWorkingUnits: boolean, evaluatePoint: (parameter: number) => number[], evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}}|null} Working evaluator, or `null` for unchanged local coordinates.
     */
    static buildEllipseEvaluation(ellipse, settings) {
        if (ellipse?.type !== 'ellipse' || !Array.isArray(ellipse.origin)) {
            return null
        }

        const workingScale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const workingTransform = WorkingTangentialCurve.resolveTransform(
            settings?.supportTransform,
            workingScale,
            settings?.workingSurfaceTransform
        )
        if (workingScale === 1 && !workingTransform) {
            return null
        }

        const workingEllipse = {
            ...ellipse,
            origin: ellipse.origin.map((component) => component * workingScale),
            majorRadius: ellipse.majorRadius * workingScale,
            minorRadius: ellipse.minorRadius * workingScale
        }
        /**
         * Computes transform working point for working tangential curve evaluation.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number[]} Point components after applying the working-coordinate transform.
         */
        const transformWorkingPoint = (point) => (workingTransform ? AffineTransform.point(point, workingTransform) : point)
        /**
         * Computes transform working vector for working tangential curve evaluation.
         * @param {number[]} vector Direction or displacement components used by the computation.
         * @returns {number[]} Transformed vector components in working coordinates.
         */
        const transformWorkingVector = (vector) =>
            workingTransform ? WorkingTangentialCurve.#multiplyTangentialDeflectionMatrixVector(workingTransform, vector) : vector
        return {
            coordinatesInWorkingUnits: true,
            derivativesInWorkingUnits: true,
            /**
             * Evaluates point.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return transformWorkingPoint(AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
            },
            /**
             * Evaluates derivative state.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: unknown, tangent: unknown, secondDerivative: unknown }} Derivative state.
             */
            evaluateDerivativeState(parameter) {
                // Second-order ellipse evaluation uses the same linked libm sine/cosine as point evaluation.
                // Host trig can change a derivative by one ULP and move the very
                // first curve sampling step, despite an identical working deflection.
                const [, tangent, secondDerivative] = evaluateEllipseDerivatives(workingEllipse, parameter)
                return {
                    point: transformWorkingPoint(AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter)),
                    tangent: transformWorkingVector(tangent),
                    secondDerivative: transformWorkingVector(secondDerivative)
                }
            }
        }
    }

    /**
     * Rebuilds one B-spline curve on the transferred working-coordinate lattice.
     *
     * STEP transfer scales the stored poles before tangential deflection sampling performs its final
     * chord-distance optimization. Scaling an already evaluated point is algebraically equivalent but
     * not floating-point equivalent, so the JS replay scales the poles before evaluation in the same order.
     *
     * @param {object} curve B-spline curve descriptor in document units.
     * @param {number} workingScale Source-to-working-coordinate scale.
     * @returns {object} Curve descriptor evaluated in working units.
     * @internal
     */
    static buildOrderedCurve(curve, workingScale) {
        // 3D curve reconstruction creates healed curves directly on this working lattice.
        // Recovering it from the public poles introduces a divide/multiply round trip
        // that changes interval refinement. Reuse only the matching unit context.
        if (curve?.workingUnitCurve && curve.workingCurveScale === workingScale) {
            return curve.workingUnitCurve
        }
        if (!curve || workingScale === 1 || !Array.isArray(curve.controlPoints)) {
            return curve
        }

        return {
            ...curve,
            controlPoints: curve.controlPoints.map((controlPoint) => controlPoint.map((component) => component * workingScale))
        }
    }

    /**
     * Builds the placed curve evaluator used by the final interval-refinement pass.
     *
     * STEP transfer scales representation-local curve poles first. The curve adaptor then evaluates
     * that local B-spline cache and applies its shape placement to the resulting point. Transforming
     * the poles before cache evaluation is algebraically equivalent but can move an interior sample by
     * one ULP, which is enough to move a shallow Brent maximum. Preserve the operation order.
     *
     * @param {object} curve B-spline curve descriptor in working units.
     * @param {number[][]|null|undefined} supportTransform Geometry-to-occurrence transform in document units.
     * @param {number} workingScale Source-to-working-coordinate scale.
     * @param {number[][]|null|undefined} workingSurfaceTransform Geometry-to-occurrence transform already expressed in working units.
     * @returns {{evaluatePoint: (parameter: number) => number[]}|null} Placed working evaluator or `null` without a transform.
     * @internal
     */
    static buildPlacedEvaluation(
        curve,
        supportTransform,
        workingScale,
        workingSurfaceTransform = null
    ) {
        const workingTransform = WorkingTangentialCurve.resolveTransform(
            supportTransform,
            workingScale,
            workingSurfaceTransform
        )
        if (!workingTransform) {
            return null
        }

        return {
            /**
             * Evaluates point.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return AffineTransform.point(BsplineCurve.evaluatePoint(curve, parameter), workingTransform)
            }
        }
    }

    /**
     * Resolves the affine transform for a curve already expressed in working units.
     *
     * @param {number[][]|null|undefined} supportTransform Geometry-to-occurrence transform in document units.
     * @param {number} workingScale Source-to-working-coordinate scale.
     * @param {number[][]|null|undefined} workingSurfaceTransform Geometry-to-occurrence transform in working units.
     * @returns {number[][]|null} Working affine transform or `null` for local coordinates.
     * @internal
     */
    static resolveTransform(
        supportTransform,
        workingScale,
        workingSurfaceTransform = null
    ) {
        if (WorkingTangentialCurve.#isTangentialDeflectionTransformMatrix(workingSurfaceTransform)) {
            return workingSurfaceTransform.map((row) => row.slice())
        }
        if (!WorkingTangentialCurve.#isTangentialDeflectionTransformMatrix(supportTransform)) {
            return null
        }

        const workingTransform = supportTransform.map((row) => row.slice())
        const rotation = workingTransform.slice(0, 3).map((row) => row.slice(0, 3))
        const inverseRotation = [
            [rotation[0][0], rotation[1][0], rotation[2][0]],
            [rotation[0][1], rotation[1][1], rotation[2][1]],
            [rotation[0][2], rotation[1][2], rotation[2][2]]
        ]
        const scaledTranslation = [
            workingTransform[0][3] * workingScale,
            workingTransform[1][3] * workingScale,
            workingTransform[2][3] * workingScale
        ]
        const inverseTranslation = WorkingTangentialCurve.#multiplyTangentialDeflectionMatrixVector(inverseRotation, scaledTranslation).map((value) => -value)
        const computedTranslation = WorkingTangentialCurve.#multiplyTangentialDeflectionMatrixVector(rotation, inverseTranslation).map((value) => -value)
        workingTransform[0][3] = computedTranslation[0]
        workingTransform[1][3] = computedTranslation[1]
        workingTransform[2][3] = computedTranslation[2]
        return workingTransform
    }

    /**
     * Multiplies a 3×3 matrix by a vector in coordinate order.
     *
     * @param {number[][]} matrix Finite 3x3 matrix.
     * @param {number[]} vector Finite 3D vector.
     * @returns {number[]} Matrix-vector product.
     * @private
     */
    static #multiplyTangentialDeflectionMatrixVector(matrix, vector) {
        return [
            matrix[0][0] * vector[0] + matrix[0][1] * vector[1] + matrix[0][2] * vector[2],
            matrix[1][0] * vector[0] + matrix[1][1] * vector[1] + matrix[1][2] * vector[2],
            matrix[2][0] * vector[0] + matrix[2][1] * vector[1] + matrix[2][2] * vector[2]
        ]
    }

    /**
     * Reports whether a value is a finite affine transform matrix.
     *
     * @param {unknown} matrix Candidate transform.
     * @returns {boolean} `true` for a finite 4x4 matrix.
     * @private
     */
    static #isTangentialDeflectionTransformMatrix(matrix) {
        return (
            Array.isArray(matrix) &&
            matrix.length === 4 &&
            matrix.every((row) => Array.isArray(row) && row.length === 4 && row.every((value) => Number.isFinite(value)))
        )
    }
}
