import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { LineRevolutionGeometry } from '../../analytic/adaptors/line-revolution-parameters.mjs'
import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { regularNormalFromSurfaceTangents } from '../../analytic/evaluation/regular-surface-normal.mjs'

/** Evaluates a revolved B-spline profile and its differential geometry. */
export class BsplineRevolution {
    /**
     * Revolves a point obtained from the cached basis curve.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {[number, number]} uv Rotation angle and meridian parameter on the revolved surface.
     * @returns {number[]} XYZ point after revolving the evaluated meridian point through U.
     */
    static evaluateParametricPosition(surface, [u, v]) {
        // Geometric analysis extends open meridian bounds before point-to-surface extrema search builds its
        // seed grid. The adaptor extrapolates its cached polynomial there.
        // Clamping the parameter would change the selected root seed.
        const point = BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, v, surface.basisCurve.domain)
        return LineRevolutionGeometry.rotateRevolutionPoint(surface, point, u)
    }

    /**
     * Prepares position probes for grid edges on an unobserved working surface.
     * Each angular grid edge keeps V constant. Rotate the same basis
     * point for every U on that edge. The initial grid samples use a different evaluation path.
     * @param {object} surface Working surface of revolution with a B-spline meridian.
     * @param {number[]} parameters Meridian samples of this extrema grid.
     * @param {object|null} source Original STEP support that produced the working surface.
     * @returns {(function(number[]): number[])|null} Point evaluator for this scan, or null for ordinary mutable inputs.
     */
    static prepareExtremaProbes(surface, parameters, source) {
        const state = source && StepMeshingScope.getUnobservedGeometryState(source)
        if (!state) {
            return null
        }
        const meridians = new Map(parameters.map((parameter) => [parameter, null]))
        const rotate = LineRevolutionGeometry.preparePointRotation(surface)
        return (uv) => {
            const [u, v] = uv
            if (StepMeshingScope.getUnobservedGeometryState(source) !== state) {
                return BsplineRevolution.evaluateParametricPosition(surface, uv)
            }
            // Map merges signed zeros. Keep a negative-zero or nonfinite query on its original arithmetic path.
            const retained = !Object.is(v, -0) && Number.isFinite(v) ? meridians.get(v) : undefined
            const point = retained ?? BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, v, surface.basisCurve.domain)
            if (retained === null) {
                meridians.set(v, point)
            }
            return rotate(point, u)
        }
    }

    /**
     * Applies first- and second-order evaluation of a surface of revolution through the basis adaptor.
     * @param {object} surface Transferred revolution support.
     * @param {number[]} uv Angular and meridian parameters.
     * @param {number} [order=2] Adaptor derivative order.
     * @param {[number, number]} uv Rotation angle and meridian parameter for the requested derivatives.
     * @returns {object} Independent point and derivative vectors.
     */
    static evaluateOrderedDerivativeState(surface, [u, v], order = 2) {
        const derivatives = BsplineCurve.evaluateDerivatives(surface.basisCurve, v, order, {
            clampParameter: false,
            adaptorBounds: surface.basisCurve.domain
        })
        return BsplineRevolution.#calculateRevolutionDerivatives(surface, u, derivatives)
    }

    /**
     * Computes the regular surface normal for angular refinement.
     * First-order evaluation of a surface of revolution nulls the angular derivative on the axis;
     * nonzero surface normal estimation statuses must not generate angular control points.
     * @param {object} surface Working revolution with a B-spline meridian.
     * @param {number[]} uv Surface parameters.
     * @param {[number, number]} uv Rotation angle and meridian parameter at the regular surface point.
     * @returns {number[]|null} Regular unit normal, or null at a singularity.
     */
    static evaluateRegularNormal(surface, [u, v]) {
        const derivatives = BsplineCurve.evaluateFirstDerivative(surface.basisCurve, v)
        const { tangentU, tangentV } = BsplineRevolution.#calculateRevolutionDerivatives(surface, u, derivatives)
        return regularNormalFromSurfaceTangents(tangentU, tangentV)
    }

    /**
     * Applies first- and second-order evaluation of a surface of revolution to derivatives from the caller's basis evaluator.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `zAxis`.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number[][]} derivatives Derivatives used by the operation.
     * @returns {{ point: unknown[], tangentU: number[], tangentV: number[] }} Value.
     */
    static #calculateRevolutionDerivatives(surface, u, derivatives) {
        const radial = derivatives[0].map((value, axis) => value - surface.origin[axis])
        const direction = surface.zAxis
        const rotation = LineRevolutionGeometry.buildRevolutionRotation(surface, u)
        /**
         * vector transformation multiplies the rotation matrix without point translation.
         * @param {number[]} vector Direction or displacement components used by the computation.
         * @returns {number[]} Value.
         */
        const rotateVector = (vector) => rotation.matrix.map((row) => Vector3.dot(row, vector))
        let tangentU = Vector3.cross(direction, radial)
        // First-order evaluation and second-order evaluation suppress angular derivatives at points on the rotation axis.
        if (Vector3.dot(tangentU, tangentU) < 1e-7 * 1e-7) {
            tangentU = [0, 0, 0]
        }
        const state = {
            point: rotation.matrix.map((row, axis) => Vector3.dot(row, derivatives[0]) + rotation.translation[axis]),
            tangentU: rotateVector(tangentU),
            tangentV: rotateVector(derivatives[1])
        }
        if (derivatives.length === 2) {
            return state
        }
        const axial = Vector3.dot(direction, radial)
        return {
            ...state,
            secondU: rotateVector(radial.map((value, axis) => axial * direction[axis] - value)),
            secondV: rotateVector(derivatives[2]),
            crossDerivative: rotateVector(Vector3.cross(direction, derivatives[1]))
        }
    }
}
