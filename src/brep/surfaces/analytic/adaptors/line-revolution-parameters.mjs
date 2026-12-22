import { CircularCurveParameters } from '../../../curves/circular-point-parameter.mjs'
import { Trigonometry } from '../numeric/trigonometry.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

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
        const z = LineRevolutionGeometry.#normalize(normal)
        // Analytic solvability test for a surface of revolution requires the revolution axis
        // to lie in the basis-curve plane within 100 times the angular tolerance, tested in squared units.
        const planeDistance = Vector3.dot(LineRevolutionGeometry.#subtract(surface.origin, surface.basisCurve.origin), z)
        if (planeDistance * planeDistance >= 1e-20) {
            return null
        }
        const delta = LineRevolutionGeometry.#subtract(point, surface.origin)
        const axial = Vector3.dot(delta, axis)
        const pp = point.map((value, index) => value + axis[index] * -axial)
        const ppDelta = LineRevolutionGeometry.#subtract(pp, surface.origin)
        const normalDistance = Vector3.dot(ppDelta, z)
        const ppp = Math.abs(normalDistance) <= Number.MIN_VALUE ? pp : pp.map((value, index) => value + z[index] * -normalDistance)
        const pppDelta = LineRevolutionGeometry.#subtract(ppp, surface.origin)
        if (Vector3.dot(ppDelta, ppDelta) < 1e-14) {
            return null
        }
        let u =
            Math.abs(normalDistance) <= Number.MIN_VALUE ? 0 : Vector3.dot(pppDelta, pppDelta) < 1e-14 ? Math.PI / 2 : LineRevolutionGeometry.#angle(pppDelta, ppDelta, axis)
        const quarter = LineRevolutionGeometry.rotateRevolutionPoint(surface, surface.basisCurve.origin, Math.PI / 2)
        const quarterDelta = LineRevolutionGeometry.#subtract(quarter, surface.origin)
        if (Vector3.dot(quarterDelta, quarterDelta) <= Number.MIN_VALUE) {
            return null
        }
        if (u !== Math.PI / 2 && LineRevolutionGeometry.#angle(pppDelta, quarterDelta, axis) < 0) {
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
            const v = Vector3.dot(LineRevolutionGeometry.#subtract(unrotated, surface.basisCurve.origin), direction)
            const basis = surface.basisCurve.origin.map((value, index) => direction[index] * v + value)
            const evaluated = LineRevolutionGeometry.rotateRevolutionPoint(surface, basis, candidateU)
            const residual = LineRevolutionGeometry.#subtract(evaluated, point)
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
        const firstSquaredResidual = LineRevolutionGeometry.#squaredDifference(point, firstEvaluated)
        /**
         * Projects the point independently when Newton reports failure.
         * @returns {number[]} Independent projection, or a copy of the seed.
         */
        const fallback = () => LineRevolutionGeometry.projectLineRevolutionParameters(surface, point) ?? seed.slice()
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

    /**
     * Computes `Vector3.dot(delta, delta)` for `delta = first.map((value, axis) => value - second[axis])`.
     * @param {number[]} first Minuend point.
     * @param {number[]} second Subtrahend point.
     * @returns {number} Squared distance from the first three component differences.
     */
    static #squaredDifference(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }

    /**
     * Computes the signed angle after normalizing both vectors.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown} second Second operand in the calculation.
     * @param {unknown} reference Reference used by the operation.
     * @returns {number} Value.
     */
    static #angle(first, second, reference) {
        return CircularCurveParameters.directionAngleWithReference(LineRevolutionGeometry.#normalize(first), LineRevolutionGeometry.#normalize(second), LineRevolutionGeometry.#normalize(reference))
    }

    /**
     * Normalizes a coordinate triple with its explicit square-root arithmetic.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const length = Math.sqrt(Vector3.dot(vector, vector))
        return vector.map((value) => value / length)
    }

    /**
     * Constructs a point-to-point vector.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #subtract(first, second) {
        return first.map((value, axis) => value - second[axis])
    }
}
