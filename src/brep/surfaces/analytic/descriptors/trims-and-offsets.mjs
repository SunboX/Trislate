import { adjustPeriodicParameterRange, reverseBsplineCurve } from '../../../curves/curve-transfer.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { CurveGeometry, GeometryMath } from '../vector-utils.mjs'

// Sine of the largest angle between directions that count as parallel or perpendicular.
const ANGULAR_TOLERANCE = 1e-12

/**
 * Applies a STEP `TRIMMED_CURVE` numeric domain to an already described basis curve.
 *
 * @param {object} curve Analytic or B-spline basis curve descriptor.
 * @param {object} trimmedCurve STEP `TRIMMED_CURVE` entity.
 * @returns {object} Curve descriptor constrained to the trimmed parameter interval.
 * @private
 */
export function applyTrimmedCurveDomain(curve, trimmedCurve) {
    let first = resolveTrimmedCurveParameter(trimmedCurve.linkedArgs?.[2], curve.domain?.[0])
    let last = resolveTrimmedCurveParameter(trimmedCurve.linkedArgs?.[3], curve.domain?.[1])
    if (!Number.isFinite(first) || !Number.isFinite(last) || Math.abs(first - last) < 1e-12) {
        return curve
    }

    if (curve.type === 'circle' || curve.type === 'ellipse') {
        const angleScale = Number(trimmedCurve.planeAngleUnitScale) || 1
        first *= angleScale
        last *= angleScale
        // Curve trim assignment applies periodic interval adjustment before
        // exposing the natural V bounds of a surface of revolution.
        const period = Math.PI * 2
        const precision = Math.min(Math.abs(last - first) / 2, 1e-9)
        first -= Math.floor(first / period) * period
        if (period - first < precision) {
            first -= period
        }
        last -= Math.floor((last - first) / period) * period
        if (last - first < precision) {
            last += period
        }
        if (trimmedCurve.linkedArgs?.[4] === '.F.') {
            return {
                ...curve,
                yAxis: curve.yAxis.map((value) => -value),
                zAxis: curve.zAxis.map((value) => -value),
                domain: [period - last, period - first]
            }
        }
        return { ...curve, domain: [first, last] }
    }

    if (curve.type === 'bspline_curve' && curve.periodic !== true && Array.isArray(curve.domain)) {
        // Trimmed curve construction clamps nonperiodic trim selects to the
        // basis domain before constructing trimmed curve. Even a trim just
        // outside the last knot must retain the exact natural knot value.
        first = Math.min(curve.domain[1], Math.max(curve.domain[0], first))
        last = Math.min(curve.domain[1], Math.max(curve.domain[0], last))
    }

    return {
        ...curve,
        domain: [Math.min(first, last), Math.max(first, last)]
    }
}

/**
 * Resolves the numeric parameter from one STEP trim select list.
 *
 * @param {unknown} trimSelect STEP trim select value.
 * @param {number|undefined} fallback Fallback parameter when the select stores only points.
 * @returns {number} Numeric trim parameter.
 * @private
 */
function resolveTrimmedCurveParameter(trimSelect, fallback) {
    const values = Array.isArray(trimSelect) ? trimSelect : [trimSelect]
    for (const value of values) {
        if (value?.name === 'PARAMETER_VALUE') {
            // A STEP trimming_select wraps a numeric parameter in PARAMETER_VALUE. The wrapper
            // is a linked typed parameter, not directly coercible to Number.
            return resolveTrimmedCurveParameter(value.linkedArgs?.[0], fallback)
        }
        const parameter = Number(value)
        if (Number.isFinite(parameter)) {
            return parameter
        }
    }

    return Number(fallback)
}

/**
 * Reverses one parameter direction of a spline surface, which turns its normal around.
 * @param {object} surface Spline surface.
 * @param {'u'|'v'} axis Direction to reverse. The knots keep their range.
 * @returns {object} Copy of the surface with the poles of this direction in the opposite order.
 */
function reverseSplineAxis(surface, axis) {
    /**
     * Lists the poles or weights by their index in the reversed direction, and back.
     * @template T
     * @param {T[][]|null} net Rows in U direction, or a net that was turned before.
     * @returns {T[][]|null} The same net for U, the transposed net for V.
     */
    const turnNet = (net) => (axis === 'u' || !net ? net : net[0].map((_, column) => net.map((row) => row[column])))
    // Whole rows of poles take the place of the points of a curve.
    const reversed = reverseBsplineCurve({
        degree: surface[`${axis}Degree`],
        knotVector: surface[`${axis}KnotVector`],
        knots: surface[`${axis}Knots`],
        periodic: surface[`${axis}Periodic`],
        controlPoints: turnNet(surface.controlPoints),
        weights: turnNet(surface.weights)
    })
    return {
        ...surface,
        controlPoints: turnNet(reversed.controlPoints),
        weights: turnNet(reversed.weights),
        [`${axis}KnotVector`]: reversed.knotVector,
        [`${axis}Knots`]: reversed.knots,
        [`${axis}Multiplicities`]: reversed.multiplicities
    }
}

/**
 * Applies rectangular trimming to a spline surface.
 * @param {object} basis Spline surface.
 * @param {object} entity STEP rectangular trim.
 * @returns {object} Spline surface with the limits and directions of the trim.
 */
function describeSplineTrim(basis, entity) {
    let surface = basis
    for (const [index, axis] of ['u', 'v'].entries()) {
        const [first, last] = [2, 3].map((position) => Number(entity.linkedArgs[position + index * 2]))
        const sense = entity.linkedArgs[6 + index]
        const knots = basis[`${axis}KnotVector`]
        const degree = basis[`${axis}Degree`]
        const periodic = basis[`${axis}Periodic`]
        const natural = [knots[degree], knots[knots.length - degree - 1]]
        // Limits in descending order reverse an open direction. In a closed one they pass the seam.
        const isReversed = (sense !== '.F.' && sense !== false) !== (periodic || first < last)
        const limits = isReversed ? [last, first].map((value) => natural[0] + natural[1] - value) : [first, last]
        const domain = periodic
            ? adjustPeriodicParameterRange(limits, natural, Math.min(Math.abs(last - first) / 2, 1e-9))
            : [Math.min(...limits), Math.max(...limits)]
        surface = { ...(isReversed ? reverseSplineAxis(surface, axis) : surface), [`${axis}Domain`]: domain }
    }
    return surface
}

/**
 * Restores the whole period of the closed directions of a trimmed spline surface. Edges limit their face themselves, and their parameters
 * can lie anywhere in the period.
 * @param {object} trimmed Spline surface with the limits of a trim.
 * @returns {object} Spline surface that keeps the trimmed one for a face without edges.
 */
export function restoreSplinePeriods(trimmed) {
    const [uDomain, vDomain] = ['u', 'v'].map((axis) => {
        const knots = trimmed[`${axis}KnotVector`]
        const degree = trimmed[`${axis}Degree`]
        return trimmed[`${axis}Periodic`] ? [knots[degree], knots[knots.length - degree - 1]] : trimmed[`${axis}Domain`]
    })
    return { ...trimmed, uDomain, vDomain, parameterSurface: trimmed }
}

/**
 * Applies rectangular surface trimming and U/V reversals to an analytic or spline surface.
 * STEP angular trim measures are converted before periodic placement. Reversing
 * a direction changes both its support frame and reversed parameter interval.
 * @param {object} basis Supporting surface.
 * @param {object} entity STEP rectangular trim.
 * @returns {object|null} Trimmed descriptor, or null for another support type.
 */
export function describeRectangularAnalyticTrim(basis, entity) {
    if (basis.type === 'bspline_surface') {
        return describeSplineTrim(basis, entity)
    }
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
            if (basis.type === 'plane') {
                // The normal of a plane is perpendicular to both directions, so it turns around with each of them.
                surface.zAxis = surface.zAxis.map((value) => -value)
            }
            const reversedOrigin = periodic ? Math.PI * 2 : 0
            range = [reversedOrigin - range[1], reversedOrigin - range[0]]
        }
        surface[axis === 0 ? 'uDomain' : 'vDomain'] = range
    }
    return surface
}

/**
 * Limits a circle or ellipse that turns around one of its diameters to one half.
 * Both halves sweep the same points, one of them with the outer and the other one with the inner normal of the surface. The wires of a
 * face usually show which half it means. Otherwise, a curve that starts at its largest distance from the axis stands for the half around
 * its start. Any other start says nothing about the half. The one that runs towards the end of the axis then counts. It has the outer
 * normal, whichever direction the curve has.
 * @param {object} surface Surface of revolution whose profile can be a whole curve.
 * @param {number} tolerance Distance from the axis below which a point lies on it.
 * @param {-1|0|1} [side=0] Side of the axis on which the half lies in the plane of the curve. 1 stands for the direction of the cross
 *     product of the curve normal and the axis, and 0 for an unknown side.
 * @returns {object} Surface with half of the profile, like that of a trimmed curve. The half for an unknown side also refers to the
 *     stated curve. Any other surface stays as it is.
 */
export function describeHalfProfile(surface, tolerance, side = 0) {
    const { basisCurve: profile, origin, zAxis } = surface
    const [first, last] = profile.domain ?? [0, Math.PI * 2]
    if (!isConicProfile(profile) || last - first < Math.PI * 2 - ANGULAR_TOLERANCE) {
        return surface
    }
    /**
     * Tests whether a direction of the curve is perpendicular to the axis, so that turning it there would move no point any further.
     * @param {number[]} direction Unit direction.
     * @returns {boolean} Whether the largest distance stays within the tolerance.
     */
    const isAcross = (direction) => (profile.radius ?? profile.majorRadius) * Math.abs(Vector3.dot(direction, zAxis)) <= tolerance
    const offset = Vector3.subtract(profile.origin, origin)
    if (Math.hypot(...Vector3.cross(offset, zAxis)) >= tolerance || !isAcross(profile.zAxis)) {
        return surface
    }
    const statement = side === 0 ? { statedProfile: profile } : {}
    if (isAcross(profile.xAxis)) {
        const isBehind = side * Vector3.dot(profile.xAxis, Vector3.cross(profile.zAxis, zAxis)) < 0
        const domain = [-Math.PI / 2, Math.PI / 2].map((parameter) => parameter + (isBehind ? Math.PI : 0))
        return { ...surface, basisCurve: { ...profile, domain, ...statement } }
    }
    if (profile.type === 'ellipse' && !isAcross(profile.yAxis)) {
        return surface
    }
    const xAxis = Vector3.scale(zAxis, side || -1)
    const half = { ...profile, xAxis, yAxis: Vector3.cross(profile.zAxis, xAxis), domain: [0, Math.PI], ...statement }
    return { ...surface, basisCurve: half }
}

/**
 * Tests whether a profile runs from one point of the axis to another one. The surface of revolution then closes without any edge.
 * @param {object} surface Surface of revolution.
 * @param {number} tolerance Distance from the axis below which a point lies on it.
 * @returns {boolean} Whether both ends of a limited profile lie on the axis at different places.
 */
export function closesAtAxis({ basisCurve: profile, origin, zAxis }, tolerance) {
    if (!profile.domain?.every(Number.isFinite)) {
        return false
    }
    const ends = profile.domain.map((parameter) => Vector3.subtract(CurveGeometry.evaluatePoint(profile, parameter), origin))
    return (
        ends.every((end) => Math.hypot(...Vector3.cross(end, zAxis)) <= tolerance) &&
        Math.abs(Vector3.dot(Vector3.subtract(ends[1], ends[0]), zAxis)) > tolerance
    )
}

/**
 * Applies rectangular trimming to a surface of revolution. The first parameter turns the profile around the axis, the second one runs
 * along the profile.
 * @param {object} source Surface of revolution.
 * @param {object} entity STEP rectangular trim.
 * @returns {object} Surface of revolution with the limits of the trim.
 */
export function describeRevolutionTrim(source, entity) {
    const angleScale = Number(entity.planeAngleUnitScale) || 1
    const [uFirst, uLast, vFirst, vLast] = entity.linkedArgs.slice(2, 6).map(Number)
    const senses = [6, 7].map((index) => entity.linkedArgs[index] !== '.F.' && entity.linkedArgs[index] !== false)
    // The trim counts from the start of the stated curve.
    const profile = source.basisCurve.statedProfile ?? source.basisCurve
    const period = resolveProfilePeriod(profile)
    // An open profile runs backwards between limits in descending order.
    const isReversed = senses[0] !== (period || vFirst < vLast ? senses[1] : !senses[1])
    const uDomain = trimPeriodic([uFirst * angleScale, uLast * angleScale], [0, Math.PI * 2])
    const profileScale = isConicProfile(profile) ? angleScale : 1
    const vRange = [vFirst * profileScale, vLast * profileScale]
    const vDomain = period ? trimPeriodic(vRange, period) : [Math.min(...vRange), Math.max(...vRange)]
    // Reversing one of both directions turns the normal around, like the opposite axis does.
    const direction = isReversed ? { yAxis: source.yAxis.map((value) => -value), zAxis: source.zAxis.map((value) => -value) } : null
    return {
        ...source,
        basisCurve: source.basisCurve.statedProfile ? limitToHalf(profile, source.zAxis, vDomain) : profile,
        ...direction,
        uDomain: isReversed ? [Math.PI * 2 - uDomain[1], Math.PI * 2 - uDomain[0]] : uDomain,
        vDomain
    }
}

/**
 * Limits a whole circle or ellipse that turns around one of its diameters to the half that a trim covers.
 * @param {object} profile Whole curve.
 * @param {number[]} zAxis Unit direction of the axis.
 * @param {number[]} range First and last parameter of the trim.
 * @returns {object} The half between two points of the axis that contains the middle of the trim.
 */
function limitToHalf(profile, zAxis, [first, last]) {
    const end = Math.atan2(Vector3.dot(profile.yAxis, zAxis), Vector3.dot(profile.xAxis, zAxis))
    const start = end + Math.floor((0.5 * (first + last) - end) / Math.PI) * Math.PI
    return { ...profile, domain: [start, start + Math.PI] }
}

/**
 * Returns the surface whose parameters limit a face.
 * @param {object} surface Support descriptor.
 * @returns {object} Swept surface of a line that forms a plane, cone or cylinder, otherwise the surface itself.
 */
export function resolveParameterSurface(surface) {
    return surface.parameterSurface ?? surface.sourceSurfaceOfRevolution ?? surface
}

/**
 * Places a trim within one period of a closed direction.
 * @param {[number, number]} range First and last parameter of the trim.
 * @param {[number, number]} domain Natural range of the closed direction.
 * @returns {[number, number]} Increasing range.
 */
function trimPeriodic([first, last], domain) {
    return adjustPeriodicParameterRange([first, last], domain, Math.min(Math.abs(last - first) / 2, 1e-9))
}

/**
 * Tests whether the parameter of a profile is an angle.
 * @param {object} profile Profile descriptor.
 * @returns {boolean} Whether it is a circle or an ellipse.
 */
function isConicProfile(profile) {
    return profile?.type === 'circle' || profile?.type === 'ellipse'
}

/**
 * Resolves the range in which a profile repeats.
 * @param {object} profile Profile descriptor.
 * @returns {number[]|null} Natural range of a closed profile, otherwise null.
 */
function resolveProfilePeriod(profile) {
    if (profile.periodic || profile.parameterPeriodic) {
        return profile.domain
    }
    const [first, last] = profile.domain ?? [0, Math.PI * 2]
    return isConicProfile(profile) && last - first > Math.PI * 2 - 1e-9 ? [first, last] : null
}

/**
 * Resolves the parameter rectangle that a face without edges covers.
 * @param {object|null} surface Support descriptor of the face.
 * @returns {{surface: object, domains: number[][]}|null} Surface whose parameters limit the face, with its first and last parameter in U
 *     and V. A line that sweeps a plane, cone or cylinder has the limits of the profile. The result is null for an unlimited surface.
 */
export function resolveNaturalRectangle(surface) {
    const source = surface && resolveParameterSurface(surface)
    let limits = [null, null]
    if (source?.type === 'surface_of_revolution') {
        const profile = source.basisCurve
        limits = [[0, Math.PI * 2], profile?.domain ?? (isConicProfile(profile) ? [0, Math.PI * 2] : null)]
    } else if (source?.type === 'sphere') {
        limits = [
            [0, Math.PI * 2],
            [-Math.PI / 2, Math.PI / 2]
        ]
    } else if (source?.type === 'torus') {
        limits = [
            [0, Math.PI * 2],
            [0, Math.PI * 2]
        ]
    }
    const domains = [source?.uDomain ?? limits[0], source?.vDomain ?? limits[1]]
    return domains.every((domain) => isFiniteDomain(domain) && domain[1] > domain[0]) ? { surface: source, domains } : null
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

/**
 * Describes the plane that a straight profile sweeps. The line has no natural ends, so a face can lie anywhere along it.
 * @param {object} surface Surface descriptor. The parameters of an extrusion can have limits.
 * @returns {object} Plane without limits that keeps the extrusion for a face without edges. Any other surface, also a line along its own
 *     path, stays as it is.
 */
export function describeSweptPlane(surface) {
    if (surface.type !== 'linear_extrusion' || surface.basisCurve.type !== 'line') {
        return surface
    }
    const xAxis = Vector3.normalize(surface.basisCurve.direction)
    const normal = Vector3.cross(xAxis, surface.extrusionVector)
    // The path is a unit vector as well, so this is the sine of the angle between both.
    if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-12) {
        return surface
    }
    const zAxis = Vector3.normalize(normal)
    return { type: 'plane', origin: surface.basisCurve.origin, xAxis, yAxis: Vector3.cross(zAxis, xAxis), zAxis, parameterSurface: surface }
}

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
    const support = describeSurface(entity.linkedArgs?.[1])
    const distance = Number(entity.linkedArgs?.[2])
    if (!support || !Number.isFinite(distance)) {
        return null
    }
    if (distance === 0 && !entity.faceTransfer) {
        return support
    }
    const basis = describeSweptPlane(support)
    if (distance === 0) {
        return basis
    }
    if (basis.type === 'bspline_surface') {
        return describeBilinearPlanarOffset(basis, distance)
    }
    if (basis.type !== 'plane') {
        return null
    }
    const shift = Vector3.scale(basis.zAxis, distance)
    const plane = { ...basis, origin: Vector3.add(basis.origin, shift) }
    const source = basis.parameterSurface
    if (source) {
        const basisCurve = { ...source.basisCurve, origin: Vector3.add(source.basisCurve.origin, shift) }
        plane.parameterSurface = { ...source, ...(source.origin ? { origin: Vector3.add(source.origin, shift) } : {}), basisCurve }
    }
    return plane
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

// Infinite parameter test accepts half of infinity cutoff.
const INFINITE_PARAMETER = 1e100

// Basis curves whose 3D curve parameter range is unbounded until a trimmed curve limits it.
const UNBOUNDED_PROFILES = new Set(['line', 'parabola', 'hyperbola'])

/**
 * Tests whether the support has an unbounded parameter domain during face repair.
 *
 * Surface parameter bounds reports infinite limits for planes, cylinders, cones and linear extrusions, and for
 * surfaces of revolution whose meridian is unbounded. Only a rectangularly trimmed surface limits them.
 * Natural boundary insertion builds natural boundaries for an empty face on a finite support and leaves it without
 * wires otherwise, and surface bounding box expansion opens the bounding box of such a face.
 * @param {object|null} surface Support descriptor of the transferred face.
 * @returns {boolean} Whether a face without wires keeps an infinite parameter range on this support.
 */
export function hasInfiniteParameterDomain(surface) {
    switch (surface?.type) {
        case 'plane':
        case 'cylinder':
        case 'cone':
        case 'linear_extrusion': {
            if (isFiniteDomain(surface.uDomain) && isFiniteDomain(surface.vDomain)) {
                return false
            }
            // A line that sweeps a plane, cylinder or cone can carry the trim of its source curve.
            return !resolveNaturalRectangle(surface)
        }
        case 'surface_of_revolution':
            return (
                UNBOUNDED_PROFILES.has(surface.basisCurve?.type) &&
                !isFiniteDomain(surface.basisCurve.domain) &&
                !(isFiniteDomain(surface.uDomain) && isFiniteDomain(surface.vDomain))
            )
        default:
            return false
    }
}

/**
 * Tests one parameter interval against infinite parameter test.
 * @param {number[]|null|undefined} domain First and last parameter, when the support stores them.
 * @returns {boolean} Whether both limits exist and are finite.
 */
function isFiniteDomain(domain) {
    return domain?.length === 2 && Math.abs(domain[0]) < INFINITE_PARAMETER && Math.abs(domain[1]) < INFINITE_PARAMETER
}
