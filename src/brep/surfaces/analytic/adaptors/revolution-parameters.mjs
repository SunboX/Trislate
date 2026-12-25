import { CircularCurveParameters } from '../../../curves/curve-projection.mjs'
import { Trigonometry, InverseTrigonometry } from '../numeric/elementary-functions.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { CurveGeometry } from '../vector-utils.mjs'

/**
 * Normalizes a coordinate triple with its explicit square-root arithmetic.
 * @param {number[]} vector Nonzero direction.
 * @returns {number[]} Unit direction.
 */
function toUnitLength(vector) {
    const length = Math.sqrt(Vector3.dot(vector, vector))
    return vector.map((value) => value / length)
}

/**
 * Computes the signed angle between two directions after normalizing them.
 * @param {number[]} first Direction with the angle zero.
 * @param {number[]} second Direction to measure.
 * @param {number[]} axis Direction around which the angle grows counterclockwise.
 * @returns {number} Angle from -PI to PI.
 */
function angleAround(first, second, axis) {
    return CircularCurveParameters.directionAngleWithReference(toUnitLength(first), toUnitLength(second), toUnitLength(axis))
}

/**
 * Splits a vector into its parts perpendicular to and along the axis of revolution.
 * @param {number[]} vector Direction, or the offset of a point from the origin of the axis.
 * @param {number[]} axis Unit direction of the axis.
 * @returns {{radial: number[], radius: number, height: number}} Perpendicular part, its length and the height along the axis.
 */
function splitAtAxis(vector, axis) {
    const height = Vector3.dot(vector, axis)
    const radial = vector.map((value, i) => value - height * axis[i])
    return { radial, radius: Math.sqrt(Vector3.dot(radial, radial)), height }
}

/** Evaluates line-based revolved geometry and its parameter mapping. */
export class LineRevolutionGeometry {
    // Axis products [a, b, c, ab, ac, bc, xx, yy, zz] from #axisCoefficients() for one rotation.
    static #axisScratch = new Float64Array(9)
    // 3D transformation rows and translation [xx, xy, xz, yx, yy, yz, zx, zy, zz, tx, ty, tz] for one rotation.
    static #rotationScratch = new Float64Array(12)
    // sinCosInto() result for the rotation angle, read immediately by #prepareRotation().
    static #trigonometry = new Float64Array(2)
    // Placement of derivative-vector rotations; 3D transformation adds its signed-zero translation.
    static #zeroOrigin = Object.freeze([0, 0, 0])

    /**
     * Rotates an XYZ point about the support's axis.
     * @param {{origin: number[], zAxis: number[]}} surface Revolution axis location and direction in working coordinates.
     * @param {number[]} point XYZ to rotate in the same coordinate system.
     * @param {number} angle Revolution parameter in radians.
     * @returns {number[]} Independently owned rotated point.
     */
    static rotateRevolutionPoint(surface, point, angle) {
        const axis = LineRevolutionGeometry.#axisScratch
        const rotation = LineRevolutionGeometry.#rotationScratch
        LineRevolutionGeometry.#axisCoefficients(surface.zAxis, axis)
        LineRevolutionGeometry.#prepareRotation(surface.origin, axis, angle, rotation)
        return LineRevolutionGeometry.#transformPoint(rotation, point)
    }

    /**
     * Applies one 3D transformation to a row of meridian samples or to all poles of a constant-U isoline curve.
     * @param {{origin: number[], zAxis: number[]}} surface Revolution axis in working coordinates.
     * @param {number[][]} points Meridian points in curve or grid order.
     * @param {number} angle Shared revolution parameter in radians.
     * @returns {number[][]} Independent rotated points in the same order.
     */
    static rotateRevolutionMeridian(surface, points, angle) {
        const axis = LineRevolutionGeometry.#axisCoefficients(surface.zAxis, new Float64Array(9))
        const rotation = LineRevolutionGeometry.#prepareRotation(surface.origin, axis, angle, new Float64Array(12))
        return points.map((point) => LineRevolutionGeometry.#transformPoint(rotation, point))
    }

    /**
     * Multiplies by the linear part of the transform before adding the translation.
     * @param {Float64Array} rotation Rows and translation written by #prepareRotation().
     * @param {number[]} point XYZ in the same coordinate system as the axis.
     * @returns {number[]} Rotated XYZ in a new array.
     */
    static #transformPoint(rotation, point) {
        const x = point[0]
        const y = point[1]
        const z = point[2]
        return [
            rotation[0] * x + rotation[1] * y + rotation[2] * z + rotation[9],
            rotation[3] * x + rotation[4] * y + rotation[5] * z + rotation[10],
            rotation[6] * x + rotation[7] * y + rotation[8] * z + rotation[11]
        ]
    }

    /**
     * Builds the rotation matrix and its translation in component order.
     * @param {{origin: number[], zAxis: number[]}} surface Revolution axis location and direction.
     * @param {number} angle Revolution parameter in radians.
     * @returns {{matrix: number[][], translation: number[]}} Independently owned transform.
     */
    static buildRevolutionRotation(surface, angle) {
        const axis = LineRevolutionGeometry.#axisScratch
        const rotation = LineRevolutionGeometry.#rotationScratch
        LineRevolutionGeometry.#axisCoefficients(surface.zAxis, axis)
        LineRevolutionGeometry.#prepareRotation(surface.origin, axis, angle, rotation)
        return {
            matrix: [
                [rotation[0], rotation[1], rotation[2]],
                [rotation[3], rotation[4], rotation[5]],
                [rotation[6], rotation[7], rotation[8]]
            ],
            translation: [rotation[9], rotation[10], rotation[11]]
        }
    }

    /**
     * Captures a fixed oriented axis for a series of independent point rotations about the same placed axis.
     * @param {{origin: number[], zAxis: number[]}} surface Revolution axis location and direction in working coordinates.
     * @returns {function(number[], number): number[]} Evaluates a point and angle using the captured placement and returns a fresh XYZ point.
     */
    static preparePointRotation(surface) {
        const axis = LineRevolutionGeometry.#axisCoefficients(surface.zAxis, new Float64Array(9))
        const origin = surface.origin.slice()
        const rotation = new Float64Array(12)
        return (point, angle) =>
            LineRevolutionGeometry.#transformPoint(LineRevolutionGeometry.#prepareRotation(origin, axis, angle, rotation), point)
    }

    /**
     * Normalizes the axis and computes component products before multiplying by 1 − cos(angle).
     * @param {number[]} axis Direction of the placed revolution axis.
     * @param {Float64Array} target Receives the angle-independent coefficients `[a, b, c, ab, ac, bc, xx, yy, zz]`.
     * @returns {Float64Array} The filled `target`.
     */
    static #axisCoefficients(axis, target) {
        const length = Math.sqrt(Vector3.dot(axis, axis))
        const a = axis[0] / length
        const b = axis[1] / length
        const c = axis[2] / length
        target[0] = a
        target[1] = b
        target[2] = c
        target[3] = a * b
        target[4] = a * c
        target[5] = b * c
        target[6] = -(b * b + c * c)
        target[7] = -(a * a + c * c)
        target[8] = -(a * a + b * b)
        return target
    }

    /**
     * Computes the rows and translation of rotation construction in arithmetic order.
     * #transformPoint() then applies them in point transformation order; forming a radius about the
     * origin first would change rounding and signed zero.
     * @param {number[]} origin Placed axis origin in working coordinates.
     * @param {Float64Array} axis Normalized axis products from #axisCoefficients().
     * @param {number} angle Rotation in radians.
     * @param {Float64Array} target Receives `[xx, xy, xz, yx, yy, yz, zx, zy, zz, tx, ty, tz]`.
     * @returns {Float64Array} The filled `target`.
     */
    static #prepareRotation(origin, axis, angle, target) {
        const trigonometry = LineRevolutionGeometry.#trigonometry
        Trigonometry.sinCosInto(angle, trigonometry, 0)
        const sine = trigonometry[0]
        const complement = 1 - trigonometry[1]
        const a = axis[0]
        const b = axis[1]
        const c = axis[2]
        const ab = axis[3]
        const ac = axis[4]
        const bc = axis[5]
        const xx = 1 + complement * axis[6]
        const xy = complement * ab - sine * c
        const xz = complement * ac + sine * b
        const yx = complement * ab + sine * c
        const yy = 1 + complement * axis[7]
        const yz = complement * bc - sine * a
        const zx = complement * ac - sine * b
        const zy = complement * bc + sine * a
        const zz = 1 + complement * axis[8]
        const dx = -origin[0]
        const dy = -origin[1]
        const dz = -origin[2]
        target[0] = xx
        target[1] = xy
        target[2] = xz
        target[3] = yx
        target[4] = yy
        target[5] = yz
        target[6] = zx
        target[7] = zy
        target[8] = zz
        target[9] = xx * dx + xy * dy + xz * dz + origin[0]
        target[10] = yx * dx + yy * dy + yz * dz + origin[1]
        target[11] = zx * dx + zy * dy + zz * dz + origin[2]
        return target
    }

    /**
     * Projects analytically onto a surface generated by revolving a coplanar line.
     * It removes axial and meridian-normal components from the original point, obtains U with
     * a signed angle, rotates the point, then projects it onto the generating line.
     * @param {object} surface Line revolution in one consistent working coordinate system.
     * @param {number[]} point Point in that coordinate system.
     * @returns {number[]|null} Closest U and V, or an unsupported/degenerate revolution.
     */
    static projectLineRevolutionParameters(surface, point) {
        if (surface.basisCurve?.type !== 'line') {
            return null
        }
        const axis = surface.zAxis
        const direction = surface.basisCurve.direction
        const normal = Vector3.cross(axis, direction)
        if (Vector3.dot(normal, normal) < 1e-24) {
            return null
        }
        const z = toUnitLength(normal)
        // Analytic solvability test for a surface of revolution requires the revolution axis
        // to lie in the basis-curve plane within 100 times the angular tolerance, tested in squared units.
        const planeDistance = Vector3.dot(Vector3.subtract(surface.origin, surface.basisCurve.origin), z)
        if (planeDistance * planeDistance >= 1e-20) {
            return null
        }
        const delta = Vector3.subtract(point, surface.origin)
        const axial = Vector3.dot(delta, axis)
        const pp = point.map((value, index) => value + axis[index] * -axial)
        const ppDelta = Vector3.subtract(pp, surface.origin)
        const normalDistance = Vector3.dot(ppDelta, z)
        const ppp = Math.abs(normalDistance) <= Number.MIN_VALUE ? pp : pp.map((value, index) => value + z[index] * -normalDistance)
        const pppDelta = Vector3.subtract(ppp, surface.origin)
        const squaredRadius = Vector3.dot(ppDelta, ppDelta)
        if (squaredRadius < 1e-14) {
            return null
        }
        // Less than 1e-7 beside the quarter turn counts as a quarter. Next to a tip, such a distance is a large angle.
        const isQuarter = Vector3.dot(pppDelta, pppDelta) < 1e-14 * Math.min(1, squaredRadius)
        let u = Math.abs(normalDistance) <= Number.MIN_VALUE ? 0 : isQuarter ? Math.PI / 2 : angleAround(pppDelta, ppDelta, axis)
        // The start of the line, turned by a quarter, tells the side of the axis on which the line lies. A line that starts on the axis
        // lies on the side to which it runs.
        const quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, surface.basisCurve.origin, Math.PI / 2)
        let quarterDelta = Vector3.subtract(quarter, surface.origin)
        if (Vector3.dot(quarterDelta, quarterDelta) <= Number.MIN_VALUE) {
            quarterDelta = LineRevolutionGeometry.rotateRevolutionPoint({ ...surface, origin: [0, 0, 0] }, direction, Math.PI / 2)
        }
        if (u !== Math.PI / 2 && angleAround(pppDelta, quarterDelta, axis) < 0) {
            u += Math.PI
        }
        let best = null
        const firstUnrotated = LineRevolutionGeometry.rotateRevolutionPoint(surface, point, -u)
        // Distance extrema on a surface of revolution reuses P1 for its opposite extremum: rotate the already
        // unrotated point by pi. Recomputing a -(U + pi) rotation changes low V bits.
        const extremaPoints = [firstUnrotated, LineRevolutionGeometry.rotateRevolutionPoint(surface, firstUnrotated, Math.PI)]
        for (let index = 0; index < extremaPoints.length; index += 1) {
            const candidateU = u + index * Math.PI
            const unrotated = extremaPoints[index]
            const v = Vector3.dot(Vector3.subtract(unrotated, surface.basisCurve.origin), direction)
            const basis = surface.basisCurve.origin.map((value, index) => direction[index] * v + value)
            const evaluated = LineRevolutionGeometry.rotateRevolutionPoint(surface, basis, candidateU)
            const residual = Vector3.subtract(evaluated, point)
            const distance = Vector3.dot(residual, residual)
            if (!best || distance < best.distance) {
                best = { u: candidateU, v, distance }
            }
        }
        while (best.u < 0) {
            best.u += Math.PI * 2
        }
        while (best.u > Math.PI * 2) {
            best.u -= Math.PI * 2
        }
        return [best.u, best.v]
    }

    /**
     * Projects onto any turned line.
     * @param {object} surface Line revolution in one consistent working coordinate system.
     * @param {number[]} point Point in that coordinate system.
     * @param {number} [axisAngle=0] Angle for a point on the axis, which is equally far from all angles.
     * @param {number} [tolerance=0] Distance from the axis up to which a point lies on it. Without it, only rounding errors count.
     * @returns {number[]|null} Closest U and V, or null for another profile.
     */
    static projectOntoLine(surface, point, axisAngle = 0, tolerance = 0) {
        if (surface.basisCurve?.type !== 'line') {
            return null
        }
        const coplanar = LineRevolutionGeometry.projectLineRevolutionParameters(surface, point)
        return coplanar ?? LineRevolutionGeometry.#projectBetweenRings(surface, point, axisAngle, tolerance)
    }

    /**
     * Projects onto a turned line wherever it lies.
     * A line that passes the axis at a distance forms a hyperboloid or a plane with a round hole, and a line along the axis forms a cylinder.
     * A rotation keeps the distance to the axis and the height along it, so the closest point minimizes the distance in these two
     * coordinates. The surface widens evenly from its narrowest ring to both sides. The closest point lies on the side of the target. There,
     * the slope of the squared distance along the line changes its sign only once.
     * @param {object} surface Line revolution with a unit axis and a unit line direction.
     * @param {number[]} point Point in the coordinates of the surface.
     * @param {number} axisAngle Angle for a point on the axis.
     * @param {number} tolerance Distance from the axis up to which a point lies on it.
     * @returns {number[]} Closest U and V.
     */
    static #projectBetweenRings(surface, point, axisAngle, tolerance) {
        const { origin, zAxis, basisCurve } = surface
        const target = splitAtAxis(Vector3.subtract(point, origin), zAxis)
        const start = splitAtAxis(Vector3.subtract(basisCurve.origin, origin), zAxis)
        const { radial: widening, height: climb } = splitAtAxis(basisCurve.direction, zAxis)
        const growth = Vector3.dot(widening, widening)
        const narrowest = growth > 1e-24 ? -Vector3.dot(start.radial, widening) / growth : 0
        const waist = start.radial.map((value, i) => value + narrowest * widening[i])
        const rise = climb * (target.height - start.height - narrowest * climb)
        let lower = 0
        let upper = Math.abs(rise) + target.radius * Math.sqrt(growth)
        for (let iteration = 0; iteration < MERIDIAN_SEARCH_ITERATIONS; iteration += 1) {
            const middle = (lower + upper) / 2
            const radius = Math.sqrt(Vector3.dot(waist, waist) + growth * middle * middle)
            if ((middle - Math.abs(rise)) * radius < target.radius * growth * middle) {
                lower = middle
            } else {
                upper = middle
            }
        }
        const distance = ((rise < 0 ? -1 : 1) * (lower + upper)) / 2
        const radial = waist.map((value, i) => value + distance * widening[i])
        const isOnAxis = target.radius <= Math.max(tolerance, 1e-12 * Math.abs(target.height))
        const u = isOnAxis || !radial.some(Boolean) ? axisAngle : angleAround(radial, target.radial, zAxis)
        return [u < 0 ? u + TAU : u, narrowest + distance]
    }

    /**
     * Applies Newton surface projection for a cached line-revolution endpoint.
     * @param {object} surface Revolution in working coordinates.
     * @param {number[]} point 3D endpoint.
     * @param {number[]} seed Previously accepted UV of the shared endpoint.
     * @param {{precision?: number}} [options={}] Working projection precision.
     * @returns {number[]} Refined UV, or the independent projection when Newton fails.
     */
    static refineLineRevolutionParameters(surface, point, seed, options = {}) {
        let u = seed[0]
        let v = seed[1]
        const direction = surface.basisCurve.direction
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        // Use the angular parameter tolerance for revolution U
        // and the normalized basis line's length resolution for V.
        const uResolution = precision * 0.01
        const vDomain = surface.basisCurve.domain ?? [-Infinity, Infinity]
        const basisOrigin = surface.basisCurve.origin
        const origin = surface.origin
        const zAxis = surface.zAxis
        const firstBasis = basisOrigin.map((value, axis) => direction[axis] * v + value)
        const firstEvaluated = LineRevolutionGeometry.rotateRevolutionPoint(surface, firstBasis, u)
        const firstSquaredResidual = Vector3.squareDistance(point, firstEvaluated)
        /**
         * Projects the point independently when Newton reports failure.
         * @returns {number[]} Independent projection. A point on the axis keeps the angle of the seed.
         */
        const fallback = () => LineRevolutionGeometry.projectOntoLine(surface, point, seed[0], precision)
        // The point and the derivative vectors share one 3D transformation rotation per iterate. Derivatives
        // rotate about a placement at the origin, as the former {...surface, origin: [0, 0, 0] } did.
        const axis = LineRevolutionGeometry.#axisCoefficients(zAxis, new Float64Array(9))
        const pointRotation = new Float64Array(12)
        const vectorRotation = new Float64Array(12)
        // The mixed derivative rotates the cross product of the axis and the line direction.
        const twistX = zAxis[1] * direction[2] - zAxis[2] * direction[1]
        const twistY = zAxis[2] * direction[0] - zAxis[0] * direction[2]
        const twistZ = zAxis[0] * direction[1] - zAxis[1] * direction[0]
        for (let iteration = 0; iteration < 25; iteration += 1) {
            LineRevolutionGeometry.#prepareRotation(origin, axis, u, pointRotation)
            LineRevolutionGeometry.#prepareRotation(LineRevolutionGeometry.#zeroOrigin, axis, u, vectorRotation)
            const p = pointRotation
            const r = vectorRotation
            // Scalar locals replay the former Vector3 helper and map() expressions component by component.
            const basisX = direction[0] * v + basisOrigin[0]
            const basisY = direction[1] * v + basisOrigin[1]
            const basisZ = direction[2] * v + basisOrigin[2]
            const evaluatedX = p[0] * basisX + p[1] * basisY + p[2] * basisZ + p[9]
            const evaluatedY = p[3] * basisX + p[4] * basisY + p[5] * basisZ + p[10]
            const evaluatedZ = p[6] * basisX + p[7] * basisY + p[8] * basisZ + p[11]
            const radialX = basisX - origin[0]
            const radialY = basisY - origin[1]
            const radialZ = basisZ - origin[2]
            // dU rotates axis x radial.
            const tangentX = zAxis[1] * radialZ - zAxis[2] * radialY
            const tangentY = zAxis[2] * radialX - zAxis[0] * radialZ
            const tangentZ = zAxis[0] * radialY - zAxis[1] * radialX
            const duX = r[0] * tangentX + r[1] * tangentY + r[2] * tangentZ + r[9]
            const duY = r[3] * tangentX + r[4] * tangentY + r[5] * tangentZ + r[10]
            const duZ = r[6] * tangentX + r[7] * tangentY + r[8] * tangentZ + r[11]
            const dvX = r[0] * direction[0] + r[1] * direction[1] + r[2] * direction[2] + r[9]
            const dvY = r[3] * direction[0] + r[4] * direction[1] + r[5] * direction[2] + r[10]
            const dvZ = r[6] * direction[0] + r[7] * direction[1] + r[8] * direction[2] + r[11]
            // Second-order evaluation of a surface of revolution uses this dot/subtract expression;
            // the algebraically equivalent double cross changes derivative low bits.
            const axial = zAxis[0] * radialX + zAxis[1] * radialY + zAxis[2] * radialZ
            const curvatureX = axial * zAxis[0] - radialX
            const curvatureY = axial * zAxis[1] - radialY
            const curvatureZ = axial * zAxis[2] - radialZ
            const duuX = r[0] * curvatureX + r[1] * curvatureY + r[2] * curvatureZ + r[9]
            const duuY = r[3] * curvatureX + r[4] * curvatureY + r[5] * curvatureZ + r[10]
            const duuZ = r[6] * curvatureX + r[7] * curvatureY + r[8] * curvatureZ + r[11]
            const duvX = r[0] * twistX + r[1] * twistY + r[2] * twistZ + r[9]
            const duvY = r[3] * twistX + r[4] * twistY + r[5] * twistZ + r[10]
            const duvZ = r[6] * twistX + r[7] * twistY + r[8] * twistZ + r[11]
            const normalX = duY * dvZ - duZ * dvY
            const normalY = duZ * dvX - duX * dvZ
            const normalZ = duX * dvY - duY * dvX
            const normalSquared = normalX * normalX + normalY * normalY + normalZ * normalZ
            if (normalSquared < 1e-10 || !Number.isFinite(normalSquared)) {
                return fallback()
            }
            const residualX = point[0] - evaluatedX
            const residualY = point[1] - evaluatedY
            const residualZ = point[2] - evaluatedZ
            const rSuu = residualX * duuX + residualY * duuY + residualZ * duuZ
            const rSuv = residualX * duvX + residualY * duvY + residualZ * duvZ
            const dvSquared = dvX * dvX + dvY * dvY + dvZ * dvZ
            const duDotDv = duX * dvX + duY * dvY + duZ * dvZ
            const determinant = -normalSquared + dvSquared * rSuu - 2 * rSuv * duDotDv + rSuv * rSuv
            if (Math.abs(determinant) < 1e-10) {
                return fallback()
            }
            const reciprocal = 1 / determinant
            // (normal x dv) - dv rSuv, and (du x normal) + dv rSuu - du rSuv.
            const uDirectionX = normalY * dvZ - normalZ * dvY - dvX * rSuv
            const uDirectionY = normalZ * dvX - normalX * dvZ - dvY * rSuv
            const uDirectionZ = normalX * dvY - normalY * dvX - dvZ * rSuv
            const vDirectionX = duY * normalZ - duZ * normalY + dvX * rSuu - duX * rSuv
            const vDirectionY = duZ * normalX - duX * normalZ + dvY * rSuu - duY * rSuv
            const vDirectionZ = duX * normalY - duY * normalX + dvZ * rSuu - duZ * rSuv
            const stepU = (residualX * uDirectionX + residualY * uDirectionY + residualZ * uDirectionZ) * reciprocal
            const stepV = (residualX * vDirectionX + residualY * vDirectionY + residualZ * vDirectionZ) * reciprocal
            u += stepU
            v += stepV
            // The solver tests the enlarged natural bounds after updating the iterate.
            // A negative periodic hint must fall back, even if its Newton step is tiny.
            if (u < -uResolution || u > Math.PI * 2 + uResolution || v < vDomain[0] - precision || v > vDomain[1] + precision) {
                return fallback()
            }
            if (Math.abs(stepU) + Math.abs(stepV) > Math.max(1e-12, (u + v) * 10e-16)) {
                continue
            }
            const squaredResidual = residualX * residualX + residualY * residualY + residualZ * residualZ
            if (squaredResidual > firstSquaredResidual) {
                return fallback()
            }
            const normalResidual = residualX * normalX + residualY * normalY + residualZ * normalZ
            if (squaredResidual - (normalResidual * normalResidual) / normalSquared > 1e-14) {
                return fallback()
            }
            return [u, v]
        }
        return fallback()
    }
}

/**
 * Applies spherical coordinate recovery, including its axis singularity and 3D transformation arithmetic.
 * @param {object} surface Spherical support with an orthonormal local frame.
 * @param {number[]} point World-space point.
 * @returns {number[]} U and V parameters.
 */
export function projectSphericalParameters(surface, point) {
    // 3D transformation first multiplies the point by the transposed frame, then adds the
    // inverse translation. Subtracting the origin before multiplication rounds differently.
    const coordinates = [surface.xAxis, surface.yAxis, surface.zAxis].map((axis) =>
        axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2] -
        (axis[0] * surface.origin[0] + axis[1] * surface.origin[1] + axis[2] * surface.origin[2])
    )
    const [x, y, z] = coordinates
    const radial = Math.sqrt(x * x + y * y)
    if (radial < 2.2250738585072014e-308) {
        return [0, z > 0 ? Math.PI / 2 : -Math.PI / 2]
    }
    let u = Trigonometry.atan2(y, x)
    // Angle normalization uses -machine precision before adding
    // a period. Smaller negative residues clamp to the opening seam instead.
    if (u < -Number.EPSILON) {
        u += Math.PI * 2
    }
    if (u < 0) {
        u = 0
    }
    return [u, Trigonometry.atan(z / radial)]
}

const TAU = Math.PI * 2
const MIN_UNIT_VECTOR_NORM = 2.2250738585072014e-308
// sinCosInto() result for one major angle; each use copies both values into locals at once.
const trigonometry = new Float64Array(2)
// unit direction results of one projection: the major direction at [0, 3), the tube radial at [3, 6) and
// the V reference at [6, 9). Every call writes a slot before reading it and retains nothing.
const directions = new Float64Array(9)

/**
 * Applies torus parameter recovery, including the spindle branch and unit direction angle arithmetic.
 *
 * Scalar operations preserve the component order of cross products, dot products and normalization.
 * The paired sine and cosine share one reduction and have the same rounding as the individual functions.
 *
 * @param {{majorRadius: number, minorRadius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Toroidal support with an orthonormal local frame.
 * @param {number[]} point Model-space point.
 * @returns {number[]} New U and V parameter pair.
 */
export function projectToroidalParameters(surface, point) {
    const { origin, xAxis, yAxis, zAxis } = surface
    // 3D transformation multiplies first and then adds its inverse translation. Moving the origin
    // subtraction inside the products changes low bits used by Delaunay decisions.
    const x = Vector3.dot(xAxis, point) - Vector3.dot(xAxis, origin)
    const y = Vector3.dot(yAxis, point) - Vector3.dot(yAxis, origin)
    const z = Vector3.dot(zAxis, point) - Vector3.dot(zAxis, origin)
    let u = Trigonometry.atan2(y, x)
    if (surface.majorRadius < surface.minorRadius) {
        Trigonometry.sinCosInto(u, trigonometry, 0)
        const cosine = trigonometry[1]
        const sine = trigonometry[0]
        const zSquared = z * z
        const radiusSquared = surface.minorRadius * surface.minorRadius
        const radialX = surface.majorRadius * cosine
        const radialY = surface.majorRadius * sine
        const minusX = x - radialX
        const minusY = y - radialY
        const plusX = x + radialX
        const plusY = y + radialY
        const first = minusX * minusX + minusY * minusY + zSquared - radiusSquared
        const second = plusX * plusX + plusY * plusY + zSquared - radiusSquared
        if (Math.abs(second) < Math.abs(first)) {
            u += Math.PI
        }
    }
    u = normalizeAngle(u)
    Trigonometry.sinCosInto(u, trigonometry, 0)
    const cosine = trigonometry[1]
    const sine = trigonometry[0]
    normalizeDirectionInto(cosine, sine, 0, directions, 0)
    const offsetX = x - surface.majorRadius * cosine
    const offsetY = y - surface.majorRadius * sine
    if (Math.sqrt(offsetX * offsetX + offsetY * offsetY + z * z) <= MIN_UNIT_VECTOR_NORM) {
        return [u, 0]
    }
    normalizeDirectionInto(offsetX, offsetY, z, directions, 3)
    const directionX = directions[0]
    const directionY = directions[1]
    const directionZ = directions[2]
    const tubeX = directions[3]
    const tubeY = directions[4]
    const tubeZ = directions[5]
    // Use the normalized cross product of the direction and Z, with the literal unit-Z components of the
    // former cross product so the signed zero and NaN propagation of each term is unchanged.
    normalizeDirectionInto(directionY * 1 - directionZ * 0, directionZ * 0 - directionX * 1, directionX * 0 - directionY * 0, directions, 6)
    const crossX = directionY * tubeZ - directionZ * tubeY
    const crossY = directionZ * tubeX - directionX * tubeZ
    const crossZ = directionX * tubeY - directionY * tubeX
    const cosineAngle = directionX * tubeX + directionY * tubeY + directionZ * tubeZ
    const sineAngle = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ)
    let v =
        cosineAngle > -0.70710678118655 && cosineAngle < 0.70710678118655
            ? InverseTrigonometry.acos(cosineAngle)
            : cosineAngle < 0
              ? Math.PI - InverseTrigonometry.asin(sineAngle)
              : InverseTrigonometry.asin(sineAngle)
    if (crossX * directions[6] + crossY * directions[7] + crossZ * directions[8] < 0) {
        v = -v
    }
    return [u, normalizeAngle(v)]
}

/**
 * Applies analytic surface evaluation's angle normalization without discarding positive seam residues.
 * @param {number} angle Angle in radians.
 * @returns {number} Angle wrapped into `[0, 2π]`, with tiny negative residues above `-Number.EPSILON` clamped to zero.
 */
function normalizeAngle(angle) {
    while (angle < -Number.EPSILON) {
        angle += TAU
    }
    while (angle > TAU) {
        angle -= TAU
    }
    return angle < 0 ? 0 : angle
}

/**
 * Normalizes three components with the order used by unit direction and writes them into caller-owned storage.
 * A vector whose squared length is exactly one is written unchanged, as the former array form returned it.
 * @param {number} x X component.
 * @param {number} y Y component.
 * @param {number} z Z component.
 * @param {Float64Array} target Receives the unit components at `offset`, `offset + 1` and `offset + 2`.
 * @param {number} offset First of the three consecutive elements written in `target`.
 * @returns {void}
 */
function normalizeDirectionInto(x, y, z, target, offset) {
    const squaredLength = x * x + y * y + z * z
    if (squaredLength === 1) {
        target[offset] = x
        target[offset + 1] = y
        target[offset + 2] = z
        return
    }
    const length = Math.sqrt(squaredLength)
    target[offset] = x / length
    target[offset + 1] = y / length
    target[offset + 2] = z / length
}

const MERIDIAN_SEARCH_SAMPLES = 64
const MERIDIAN_SEARCH_ITERATIONS = 60
const ANGULAR_RESOLUTION = 1e-9

/** Projects and refines parameters on a circular revolution. */
export class CircularRevolutionParameters {
    /**
     * Projects a coplanar circular meridian with distance extrema on a surface of revolution and analytic point-to-curve distance extrema.
     * Both meridian planes and both circle extrema participate in the minimum search.
     * Trimmed extrema use periodic clipping and its boundary-extremum test.
     * @param {object} surface Circular revolution in working coordinates.
     * @param {number[]} point Working point.
     * @param {{precision?: number}} [options={}] geometric analysis working precision.
     * @returns {number[]|null} Closest surface parameters, or null for another meridian or a point on the axis.
     */
    static projectOntoGeometry(surface, point, options = {}) {
        const curve = surface.basisCurve
        if (curve?.type !== 'circle') {
            return null
        }
        const axis = surface.zAxis
        const z = curve.zAxis
        // Test two axis points against the square of 100 times the angular tolerance.
        const axisPoint = surface.origin.map((value, i) => value + 100 * axis[i])
        if ([surface.origin, axisPoint].some((p) => Vector3.dot(Vector3.subtract(p, curve.origin), z) ** 2 >= 1e-20)) {
            return CircularRevolutionParameters.#projectOntoTiltedMeridian(surface, point)
        }
        const pp = point.map((value, i) => value + axis[i] * -Vector3.dot(Vector3.subtract(point, surface.origin), axis))
        const ppDelta = Vector3.subtract(pp, surface.origin)
        if (Vector3.dot(ppDelta, ppDelta) <= 1e-14) {
            return null
        }
        const normalDistance = Vector3.dot(ppDelta, z)
        const ppp = Math.abs(normalDistance) <= Number.MIN_VALUE ? pp : pp.map((value, i) => value + z[i] * -normalDistance)
        const pppDelta = Vector3.subtract(ppp, surface.origin)
        let u =
            Math.abs(normalDistance) <= Number.MIN_VALUE ? 0 : Vector3.dot(pppDelta, pppDelta) <= 1e-14 ? Math.PI / 2 : angleAround(pppDelta, ppDelta, axis)
        let quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, 0).point, Math.PI / 2)
        if (u !== Math.PI / 2) {
            if (Math.sqrt(Vector3.dot(Vector3.subtract(quarter, surface.origin), Vector3.subtract(quarter, surface.origin))) <= Number.MIN_VALUE) {
                quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, (curve.domain?.[1] ?? Math.PI * 2) / 10).point, Math.PI / 2)
            }
            if (angleAround(pppDelta, Vector3.subtract(quarter, surface.origin), axis) < 0) {
                u += Math.PI
            }
        }
        const first = LineRevolutionGeometry.rotateRevolutionPoint(surface, point, -u)
        const points = [first, LineRevolutionGeometry.rotateRevolutionPoint(surface, first, Math.PI)]
        let best = null
        const naturalDomain = curve.domain ?? [0, Math.PI * 2]
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const ratio = precision / (2 * curve.radius)
        const extension = Math.min((naturalDomain[1] - naturalDomain[0]) / 100, ratio <= 1 ? 2 * Math.asin(ratio) : Math.PI * 2)
        const domain = [naturalDomain[0] - extension, naturalDomain[1] + extension]
        for (const [index, projected] of points.entries()) {
            // Point projection initializes point-to-surface distance extrema with parameter tolerance in both axes.
            const minimum = CircularCurveParameters.projectPointParameterInRange(curve, projected, 0, Math.PI * 2, 1e-9)
            if (minimum === null) {
                continue
            }
            // Analytic curve distance extrema emits its minimum followed by the opposite maximum.
            const opposite = minimum < Math.PI ? minimum + Math.PI : minimum - Math.PI
            for (const [extremumIndex, parameter] of [minimum, opposite].entries()) {
                const upper = parameter > domain[1]
                const lower = parameter < domain[0]
                let v = parameter
                if (upper) {
                    v = CircularRevolutionParameters.#inPeriod(parameter, domain[0], domain[0] + Math.PI * 2)
                    if (v > domain[1]) {
                        v -= Math.PI * 2
                        if (v + 1e-9 < domain[0]) {
                            v = domain[1]
                        } else if (v < domain[0]) {
                            v = domain[0]
                        }
                    }
                } else if (lower) {
                    v = CircularRevolutionParameters.#inPeriod(parameter, domain[1] - Math.PI * 2, domain[1])
                    if (v < domain[0]) {
                        v += Math.PI * 2
                        if (v - 1e-9 > domain[1]) {
                            v = domain[0]
                        } else if (v > domain[1]) {
                            v = domain[1]
                        }
                    }
                }
                const candidateU = u + index * Math.PI
                const evaluated = LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, v).point, candidateU)
                const residual = Vector3.subtract(evaluated, point)
                const distance = Vector3.dot(residual, residual)
                if (upper || lower) {
                    // Distance extremum test on a surface of revolution probes one unit on either side
                    // in U and one unit toward the interior in V after clipping.
                    const probes = [[candidateU + 1, v], [candidateU - 1, v], [candidateU, upper ? v - 1 : v + 1]]
                    if (!probes.every(([pu, pv]) => {
                        const r = Vector3.subtract(LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, pv).point, pu), point)
                        return extremumIndex === 0 ? distance < Vector3.dot(r, r) : distance > Vector3.dot(r, r)
                    })) {
                        continue
                    }
                }
                if (!best || distance < best.distance) {
                    best = { u: candidateU, v, distance }
                }
            }
        }
        if (!best) {
            return null
        }
        while (best.u < 0) {
            best.u += Math.PI * 2
        }
        while (best.u > Math.PI * 2) {
            best.u -= Math.PI * 2
        }
        return [best.u, best.v]
    }

    /**
     * Projects onto a revolution whose axis leaves the plane of the circle.
     * A rotation keeps the distance to the axis and the height along it. The closest point therefore minimizes the
     * distance in these two coordinates over the circle, and the rotation angle follows from the directions around the axis.
     * @param {object} surface Circular revolution in working coordinates.
     * @param {number[]} point Working point.
     * @returns {number[]} Closest surface parameters.
     */
    static #projectOntoTiltedMeridian(surface, point) {
        const { origin, zAxis, basisCurve } = surface
        const target = splitAtAxis(Vector3.subtract(point, origin), zAxis)
        /**
         * Measures how the squared distance to the target changes along the circle.
         * @param {number} v Circle parameter.
         * @returns {{distance: number, slope: number, radial: number[]}} Squared distance, half its derivative and the radial offset from the axis.
         */
        const measure = (v) => {
            const circle = CircularRevolutionParameters.#circleState(basisCurve, v)
            const { radial, radius, height } = splitAtAxis(Vector3.subtract(circle.point, origin), zAxis)
            const [radiusError, heightError] = [radius - target.radius, height - target.height]
            const radiusSlope = radius > 0 ? Vector3.dot(radial, circle.first) / radius : 0
            return {
                distance: radiusError * radiusError + heightError * heightError,
                slope: radiusError * radiusSlope + heightError * Vector3.dot(zAxis, circle.first),
                radial
            }
        }
        const step = TAU / MERIDIAN_SEARCH_SAMPLES
        const distances = Array.from({ length: MERIDIAN_SEARCH_SAMPLES }, (unused, index) => measure(index * step).distance)
        const nearest = distances.indexOf(Math.min(...distances))
        // The slope changes its sign at the minimum between the two neighbors of the nearest sample.
        let [lower, upper] = [(nearest - 1) * step, (nearest + 1) * step]
        for (let iteration = 0; iteration < MERIDIAN_SEARCH_ITERATIONS; iteration += 1) {
            const middle = (lower + upper) / 2
            if (measure(middle).slope < 0) {
                lower = middle
            } else {
                upper = middle
            }
        }
        const v = (lower + upper) / 2
        const { radial } = measure(v)
        const u = target.radius > 0 && Vector3.dot(radial, radial) > 0 ? angleAround(radial, target.radial, zAxis) : 0
        return [u, v].map((parameter) => (parameter < 0 ? parameter + TAU : parameter))
    }

    /**
     * Applies Newton surface projection with second-order evaluation of a surface of revolution.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `basisCurve`, `origin`.
     * @param {unknown} point Point used for this evaluation or geometric test.
     * @param {object} seed Seed used by the operation.
     * @param {object} [options={}] Optional overrides for this operation with precision.
     * @returns {number[]} Value.
     */
    static refineProjection(surface, point, seed, options = {}) {
        const curve = surface.basisCurve
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const uResolution = precision * 0.01
        const vResolution = precision / (2 * curve.radius) <= 1 ? 2 * Math.asin(precision / (2 * curve.radius)) : Math.PI * 2
        const domain = curve.domain ?? [0, Math.PI * 2]
        const vectors = { ...surface, origin: [0, 0, 0] }
        let [u, v] = seed
        const initial = Vector3.subtract(
            point,
            LineRevolutionGeometry.rotateRevolutionPoint(surface, CircularRevolutionParameters.#circleState(curve, v).point, u)
        )
        /**
         * Projects the point independently after the continuation step fails.
         * @returns {unknown} Value produced by the current operation.
         */
        const fallback = () => CircularRevolutionParameters.projectOntoGeometry(surface, point, options) ?? seed.slice()
        for (let iteration = 0; iteration < 25; iteration += 1) {
            const basis = CircularRevolutionParameters.#circleState(curve, v)
            const radial = Vector3.subtract(basis.point, surface.origin)
            const residual = Vector3.subtract(point, LineRevolutionGeometry.rotateRevolutionPoint(surface, basis.point, u))
            const du = LineRevolutionGeometry.rotateRevolutionPoint(vectors, Vector3.cross(surface.zAxis, radial), u)
            const dv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, basis.first, u)
            const axial = Vector3.dot(surface.zAxis, radial)
            const duu = LineRevolutionGeometry.rotateRevolutionPoint(
                vectors,
                radial.map((value, i) => axial * surface.zAxis[i] - value),
                u
            )
            const dvv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, basis.second, u)
            const duv = LineRevolutionGeometry.rotateRevolutionPoint(vectors, Vector3.cross(surface.zAxis, basis.first), u)
            const normal = Vector3.cross(du, dv)
            const n2 = Vector3.dot(normal, normal)
            if (n2 < 1e-10 || !Number.isFinite(n2)) {
                return fallback()
            }
            const rSuu = Vector3.dot(residual, duu),
                rSvv = Vector3.dot(residual, dvv),
                rSuv = Vector3.dot(residual, duv)
            const determinant = -n2 + Vector3.dot(dv, dv) * rSuu + Vector3.dot(du, du) * rSvv - 2 * rSuv * Vector3.dot(du, dv) + rSuv * rSuv - rSuu * rSvv
            if (Math.abs(determinant) < 1e-10) {
                return fallback()
            }
            const reciprocal = 1 / determinant
            const stepU =
                Vector3.dot(
                    residual,
                    Vector3.cross(normal, dv).map((value, i) => value + du[i] * rSvv - dv[i] * rSuv)
                ) * reciprocal
            const stepV =
                Vector3.dot(
                    residual,
                    Vector3.cross(du, normal).map((value, i) => value + dv[i] * rSuu - du[i] * rSuv)
                ) * reciprocal
            u += stepU
            v += stepV
            if (u < -uResolution || u > Math.PI * 2 + uResolution || v < domain[0] - vResolution || v > domain[1] + vResolution) {
                return fallback()
            }
            if (Math.abs(stepU) + Math.abs(stepV) > Math.max(1e-12, (u + v) * 10e-16)) {
                continue
            }
            const squared = Vector3.dot(residual, residual)
            const normalResidual = Vector3.dot(residual, normal)
            if (squared > Vector3.dot(initial, initial) || squared - (normalResidual * normalResidual) / n2 > 1e-14) {
                return fallback()
            }
            return [u, v]
        }
        return fallback()
    }

    /**
     * Evaluates the circle through second order using ordered linear combinations.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `xAxis`, `yAxis`, `radius`.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {{ point: unknown, first: unknown, second: unknown }} Value.
     */
    static #circleState(curve, v) {
        const x = curve.radius * Trigonometry.cos(v),
            y = curve.radius * Trigonometry.sin(v)
        return {
            point: curve.origin.map((value, i) => x * curve.xAxis[i] + y * curve.yAxis[i] + value),
            first: curve.xAxis.map((value, i) => -y * value + x * curve.yAxis[i]),
            second: curve.xAxis.map((value, i) => -x * value + -y * curve.yAxis[i])
        }
    }

    /**
     * Applies periodic parameter wrapping, including its inclusive lower-bound correction.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @returns {number} Value.
     */
    static #inPeriod(parameter, first, last) {
        const period = last - first
        return Math.max(first, parameter + period * Math.ceil((first - parameter) / period))
    }
}

/** Finds the tips of a turned line or circle. A tip is a point in which the profile meets the axis. */
export class RevolutionTips {
    /**
     * Collects the places in which the profile comes closest to the axis.
     * At a tip, the rings of the surface shrink to a point, as at the apex of a cone or the pole of a sphere. A spline ends there, and the
     * natural boundary of its surface shows the tip. A line has no end, and a circle crosses the axis somewhere on its way.
     * @param {{origin: number[], zAxis: number[], basisCurve: object}} surface Revolution.
     * @returns {{parameter: number, position: number[], gap: number}[]} Profile parameters with their points, narrowest ring first. The gap
     *     is the diameter of the ring, which the caller compares with its tolerance. Empty for a line along the axis and for other profiles.
     */
    static collect({ origin, zAxis, basisCurve }) {
        const axis = Vector3.normalize(zAxis)
        const offset = Vector3.subtract(basisCurve?.origin ?? origin, origin)
        const parameters =
            basisCurve?.type === 'line'
                ? RevolutionTips.#approachAlongLine(basisCurve, offset, axis)
                : basisCurve?.type === 'circle'
                  ? RevolutionTips.#approachAlongCircle(basisCurve, offset, axis)
                  : []
        return parameters
            .map((parameter) => ({
                parameter,
                position: CurveGeometry.evaluatePoint(basisCurve, parameter),
                gap: RevolutionTips.ringDiameter({ origin, zAxis, basisCurve }, parameter)
            }))
            .sort((first, second) => first.gap - second.gap)
    }

    /**
     * Measures the ring that a point of the profile sweeps around the axis.
     * @param {{origin: number[], zAxis: number[], basisCurve: object}} surface Revolution of any profile.
     * @param {number} parameter Profile parameter of the point.
     * @returns {number} Diameter of the ring, zero in a tip.
     */
    static ringDiameter({ origin, zAxis, basisCurve }, parameter) {
        const offset = Vector3.subtract(CurveGeometry.evaluatePoint(basisCurve, parameter), origin)
        return 2 * splitAtAxis(offset, Vector3.normalize(zAxis)).radius
    }

    /**
     * Finds the point of a line that is closest to the axis.
     * @param {{direction: number[]}} line Turned line.
     * @param {number[]} offset Its origin, seen from a point of the axis.
     * @param {number[]} axis Unit direction of the axis.
     * @returns {number[]} Its parameter, or nothing for a line that keeps its distance.
     */
    static #approachAlongLine({ direction }, offset, axis) {
        const { radial: slope } = splitAtAxis(direction, axis)
        const square = Vector3.dot(slope, slope)
        return square > 1e-24 * Vector3.dot(direction, direction) ? [-Vector3.dot(splitAtAxis(offset, axis).radial, slope) / square] : []
    }

    /**
     * Finds the points in which a circle crosses the axis.
     * One direction lies in the plane of the circle and leaves the axis at a right angle. In this direction, the offset of the circle
     * changes with the cosine of the angle, so that it vanishes twice, or is smallest once. A circle that crosses the axis anywhere does it
     * at one of these angles.
     * @param {{xAxis: number[], yAxis: number[], zAxis: number[], radius: number, domain?: number[]}} circle Turned circle.
     * @param {number[]} offset Center of the circle, seen from a point of the axis.
     * @param {number[]} axis Unit direction of the axis.
     * @returns {number[]} Angles from the start of the circle on, or nothing for a circle around the axis.
     */
    static #approachAlongCircle({ xAxis, yAxis, zAxis, radius, domain }, offset, axis) {
        const cross = Vector3.cross(axis, zAxis)
        if (Vector3.dot(cross, cross) <= 1e-24) {
            return []
        }
        const side = Vector3.normalize(cross)
        const start = domain?.[0] ?? 0
        const middle = Trigonometry.atan2(Vector3.dot(yAxis, side), Vector3.dot(xAxis, side))
        const half = InverseTrigonometry.acos(Math.min(1, Math.max(-1, -Vector3.dot(offset, side) / radius)))
        return [middle - half, middle + half].map((angle) => angle - Math.floor((angle - start + ANGULAR_RESOLUTION) / TAU) * TAU)
    }
}
