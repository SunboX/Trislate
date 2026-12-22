import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Resolves the same transferred interval for active and lazy analytic cylinder projection.
 * @param {object} edge Oriented source edge.
 * @param {object} curve Circle or line descriptor in document coordinates.
 * @param {object} settings Shared-edge and transfer settings.
 * @returns {{domain:number[], lineWorkingRange:number[]|null, workingCurveDomain:number[]|undefined}|null} Retained interval.
 */
export function resolveCylinderPcurveDomain(edge, curve, settings) {
    if (curve?.type === 'circle') {
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
        return {
            domain: sortedNumericRange([range.startParameter, range.endParameter]),
            lineWorkingRange: null,
            workingCurveDomain: undefined
        }
    }
    if (curve?.type !== 'line') {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = resolveTransferredLineDirection(curve, scale)
    // 3D line parameters are retained in transfer units. A document-unit division
    // followed by multiplication can change the endpoint's last bit.
    const retainedWorkingRange = edge.workingParameterScale === scale ? edge.workingParameterRange : null
    const lineWorkingRange =
        (retainedWorkingRange
            ? edge.curveMatchesEdgeOrientation === false
                ? retainedWorkingRange.toReversed()
                : retainedWorkingRange.slice()
            : null) ??
        TransferredEdgeRange.resolveEdgeParameterRange(edge)?.map((value) => value * scale) ??
        [edge.start, edge.end].map((point) =>
            point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
        )
    const workingCurveDomain = sortedNumericRange(lineWorkingRange.slice())
    return {
        domain: workingCurveDomain.map((value) => value / scale),
        lineWorkingRange,
        workingCurveDomain
    }
}

/**
 * Sorts an owned interval in place by `(first, last) => first - last`, as `Array.prototype.sort` would.
 *
 * Parameter intervals hold two values. For a dense pair the sort performs a single comparison of the
 * second value against the first and swaps them only for a negative result. The unary plus applies the
 * same ToNumber to that difference, so NaN (an equal pair, kept in order) and a BigInt operand (a
 * TypeError) behave identically. An undefined entry is ordered last without a comparison. Any other
 * length or a holey pair uses the library sort.
 * @param {unknown[]} values Interval owned by the caller; reordered and returned.
 * @returns {unknown[]} The same array in increasing order.
 */
export function sortedNumericRange(values) {
    if (values.length !== 2 || !(0 in values) || !(1 in values)) {
        return values.sort((first, last) => first - last)
    }
    const first = values[0]
    const last = values[1]
    if (first === undefined || (last !== undefined && +(last - first) < 0)) {
        values[0] = last
        values[1] = first
    }
    return values
}
