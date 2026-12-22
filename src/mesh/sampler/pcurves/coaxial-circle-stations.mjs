import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { resolveSavedRepairPrecision } from '../wires/face-topology-repair-precision.mjs'

/**
 * Proves that the pcurve of a circular edge on a coaxial cylinder or cone cannot add stations to the edge.
 *
 * Pcurve construction represents such a circle by the straight UV chord between its projected endpoints,
 * or by no pcurve at all. The accepted chord follows the circle at 23 samples, so its angle advances
 * exactly as fast as the circle parameter. The midpoint test of an interval therefore measures the sagitta
 * r * (1 - cos(step / 2)). If it stays below the permitted deflection for the widest interval, neither the
 * pcurve nor the lifted midpoints have to be evaluated.
 */
export class CoaxialCircleStations {
    // Largest distance between the frames and between the radii, relative to the circle radius. The
    // projected angles of the circle then differ from its parameters by a constant and this error.
    static #RELATIVE_POSITION = 1e-9
    // The projection moves an angle by at most 1e-9 onto a period bound. Together with the position error
    // of both chord ends, no interval can be wider than its parameter step plus this angle.
    static #ANGLE_ERROR = 1e-8
    // The rest of the deflection covers the rounding of the evaluated surface points, which is below
    // 5e-15 of their coordinates. Coordinates beyond this multiple of the deflection leave no room for it.
    static #PERMITTED_FRACTION = 0.999999
    static #COORDINATE_RANGE = 1e8
    // A chord with additional whole turns departs from the circle by at least 0.28 r at its second sample.
    // Pcurve construction rejects it unless the radius is as small as a few precisions.
    static #SMALLEST_RADIUS = 8
    static #LINEAR_TOLERANCE = 1e-7

    /**
     * Tests whether an owner's pass over the current stations of a circular edge would leave them unchanged.
     * @param {{edge: object, surface: object, representationPrecision?: number}} owner Face-local incidence of the edge.
     * @param {object} circle Curve descriptor of the edge in document units.
     * @param {number} step Widest interval between two consecutive stations, in radians.
     * @param {object} settings Edge meshing settings with the transfer scale and the repair precisions.
     * @param {number} deflection Edge deflection before its halving, in working units.
     * @returns {boolean} True only when no interval can be split. False leaves the question open.
     */
    static areSufficient(owner, circle, step, settings, deflection) {
        const { edge, surface } = owner
        if (surface.type !== 'cylinder' && surface.type !== 'cone') {
            return false
        }
        // Supplied and replaced pcurves have coefficients of their own.
        if (edge.pcurve || edge.transferredOwnerPcurve || edge.composedCylinderPcurve || edge.pcurveProjectionWorkingRange) {
            return false
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
        const radius = circle.radius * scale
        // The midpoint test clamps the halved deflection to the linear tolerance.
        const limit = Math.max((Number(deflection) || 0) * 0.5, CoaxialCircleStations.#LINEAR_TOLERANCE)
        const angle = (step + CoaxialCircleStations.#ANGLE_ERROR) * 0.5
        const square = angle * angle
        // The alternating cosine series ends with a positive term, which makes this an upper bound of 1 - cos(angle).
        const versine = square * (0.5 - (square * (1 - square / 30)) / 24)
        if (!(angle < Math.PI && radius * versine <= CoaxialCircleStations.#PERMITTED_FRACTION * limit)) {
            return false
        }
        const precision = Math.max(resolveSavedRepairPrecision(owner, settings), CoaxialCircleStations.#LINEAR_TOLERANCE)
        return (
            radius > CoaxialCircleStations.#SMALLEST_RADIUS * precision &&
            CoaxialCircleStations.#isCoaxial(circle, surface, (CoaxialCircleStations.#COORDINATE_RANGE * limit) / scale) &&
            AnalyticGeometry.describeCurve(edge.curve) === circle
        )
    }

    /**
     * Tests whether a circle is a parallel of a cylinder or cone.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Cylinder or cone descriptor in the same units.
     * @param {number} range Largest permitted coordinate and length.
     * @returns {boolean} Whether axis, center and radius agree and all lengths lie within the range.
     */
    static #isCoaxial(circle, surface, range) {
        const axis = surface.zAxis
        const normal = circle.zAxis
        const origin = surface.origin
        const center = circle.origin
        const tolerance = CoaxialCircleStations.#RELATIVE_POSITION
        const tiltX = axis[1] * normal[2] - axis[2] * normal[1]
        const tiltY = axis[2] * normal[0] - axis[0] * normal[2]
        const tiltZ = axis[0] * normal[1] - axis[1] * normal[0]
        if (!(tiltX * tiltX + tiltY * tiltY + tiltZ * tiltZ <= tolerance * tolerance)) {
            return false
        }
        const x = center[0] - origin[0]
        const y = center[1] - origin[1]
        const z = center[2] - origin[2]
        const height = x * axis[0] + y * axis[1] + z * axis[2]
        const offsetX = x - height * axis[0]
        const offsetY = y - height * axis[1]
        const offsetZ = z - height * axis[2]
        const permitted = tolerance * circle.radius
        if (!(offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ <= permitted * permitted)) {
            return false
        }
        // Beyond the apex the signed radius of a cone is negative and the parallel starts half a turn later.
        const radius = surface.type === 'cone' ? Math.abs(surface.radius + height * Trigonometry.tan(surface.semiAngle)) : surface.radius
        return (
            Math.abs(radius - circle.radius) <= permitted &&
            Math.abs(origin[0]) + Math.abs(origin[1]) + Math.abs(origin[2]) + Math.abs(height) + circle.radius <= range
        )
    }
}
