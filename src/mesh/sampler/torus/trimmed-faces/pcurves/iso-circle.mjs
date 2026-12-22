import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'

/** Builds the circular U and V isoparametric curves of a torus. */
export class TorusIsoCircle {
    /**
     * Builds curve-on-surface evaluator's circle for a horizontal torus pcurve.
     * Constant-V circle of the torus constructs two orthonormal frame placements before the adaptor rotates
     * the circle by the pcurve origin. Keeping these operations preserves its frame arithmetic.
     *
     * @param {object} surface Torus placement and radii.
     * @param {number[]} pcurveOrigin Origin of the unit +U pcurve line.
     * @returns {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number}} Circle frame.
     */
    static buildVIsoCircle(surface, pcurveOrigin) {
        let frame = TorusIsoCircle.#buildOrthonormalFrame(surface)
        const displacement = surface.minorRadius * Trigonometry.sin(pcurveOrigin[1])
        frame.origin = frame.origin.map((value, axis) => value + displacement * surface.zAxis[axis])
        let radius = surface.majorRadius + surface.minorRadius * Trigonometry.cos(pcurveOrigin[1])
        if (radius < 0) {
            frame.xAxis = frame.xAxis.map((value) => -value)
            frame.yAxis = frame.yAxis.map((value) => -value)
            radius = -radius
        }
        frame = TorusIsoCircle.#buildOrthonormalFrame(frame)
        const rotationAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(surface.xAxis, surface.yAxis))
        const matrix = TorusIsoCircle.#buildRotationMatrix(rotationAxis, pcurveOrigin[0])
        const translatedOrigin = TorusIsoCircle.#multiplyMatrix(
            matrix,
            surface.origin.map((value) => -value)
        ).map((value, axis) => value + surface.origin[axis])
        const origin = TorusIsoCircle.#multiplyMatrix(matrix, frame.origin).map((value, axis) => value + translatedOrigin[axis])
        // direction rotation multiplies the rotation matrix directly; orthonormal frame then rebuilds Z.
        const xAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.xAxis)
        const yAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.yAxis)
        return { origin, xAxis, yAxis, zAxis: TorusIsoCircle.#normalizeDirection(Vector3.cross(xAxis, yAxis)), radius }
    }

    /**
     * Builds constant-U circle of the torus and the vertical-line adaptor's subsequent circle rotation.
     * @param {object} surface Torus placement and radii.
     * @param {number[]} pcurveOrigin Origin of the unit +V pcurve line.
     * @returns {object} Minor-circle frame.
     */
    static buildUIsoCircle(surface, pcurveOrigin) {
        const radial = TorusIsoCircle.#normalizeDirection(
            surface.xAxis.map(
                (value, axis) => Trigonometry.cos(pcurveOrigin[0]) * value + Trigonometry.sin(pcurveOrigin[0]) * surface.yAxis[axis]
            )
        )
        const direction = TorusIsoCircle.#normalizeDirection(Vector3.cross(radial, surface.zAxis))
        const frame = TorusIsoCircle.#buildOrthonormalFrame({ origin: surface.origin, xAxis: radial, yAxis: Vector3.cross(direction, radial), zAxis: direction })
        frame.origin = frame.origin.map((value, axis) => value + radial[axis] * surface.majorRadius)
        const matrix = TorusIsoCircle.#buildRotationMatrix(frame.zAxis, pcurveOrigin[1])
        const translation = TorusIsoCircle.#multiplyMatrix(
            matrix,
            frame.origin.map((value) => -value)
        ).map((value, axis) => value + frame.origin[axis])
        const xAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.xAxis)
        const yAxis = TorusIsoCircle.#multiplyMatrix(matrix, frame.yAxis)
        return {
            origin: TorusIsoCircle.#multiplyMatrix(matrix, frame.origin).map((value, axis) => value + translation[axis]),
            xAxis,
            yAxis,
            zAxis: TorusIsoCircle.#normalizeDirection(Vector3.cross(xAxis, yAxis)),
            radius: surface.minorRadius
        }
    }

    /**
     * Reconstructs the right-handed frame returned by right-handed frame extraction.
     * @param {object} frame Input frame supplying `zAxis`, `xAxis`, `yAxis`.
     * @returns {{ origin: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown }} axis frame.
     */
    static #buildOrthonormalFrame(frame) {
        const direct = Vector3.dot(frame.zAxis, Vector3.cross(frame.xAxis, frame.yAxis)) > 0
        const zAxis = direct ? frame.zAxis.slice() : frame.zAxis.map((value) => -value)
        const xAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(zAxis, Vector3.cross(frame.xAxis, zAxis)))
        const yAxis = TorusIsoCircle.#normalizeDirection(Vector3.cross(zAxis, xAxis))
        return { origin: frame.origin.slice(), xAxis, yAxis, zAxis }
    }

    /**
     * Builds rotation matrix construction's normalized-axis Rodrigues matrix in arithmetic order.
     * @param {unknown} axis Axis used by the operation.
     * @param {number} angle Angle used by the operation.
     * @returns {number[][]} Rotation matrix.
     */
    static #buildRotationMatrix(axis, angle) {
        const [a, b, c] = TorusIsoCircle.#normalizeDirection(axis)
        const cosine = Trigonometry.cos(angle)
        const sine = Trigonometry.sin(angle)
        const complement = 1 - cosine
        const aa = a * a
        const bb = b * b
        const cc = c * c
        const ab = a * b
        const ac = a * c
        const bc = b * c
        return [
            [1 + complement * -(bb + cc), complement * ab - sine * c, complement * ac + sine * b],
            [complement * ab + sine * c, 1 + complement * -(aa + cc), complement * bc - sine * a],
            [complement * ac - sine * b, complement * bc + sine * a, 1 + complement * -(aa + bb)]
        ]
    }

    /**
     * Normalizes a unit direction cross-product result with its exact-unit fast path.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Direction components after normalization.
     */
    static #normalizeDirection(vector) {
        const squared = Vector3.dot(vector, vector)
        if (squared === 1) {
            return vector
        }
        const length = Math.sqrt(squared)
        return vector.map((value) => value / length)
    }

    /**
     * Multiplies a 3×3 matrix by a coordinate triple vector without regrouping products.
     * @param {number[][]} matrix Matrix used by the operation.
     * @param {unknown} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #multiplyMatrix(matrix, vector) {
        return matrix.map((row) => Vector3.dot(row, vector))
    }
}
