import { adjustPeriodicParameterRange } from '../../../curves/periodic-parameter-range.mjs'

/**
 * Applies rectangular surface trimming and analytic U/V reversals.
 * STEP angular trim measures are converted before periodic placement. Reversing
 * a direction changes both its support frame and reversed parameter interval.
 * @param {object} basis Analytic supporting surface.
 * @param {object} entity STEP rectangular trim.
 * @returns {object|null} Trimmed analytic descriptor, or null for another support type.
 */
export function describeRectangularAnalyticTrim(basis, entity) {
    if (!['plane', 'cylinder', 'cone', 'sphere', 'torus'].includes(basis.type)) {
        return null
    }
    const angularU = basis.type !== 'plane'
    const angularV = ['sphere', 'torus'].includes(basis.type)
    const angleScale = Number(entity.planeAngleUnitScale) || 1
    const surface = { ...basis }
    for (let axis = 0; axis < 2; axis += 1) {
        const angular = axis === 0 ? angularU : angularV
        const first = Number(entity.linkedArgs[2 + axis * 2]) * (angular ? angleScale : 1)
        const last = Number(entity.linkedArgs[3 + axis * 2]) * (angular ? angleScale : 1)
        const periodic = axis === 0 ? angularU : basis.type === 'torus'
        const declaredSense = entity.linkedArgs[6 + axis] !== '.F.' && entity.linkedArgs[6 + axis] !== false
        const sameSense = periodic || first < last ? declaredSense : !declaredSense
        let range = periodic
            ? adjustPeriodicParameterRange([first, last], [0, Math.PI * 2], Math.min(Math.abs(last - first) / 2, 1e-9))
            : [Math.min(first, last), Math.max(first, last)]
        if (!sameSense) {
            const frameAxis = axis === 0 ? (basis.type === 'plane' ? 'xAxis' : 'yAxis') :
                (basis.type === 'plane' ? 'yAxis' : 'zAxis')
            surface[frameAxis] = surface[frameAxis].map((value) => -value)
            if (axis === 1 && basis.type === 'cone') {
                surface.semiAngle = -surface.semiAngle
            }
            const reversedOrigin = periodic ? Math.PI * 2 : 0
            range = [reversedOrigin - range[1], reversedOrigin - range[0]]
        }
        surface[axis === 0 ? 'uDomain' : 'vDomain'] = range
    }
    return surface
}

/**
 * Checks finite B-spline support bounds before rectangularly trimmed surface reverses either parameter direction.
 * @param {object} basis Input basis supplying `uDegree`, `vDegree`, `uKnotVector`.
 * @param {number} uFirst U first used by the operation.
 * @param {number} uLast U last used by the operation.
 * @param {number} vFirst V first used by the operation.
 * @param {number} vLast V last used by the operation.
 * @returns {boolean} Whether the operation succeeds.
 */
export function exceedsSplineTrimBounds(basis, uFirst, uLast, vFirst, vLast) {
    if (basis.type === 'bspline_surface') {
        // The constructor unwraps a nested rectangular trim before reading the underlying surface bounds.
        const uKnots = basis.uKnotVector
        const vKnots = basis.vKnotVector
        return (
            (!basis.uPeriodic && exceedsDomain(uFirst, uLast, uKnots[basis.uDegree], uKnots[uKnots.length - basis.uDegree - 1])) ||
            (!basis.vPeriodic && exceedsDomain(vFirst, vLast, vKnots[basis.vDegree], vKnots[vKnots.length - basis.vDegree - 1]))
        )
    }
    const curve = basis.basisCurve
    if (curve?.type !== 'bspline_curve' || curve.periodic || curve.parameterPeriodic) {
        return false
    }
    if (basis.type === 'linear_extrusion') {
        return exceedsDomain(uFirst, uLast, ...curve.domain)
    }
    if (basis.type === 'surface_of_revolution') {
        return exceedsDomain(vFirst, vLast, ...curve.domain)
    }
    return false
}

/**
 * Rectangular surface trimming admits nonperiodic limits within parameter tolerance.
 * @param {unknown} first First operand in the calculation.
 * @param {unknown} last Last operand in the calculation.
 * @param {number} minimum Minimum used by the operation.
 * @param {number} maximum Maximum used by the operation.
 * @returns {boolean} Whether the operation succeeds.
 */
function exceedsDomain(first, last, minimum, maximum) {
    const tolerance = 1e-7 * 0.01
    return minimum - Math.min(first, last) > tolerance || Math.max(first, last) - maximum > tolerance
}
