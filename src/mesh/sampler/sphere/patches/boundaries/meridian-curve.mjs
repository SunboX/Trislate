import { C1CurveApproximation } from '../../../pcurves/c1-curve-approximation.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { LineRevolutionGeometry } from '../../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'

/**
 * Applies boundary construction's C1 approximation of a healed spherical meridian.
 *
 * The approximator consumes the transferred circle with its center and radius before the
 * topological edge location is applied. Fitting a unit circle and placing its poles afterward
 * changes the stored coefficients and the tangential-deflection walk.
 * @param {object} surface Spherical support in document coordinates.
 * @param {number} firstParameter First meridian parameter.
 * @param {number} lastParameter Last meridian parameter.
 * @param {object} settings Transfer units.
 * @param {number} [meridianU=0] Constant pcurve U coordinate.
 * @returns {object} Document-coordinate B-spline with its authoritative working curve.
 */
export function approximateSphericalMeridianCurve(surface, firstParameter, lastParameter, settings, meridianU = 0) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const origin = (surface.origin ?? [0, 0, 0]).map((value) => value * scale)
    const radius = surface.radius * scale
    const xAxis = surface.xAxis ?? [1, 0, 0]
    const yAxis = surface.yAxis ?? [0, 1, 0]
    const zAxis = surface.zAxis ?? [0, 0, 1]
    // Curve-on-surface evaluator constructs constant-U meridian of the sphere at U=0, then rotates the
    // orthonormal frame by the pcurve's V and U origins. Even a full-period rotation changes
    // low bits of the axes; evaluating the original sphere frame directly loses them.
    const initialX = normalizeDirection(xAxis)
    let normal = normalizeDirection(Vector3.cross(initialX, zAxis))
    let radial = normalizeDirection(Vector3.cross(normal, Vector3.cross(initialX, normal)))
    let vertical = normalizeDirection(Vector3.cross(normal, radial))
    let center = origin
    for (const [axis, angle] of [
        [normalizeDirection(Vector3.cross(xAxis, zAxis)), 0],
        [normalizeDirection(Vector3.cross(xAxis, yAxis)), meridianU]
    ]) {
        const { matrix, translation } = LineRevolutionGeometry.buildRevolutionRotation({ origin, zAxis: axis }, angle)
        center = matrix.map((row, index) => Vector3.dot(row, center) + translation[index])
        radial = matrix.map((row) => Vector3.dot(row, radial))
        vertical = matrix.map((row) => Vector3.dot(row, vertical))
        normal = normalizeDirection(Vector3.cross(radial, vertical))
    }
    /**
     * Evaluates the recognized circle in analytic curve evaluation's multiplication and addition order.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {unknown} derivative Derivative used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    const evaluate = (parameter, derivative) => {
        const cosine = radius * Trigonometry.cos(parameter)
        const sine = radius * Trigonometry.sin(parameter)
        return center.map((value, axis) =>
            derivative === 1 ? -sine * radial[axis] + cosine * vertical[axis] : cosine * radial[axis] + sine * vertical[axis] + value
        )
    }
    const approximation = C1CurveApproximation.approximateC1Curve(
        Math.min(firstParameter, lastParameter),
        Math.max(firstParameter, lastParameter),
        evaluate
    )
    const workingCurve = {
        type: 'bspline_curve',
        degree: approximation.degree,
        domain: [Math.min(firstParameter, lastParameter), Math.max(firstParameter, lastParameter)],
        knotVector: approximation.knots.flatMap((knot, index) => Array(approximation.multiplicities[index]).fill(knot)),
        controlPoints: approximation.controlPoints
    }
    return {
        ...workingCurve,
        workingUnitCurve: workingCurve,
        workingCurveScale: scale,
        controlPoints: workingCurve.controlPoints.map((point) => point.map((value) => value / scale))
    }
}

/**
 * Normalizes a unit direction, preserving its exact-unit fast path.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Direction components after normalization.
 */
function normalizeDirection(vector) {
    const squared = Vector3.dot(vector, vector)
    const length = squared === 1 ? 1 : Math.sqrt(squared)
    return vector.map((value) => value / length)
}
