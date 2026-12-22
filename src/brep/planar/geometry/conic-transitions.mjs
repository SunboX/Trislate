import { PlanarCircleGeometry } from './circle-geometry.mjs'

const resolution = 2.2250738585072014e-308

/**
 * Classifies an intersection as head, middle or end using the domain point and retained parameter.
 * @param {unknown} point Point used for this evaluation or geometric test.
 * @param {number} phase Phase used by the operation.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @param {unknown[]} ends Ends used by the operation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {number} Value.
 */
export function positionOnDomain(point, phase, range, ends, tolerance) {
    const first = Math.sqrt(PlanarCircleGeometry.squareDistance(point, ends[0])) <= tolerance
    const last = Math.sqrt(PlanarCircleGeometry.squareDistance(point, ends[1])) <= tolerance
    if (first && last) {
        return Math.abs(phase - range[1]) < Math.abs(phase - range[0]) ? 2 : 0
    }
    return first ? 0 : last ? 2 : 1
}

/**
 * Distinguishes crossing and tangency at a line-circle intersection.
 * @param {{ point: unknown[], tangent: number[], second: number[] }} a First sequence with `tangent`, `second`.
 * @param {object} b Second operand with `tangent`, `second`.
 * @param {number} firstPosition First position used by the operation.
 * @param {number} secondPosition Second position used by the operation.
 * @returns {unknown[][]} Value.
 */
export function transitions(a, b, firstPosition, secondPosition) {
    const det = PlanarCircleGeometry.cross(a.tangent, b.tangent)
    const firstNorm = Math.sqrt(PlanarCircleGeometry.dot(a.tangent, a.tangent))
    const secondNorm = Math.sqrt(PlanarCircleGeometry.dot(b.tangent, b.tangent))
    if (Math.abs(det) > 1e-8 * (firstNorm * secondNorm)) {
        return [
            [firstPosition, det < 0 ? 0 : 1],
            [secondPosition, det < 0 ? 1 : 0]
        ]
    }
    const opposite = PlanarCircleGeometry.dot(a.tangent, b.tangent) < 0
    const normal = [-a.tangent[1] / firstNorm, a.tangent[0] / firstNorm]
    const firstCurvature = PlanarCircleGeometry.dot(normal, a.second)
    const secondCurvature = PlanarCircleGeometry.dot(normal, b.second)
    let firstSituation = 2
    let secondSituation = 2
    if (Math.abs(firstCurvature - secondCurvature) > resolution) {
        secondSituation = secondCurvature > firstCurvature ? 0 : 1
        firstSituation = opposite ? secondSituation : 1 - secondSituation
    }
    return [
        [firstPosition, 2, true, firstSituation, opposite],
        [secondPosition, 2, true, secondSituation, opposite]
    ]
}
