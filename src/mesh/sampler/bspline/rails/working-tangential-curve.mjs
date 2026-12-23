import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { RailCurveDerivatives } from './curve-derivative-state.mjs'
import { evaluateEllipseDerivatives } from '../../../../brep/surfaces/analytic/conics.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'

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

/**
 * Retains the parameters tangential deflection sampling selects for one transferred 3D curve.
 *
 * Edge tessellator selection discretizes a physical edge once and hands the same
 * parameters to every incident face. The sampler reaches that walk again for each owner, for the
 * Mesh repair and for seam replays. The walk reads only the curve descriptor and the numbers its
 * caller lists, so equal numbers on one unobserved descriptor select equal parameters.
 */
export class RetainedEdgeDiscretization {
    /** Numbers one discretization reads besides the curve descriptor and its placement. */
    static #INPUT_COUNT = 9

    /**
     * Looks up or runs one discretization of a placed edge curve.
     *
     * Entries belong to the current placement: shape placement distinguishes occurrences, and one
     * occurrence is finished before the next one starts, so another placement starts a new record.
     *
     * @param {object} curve B-spline or ellipse descriptor owned by the STEP transfer.
     * @param {number[]} inputs Every number the walk reads besides the descriptor and placement, in this order:
     * first and last parameters of the walk, source length scale, curvature deflection, minimum segment length,
     * angular deflection, parametric tolerance, minimum point count, and 1 or 0 for the interval refinement.
     * @param {{lengthUnitScale?: number, supportTransform?: number[][], workingSurfaceTransform?: number[][]}|null|undefined} settings
     * Placement of the edge.
     * @param {function(): number[]} walk Uncached walk that returns a new array in walk order.
     * @returns {number[]} Parameters in walk order, owned by the caller.
     */
    static resolve(curve, inputs, settings, walk) {
        const state = curve.workingUnitCurve ? null : StepMeshingScope.getUnobservedGeometryState(curve)
        if (state === null) {
            return walk()
        }
        const workingScale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const placement = WorkingTangentialCurve.resolveTransform(
            settings?.supportTransform,
            workingScale,
            settings?.workingSurfaceTransform
        )
        let record = state.edgeDiscretization
        if (record && !RetainedEdgeDiscretization.#samePlacement(record.placement, placement)) {
            record = undefined
        }
        if (record) {
            const index = RetainedEdgeDiscretization.#find(record.inputs, inputs)
            if (index >= 0) {
                return record.parameters[index].slice()
            }
        }
        const parameters = walk()
        if (!record) {
            record = { placement, inputs: [], parameters: [] }
            state.edgeDiscretization = record
        }
        for (let index = 0; index < RetainedEdgeDiscretization.#INPUT_COUNT; index += 1) {
            record.inputs.push(inputs[index])
        }
        record.parameters.push(parameters.slice())
        return parameters
    }

    /**
     * Finds the entry whose numbers equal the requested ones, including the sign of zero.
     * A NaN input equals nothing, so such a walk always runs again.
     * @param {number[]} retained Flat entry numbers with a fixed stride.
     * @param {number[]} inputs Requested numbers.
     * @returns {number} Entry index, or -1.
     */
    static #find(retained, inputs) {
        const count = RetainedEdgeDiscretization.#INPUT_COUNT
        for (let offset = 0, entry = 0; offset < retained.length; offset += count, entry += 1) {
            let index = 0
            while (index < count && RetainedEdgeDiscretization.#sameNumber(retained[offset + index], inputs[index])) {
                index += 1
            }
            if (index === count) {
                return entry
            }
        }
        return -1
    }

    /**
     * Compares the point coefficients of two resolved placements.
     * AffineTransform.point and the derivative product read only the first three rows.
     * @param {number[][]|null} first Retained placement, or null for local coordinates.
     * @param {number[][]|null} second Requested placement, or null for local coordinates.
     * @returns {boolean} Whether both placements apply the same arithmetic.
     */
    static #samePlacement(first, second) {
        if (first === null || second === null) {
            return first === second
        }
        for (let row = 0; row < 3; row += 1) {
            for (let column = 0; column < 4; column += 1) {
                if (!RetainedEdgeDiscretization.#sameNumber(first[row][column], second[row][column])) {
                    return false
                }
            }
        }
        return true
    }

    /**
     * Compares two numbers by value and sign of zero without boxing them for Object.is.
     * @param {number} first Retained number.
     * @param {number} second Requested number.
     * @returns {boolean} True only for equal, non-NaN numbers with equal signs.
     */
    static #sameNumber(first, second) {
        return first === second && (first !== 0 || 1 / first === 1 / second)
    }
}

/**
 * Detects when a tangential-deflection walk no longer moves ahead in the curve parameter.
 *
 * The walk shortens each step until the chord meets the deflection and angle limits. With enormous coordinates
 * a small fixed deflection can need more points than the parameter can tell apart, or it is smaller than the
 * rounding error of the points. The walk would then accept points almost without end, all of them within one
 * parameter tolerance.
 */
export class WalkProgress {
    /**
     * Number of consecutive steps that may stay within one parameter tolerance.
     *
     * Such short steps are valid in front of a kink, because every chord across the kink fails. The trial step
     * is never below the tolerance, and the walk halves it until it ends before the kink. Each accepted step
     * therefore covers at least half of the remaining distance. A binary64 number has 53 significant bits, so
     * 53 halvings use up its precision, and a longer series of short steps does not lead to a kink.
     */
    static #APPROACH_STEPS = 53

    #tolerance
    // State at the last progress, and the number of accepted steps since then.
    #parameter
    #pointCount = 1
    #steps = 0

    /**
     * Starts at the first parameter of a walk, which the walk has already retained.
     * @param {number} firstParameter Lower end of the walked interval.
     * @param {number} tolerance Smallest difference between two distinct parameters.
     */
    constructor(firstParameter, tolerance) {
        this.#parameter = firstParameter
        this.#tolerance = tolerance
    }

    /**
     * Records the end of an accepted step.
     * @param {number} parameter Parameter reached by the walk. NaN counts as no progress.
     * @param {number} pointCount Number of parameters the walk has retained so far.
     * @returns {boolean} False once the walk is stuck and has to be finished.
     */
    advance(parameter, pointCount) {
        if (parameter - this.#parameter >= this.#tolerance) {
            this.#parameter = parameter
            this.#pointCount = pointCount
            this.#steps = 0
            return true
        }
        this.#steps += 1
        return this.#steps <= WalkProgress.#APPROACH_STEPS
    }

    /**
     * Completes the parameters of a stuck walk.
     *
     * Everything retained after the last progress lies within the parameter tolerance and is dropped.
     * Each remaining smooth part of the curve becomes one interval. The interval refinement that follows the
     * walk can divide these intervals, and its number of points is limited.
     * @param {number[]} parameters Retained parameters in ascending order, updated in place.
     * @param {number[]} intervals Ascending bounds of the continuity intervals of the curve.
     * @param {number} lastParameter Upper end of the walked interval.
     * @returns {void}
     */
    finish(parameters, intervals, lastParameter) {
        parameters.length = this.#pointCount
        for (const parameter of [this.#parameter, ...intervals]) {
            if (parameter - parameters[parameters.length - 1] >= this.#tolerance && lastParameter - parameter >= this.#tolerance) {
                parameters.push(parameter)
            }
        }
        parameters.push(lastParameter)
    }
}
