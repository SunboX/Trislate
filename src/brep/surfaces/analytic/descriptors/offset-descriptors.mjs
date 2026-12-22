import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../vector-utils.mjs'

/**
 * Describes offset supports whose unit normal is constant.
 * Offset surface evaluates P + offset * normalized(DU cross DV). Plane
 * and orthogonal line-extrusion supports retain an exact planar UV frame.
 * @param {object|null} entity STEP surface definition.
 * @param {Function} describeSurface Recursive support descriptor factory.
 * @returns {object|null} Equivalent support or an unsupported offset.
 */
export function describeOffsetSurface(entity, describeSurface) {
    if (entity?.name !== 'OFFSET_SURFACE') {
        return null
    }
    const basis = describeSurface(entity.linkedArgs?.[1])
    const distance = Number(entity.linkedArgs?.[2])
    if (!basis || !Number.isFinite(distance)) {
        return null
    }
    if (distance === 0) {
        return basis
    }
    if (basis.type === 'bspline_surface') {
        return describeBilinearPlanarOffset(basis, distance)
    }
    let plane = basis
    if (basis.type === 'linear_extrusion' && basis.basisCurve?.type === 'line') {
        const xAxis = Vector3.normalize(basis.basisCurve.direction)
        const yAxis = Vector3.normalize(basis.extrusionVector)
        // Angular tolerance bounds an orthogonal analytic parameter frame.
        if (Math.abs(Vector3.dot(xAxis, yAxis)) > 1e-12) {
            return null
        }
        plane = {
            ...basis,
            type: 'plane',
            origin: basis.basisCurve.origin,
            xAxis,
            yAxis,
            zAxis: Vector3.normalize(Vector3.cross(xAxis, yAxis))
        }
    }
    if (plane.type !== 'plane') {
        return null
    }
    return { ...plane, origin: plane.origin.map((value, axis) => value + distance * plane.zAxis[axis]) }
}

/**
 * Describes offsets that remain exact analytic circles or straight supports.
 * STEP curve conversion negates the STEP distance before offset curve
 * evaluates offset * normalized(tangent cross referenceDirection).
 * @param {object} entity Input entity supplying `linkedArgs`, name.
 * @param {(curveEntity: object|null) => object|null} describeCurve Describe curve used by the operation.
 * @returns {object|null} Value, or null when unavailable.
 */
export function describeOffsetCurve(entity, describeCurve) {
    if (entity?.name !== 'OFFSET_CURVE_3D') {
        return null
    }
    const basis = describeCurve(entity.linkedArgs?.[1])
    const distance = -Number(entity.linkedArgs?.[2])
    const reference = Vector3.normalize(GeometryMath.directionValue(entity.linkedArgs?.[4]))
    if (!basis || !Number.isFinite(distance) || !reference.some((value) => value !== 0)) {
        return null
    }
    if (distance === 0) {
        return basis
    }
    if (basis.type === 'circle') {
        const alignment = Vector3.dot(reference, basis.zAxis)
        if (Math.abs(Math.abs(alignment) - 1) > 1e-12) {
            return null
        }
        const radius = basis.radius + distance * (alignment > 0 ? 1 : -1)
        return {
            ...basis,
            radius: Math.abs(radius),
            xAxis: radius < 0 ? basis.xAxis.map((value) => -value) : basis.xAxis,
            yAxis: radius < 0 ? basis.yAxis.map((value) => -value) : basis.yAxis
        }
    }
    const poles = basis.type === 'bspline_curve' ? basis.controlPoints : null
    const tangent =
        basis.type === 'line'
            ? Vector3.normalize(basis.direction)
            : poles?.length > 1
              ? Vector3.normalize(subtractOffsetPoints(poles.at(-1), poles[0]))
              : null
    if (!tangent) {
        return null
    }
    if (
        poles?.some(
            (point, index) =>
                index > 0 &&
                (Math.hypot(...Vector3.cross(subtractOffsetPoints(point, poles[0]), tangent)) > 1e-7 ||
                    Vector3.dot(subtractOffsetPoints(point, poles[index - 1]), tangent) <= 0)
        )
    ) {
        return null
    }
    const normal = Vector3.normalize(Vector3.cross(tangent, reference))
    if (!normal.some((value) => value !== 0)) {
        return null
    }
    /**
     * Translates a point by the constant curve offset.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]} Value produced by the current operation.
     */
    const translate = (point) => point.map((value, axis) => value + distance * normal[axis])
    return poles ? { ...basis, controlPoints: poles.map(translate) } : { ...basis, origin: translate(basis.origin) }
}

/**
 * Subtracts two source-coordinate points without changing their dimensionality.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number[]} Value produced by the current operation.
 */
function subtractOffsetPoints(first, second) {
    return first.map((value, axis) => value - second[axis])
}

/**
 * Translates a regular planar bilinear support along its constant oriented normal.
 * Its unnormalized Jacobian is affine in UV, so positive corner Jacobians prove
 * that the normal does not reverse anywhere on the parameter rectangle.
 * @param {object} basis Input basis supplying `uDegree`, `vDegree`, `uPeriodic`.
 * @param {number} distance Distance used by the operation.
 * @returns {number|null} Value, or null when unavailable.
 */
function describeBilinearPlanarOffset(basis, distance) {
    if (
        basis.uDegree !== 1 ||
        basis.vDegree !== 1 ||
        basis.uPeriodic ||
        basis.vPeriodic ||
        basis.weights ||
        basis.uKnots.length !== 2 ||
        basis.vKnots.length !== 2
    ) {
        return null
    }
    const poles = basis.controlPoints
    /**
     * Subtracts the second operand from the first.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number[]} Value produced by the current operation.
     */
    const subtract = (first, second) => first.map((value, axis) => value - second[axis])
    const normal = Vector3.normalize(Vector3.cross(subtract(poles[1][0], poles[0][0]), subtract(poles[0][1], poles[0][0])))
    if (!normal.some((value) => value !== 0)) {
        return null
    }
    if (poles.flat().some((point) => Math.abs(Vector3.dot(subtract(point, poles[0][0]), normal)) > 1e-7)) {
        return null
    }
    for (let u = 0; u < 2; u += 1) {
        for (let v = 0; v < 2; v += 1) {
            const tangentU = subtract(poles[1][v], poles[0][v])
            const tangentV = subtract(poles[u][1], poles[u][0])
            if (Vector3.dot(Vector3.cross(tangentU, tangentV), normal) <= 0) {
                return null
            }
        }
    }
    return { ...basis, controlPoints: poles.map((row) => row.map((point) => point.map((value, axis) => value + distance * normal[axis]))) }
}
