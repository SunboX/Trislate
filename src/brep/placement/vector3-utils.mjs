/** Reads STEP point coordinates and performs arithmetic on XYZ vectors. */
export class Vector3 {
    /** Dependency-free 3D vector operations shared by topology, surfaces and meshing. */

    /**
     * Reads a coordinate while retaining IEEE signed zero, as STEP geometric transfer does.
     * @param {unknown} value Source numeric coordinate.
     * @returns {number} Numeric coordinate, or zero for a nonnumeric value.
     */
    static coordinate(value) {
        // STEP number parsing accepts integer and real fields only.
        // The Cartesian-point and direction readers start each coordinate at +0.
        return typeof value === 'number' && !Number.isNaN(value) ? value : 0
    }

    /**
     * Reads the two or three components of a STEP Cartesian point or direction.
     * Both readers ignore entries after the third and initialize any absent or unreadable component to zero.
     * @param {Array} values Linked coordinate or direction-ratio sublist.
     * @returns {number[]} STEP coordinate values including the sign of numeric zero.
     */
    static readStep(values) {
        const x = Vector3.coordinate(values[0])
        const y = Vector3.coordinate(values[1])
        return values.length >= 3 ? [x, y, Vector3.coordinate(values[2])] : [x, y]
    }

    /**
     * Normalizes a 3D vector.
     *
     * @param {number[]} vector Source vector.
     * @returns {number[]} Unit-length vector or zero vector.
     */
    static normalize(vector) {
        const length = Math.hypot(vector[0], vector[1], vector[2])
        if (length === 0) {
            return [0, 0, 0]
        }

        return [vector[0] / length, vector[1] / length, vector[2] / length]
    }

    /**
     * Computes the 3D cross product.
     *
     * @param {number[]} a Left-hand vector.
     * @param {number[]} b Right-hand vector.
     * @returns {number[]} Cross-product vector.
     */
    static cross(a, b) {
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    }

    /**
     * Adds two 3D vectors.
     *
     * @param {number[]} a Left operand.
     * @param {number[]} b Right operand.
     * @returns {number[]} Vector sum.
     * @internal
     */
    static add(a, b) {
        return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
    }

    /**
     * Subtracts one 3D vector from another.
     *
     * @param {number[]} a Left operand.
     * @param {number[]} b Right operand.
     * @returns {number[]} Vector difference.
     * @internal
     */
    static subtract(a, b) {
        return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    }

    /**
     * Scales a 3D vector by a scalar value.
     *
     * @param {number[]} vector Source vector.
     * @param {number} scalar Scale factor.
     * @returns {number[]} Scaled vector.
     * @internal
     */
    static scale(vector, scalar) {
        return [vector[0] * scalar, vector[1] * scalar, vector[2] * scalar]
    }

    /**
     * Computes squared 3D distance in XYZ component order.
     * @param {ArrayLike<number>} first First Cartesian point.
     * @param {ArrayLike<number>} second Second Cartesian point in the same coordinate system.
     * @returns {number} Squared Euclidean separation in that system's units.
     */
    static squareDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }

    /**
     * Computes the dot product of two 3D vectors.
     *
     * @param {number[]} a Left operand.
     * @param {number[]} b Right operand.
     * @returns {number} Dot product.
     * @internal
     */
    static dot(a, b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    }
}
