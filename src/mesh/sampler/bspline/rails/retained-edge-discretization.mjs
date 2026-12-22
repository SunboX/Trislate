import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { WorkingTangentialCurve } from './working-tangential-curve-evaluation.mjs'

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
