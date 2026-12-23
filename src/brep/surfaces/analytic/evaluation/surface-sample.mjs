import { Trigonometry } from '../numeric/elementary-functions.mjs'
import { AnalyticSurfacePosition, CurveGeometry, GeometryMath } from '../vector-utils.mjs'
import { LineRevolutionGeometry } from '../adaptors/revolution-parameters.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

/**
 * Evaluates position and unit normal samples for analytic surfaces.
 *
 * Each evaluator applies the component arithmetic of the former vector-helper expressions
 * (`Vector3.add`, `scale`, `subtract`, `cross` and `normalize`) with scalar locals. The binary64
 * operations and their order are unchanged, so samples stay bit-identical while only the returned
 * position and normal arrays are allocated. Frames with a non-three-component origin or axis keep the
 * original `map()` formulation and therefore its result lengths.
 */
export class AnalyticSurfaceSample {
    // sinCosInto() writes sin/cos(U) to [0, 1] and sin/cos(V) to [2, 3]. Each evaluator copies
    // the values into locals before it calls anything else, so the slots never outlive a call.
    static #trigonometry = new Float64Array(4)
    // Clamped torus frame coefficients from AnalyticSurfacePosition.torusCoefficientsInto().
    static #torusCoefficients = new Float64Array(3)

    /**
     * Evaluates a point and outward normal on a cone parameterized by axial distance V.
     * @param {{radius: number, semiAngle: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Cone frame, reference radius and semi-angle.
     * @param {number} u Angular parameter in radians.
     * @param {number} v Axial distance from the reference circle.
     * @returns {{position: number[], normal: number[]}} New position and unit normal.
     */
    static cone(surface, u, v) {
        const trigonometry = AnalyticSurfaceSample.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        const sine = trigonometry[0]
        const cosine = trigonometry[1]
        const { origin, xAxis, yAxis, zAxis } = surface
        // GeometryMath.radialDirection(surface, u) combines the stored axes without renormalizing.
        const radialX = xAxis[0] * cosine + yAxis[0] * sine
        const radialY = xAxis[1] * cosine + yAxis[1] * sine
        const radialZ = xAxis[2] * cosine + yAxis[2] * sine
        // The host tangent of the semi-angle scales both the radius and the normal's axial tilt.
        const slope = Math.tan(surface.semiAngle)
        const radius = surface.radius + slope * v
        return {
            position: [
                origin[0] + (zAxis[0] * v + radialX * radius),
                origin[1] + (zAxis[1] * v + radialY * radius),
                origin[2] + (zAxis[2] * v + radialZ * radius)
            ],
            normal: AnalyticSurfaceSample.#normalize(radialX - zAxis[0] * slope, radialY - zAxis[1] * slope, radialZ - zAxis[2] * slope)
        }
    }

    /**
     * Evaluates a sphere point and obtains its normal from the untranslated radial vector.
     * @param {{radius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Sphere frame and radius.
     * @param {number} u Longitude in radians.
     * @param {number} v Latitude in radians.
     * @returns {{position: number[], normal: number[]}} New position and unit normal.
     */
    static sphere(surface, u, v) {
        const origin = surface.origin
        if (origin.length !== 3) {
            const radial = AnalyticSurfacePosition.evaluateSphereRadial(surface, u, v)
            return {
                position: radial.map((value, axis) => value + origin[axis]),
                normal: AnalyticSurfaceSample.#normalize(radial[0], radial[1], radial[2])
            }
        }
        const trigonometry = AnalyticSurfaceSample.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const radialRadius = surface.radius * trigonometry[3]
        const first = radialRadius * trigonometry[1]
        const second = radialRadius * trigonometry[0]
        const third = surface.radius * trigonometry[2]
        const { xAxis, yAxis, zAxis } = surface
        const radialX = first * xAxis[0] + second * yAxis[0] + third * zAxis[0]
        const radialY = first * xAxis[1] + second * yAxis[1] + third * zAxis[1]
        const radialZ = first * xAxis[2] + second * yAxis[2] + third * zAxis[2]
        return {
            position: [radialX + origin[0], radialY + origin[1], radialZ + origin[2]],
            normal: AnalyticSurfaceSample.#normalize(radialX, radialY, radialZ)
        }
    }

    /**
     * Evaluates a torus point with clamped coefficients and the tube normal without clamping.
     * @param {{majorRadius: number, minorRadius: number, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[]}} surface Torus frame and radii.
     * @param {number} u Major angle in radians.
     * @param {number} v Minor angle in radians.
     * @returns {{position: number[], normal: number[]}} New position and unit normal.
     */
    static torus(surface, u, v) {
        const trigonometry = AnalyticSurfaceSample.#trigonometry
        Trigonometry.sinCosInto(u, trigonometry, 0)
        Trigonometry.sinCosInto(v, trigonometry, 2)
        const sineU = trigonometry[0]
        const cosineU = trigonometry[1]
        const sineV = trigonometry[2]
        const cosineV = trigonometry[3]
        const retained = AnalyticSurfacePosition.torusCoefficientsInto(
            surface,
            cosineU,
            sineU,
            cosineV,
            sineV,
            AnalyticSurfaceSample.#torusCoefficients
        )
        const first = retained[0]
        const second = retained[1]
        const third = retained[2]
        const { origin, xAxis, yAxis, zAxis } = surface
        if (origin.length !== 3 || xAxis.length !== 3) {
            const radial = xAxis.map((value, axis) => value * cosineU + yAxis[axis] * sineU)
            const tube = radial.map((value, axis) => value * cosineV + zAxis[axis] * sineV)
            return {
                position: origin.map((value, axis) => first * xAxis[axis] + second * yAxis[axis] + third * zAxis[axis] + value),
                normal: AnalyticSurfaceSample.#normalize(tube[0], tube[1], tube[2])
            }
        }
        return {
            position: [
                first * xAxis[0] + second * yAxis[0] + third * zAxis[0] + origin[0],
                first * xAxis[1] + second * yAxis[1] + third * zAxis[1] + origin[1],
                first * xAxis[2] + second * yAxis[2] + third * zAxis[2] + origin[2]
            ],
            // The radial direction (X cos U + Y sin U) is tilted by V before normalization.
            normal: AnalyticSurfaceSample.#normalize(
                (xAxis[0] * cosineU + yAxis[0] * sineU) * cosineV + zAxis[0] * sineV,
                (xAxis[1] * cosineU + yAxis[1] * sineU) * cosineV + zAxis[1] * sineV,
                (xAxis[2] * cosineU + yAxis[2] * sineU) * cosineV + zAxis[2] * sineV
            )
        }
    }

    /**
     * Evaluates one surface-of-revolution sample.
     *
     * The position is point transformation of the basis point by the revolution rotation. The
     * normal crosses the axis-perpendicular radial direction with the basis tangent rotated by
     * Rodrigues' formula with the host trigonometric functions.
     *
     * @param {{basisCurve: object, origin: number[], zAxis: number[]}} surface Surface of revolution descriptor.
     * @param {number} u Rotation angle in radians.
     * @param {number} v Basis-curve parameter.
     * @returns {{position: number[], normal: number[]}} New position and unit normal, or a copy of the axis when the normal degenerates.
     */
    static revolution(surface, u, v) {
        const basePoint = CurveGeometry.evaluatePoint(surface.basisCurve, v)
        const baseTangent = CurveGeometry.evaluateTangent(surface.basisCurve, v)
        const position = LineRevolutionGeometry.rotateRevolutionPoint(surface, basePoint, u)
        const { origin, zAxis } = surface

        // Rotate the basis tangent around the unit axis: axial + radial cos(u) + (axis x radial) sin(u).
        const cosine = Math.cos(u)
        const sine = Math.sin(u)
        const tangentDot = zAxis[0] * baseTangent[0] + zAxis[1] * baseTangent[1] + zAxis[2] * baseTangent[2]
        const axialX = zAxis[0] * tangentDot
        const axialY = zAxis[1] * tangentDot
        const axialZ = zAxis[2] * tangentDot
        const tangentRadialX = baseTangent[0] - axialX
        const tangentRadialY = baseTangent[1] - axialY
        const tangentRadialZ = baseTangent[2] - axialZ
        const tangentVX = axialX + (tangentRadialX * cosine + (zAxis[1] * tangentRadialZ - zAxis[2] * tangentRadialY) * sine)
        const tangentVY = axialY + (tangentRadialY * cosine + (zAxis[2] * tangentRadialX - zAxis[0] * tangentRadialZ) * sine)
        const tangentVZ = axialZ + (tangentRadialZ * cosine + (zAxis[0] * tangentRadialY - zAxis[1] * tangentRadialX) * sine)

        // Subtract the position's orthogonal projection onto the axis: origin + axis * dot(position - origin, axis).
        const axialDistance =
            (position[0] - origin[0]) * zAxis[0] + (position[1] - origin[1]) * zAxis[1] + (position[2] - origin[2]) * zAxis[2]
        const radialX = position[0] - (origin[0] + zAxis[0] * axialDistance)
        const radialY = position[1] - (origin[1] + zAxis[1] * axialDistance)
        const radialZ = position[2] - (origin[2] + zAxis[2] * axialDistance)
        const tangentUX = zAxis[1] * radialZ - zAxis[2] * radialY
        const tangentUY = zAxis[2] * radialX - zAxis[0] * radialZ
        const tangentUZ = zAxis[0] * radialY - zAxis[1] * radialX
        const normal = AnalyticSurfaceSample.#normalize(
            tangentUY * tangentVZ - tangentUZ * tangentVY,
            tangentUZ * tangentVX - tangentUX * tangentVZ,
            tangentUX * tangentVY - tangentUY * tangentVX
        )
        return {
            position,
            normal: GeometryMath.vectorLength(normal) > 1e-9 ? normal : zAxis.slice()
        }
    }

    /**
     * Applies Vector3.normalize() on three scalar components.
     * @param {number} x X component.
     * @param {number} y Y component.
     * @param {number} z Z component.
     * @returns {number[]} New unit vector divided by the host hypotenuse, or a new zero vector for zero length.
     */
    static #normalize(x, y, z) {
        const length = Math.hypot(x, y, z)
        if (length === 0) {
            return [0, 0, 0]
        }
        return [x / length, y / length, z / length]
    }
}

/**
 * Computes the regular surface normal from the support's working-unit partial derivatives.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {number} v V coordinate in the surface parameter space.
 * @returns {number[]|null} Value, or null when unavailable.
 */
export function regularNormalFromSurfaceTangents(u, v) {
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    if (Vector3.dot(u, u) < coincidenceToleranceSquared || Vector3.dot(v, v) < coincidenceToleranceSquared) {
        return null
    }
    const normal = Vector3.cross(u, v)
    const squaredLength = Vector3.dot(normal, normal)
    if (squaredLength < coincidenceToleranceSquared) {
        return null
    }
    const length = Math.sqrt(squaredLength)
    return normal.map((component) => component / length)
}
