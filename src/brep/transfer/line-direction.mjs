/**
 * Resolves the unit direction retained by a transferred STEP line.
 *
 * Normalize the STEP direction ratios before constructing the vector.
 * Extracting the vector direction can require another normalization.
 * Multiply by the STEP vector magnitude and active length factor before
 * a final unit direction normalization in the 3D line constructor. These normalization stages are
 * observably distinct at floating-point precision. The fallback keeps compatibility with
 * synthetic descriptors that only provide the combined direction vector.
 *
 * @param {object} curve Line descriptor.
 * @param {number} scale Active STEP length factor.
 * @returns {number[]|null} Transferred line direction.
 * @private
 */
export function resolveTransferredLineDirection(curve, scale = 1) {
    if (curve?.displacedLineTransfer?.scale === scale && curve.displacedLineTransfer.workingDirection) {
        return curve.displacedLineTransfer.workingDirection.slice()
    }
    const stepDirection = curve?.stepDirection
    if (Array.isArray(stepDirection) && stepDirection.length === 3 && hasFiniteComponents(stepDirection)) {
        // Scalar locals replay the former per-component map() stages in the same binary64 order.
        const stepX = stepDirection[0]
        const stepY = stepDirection[1]
        const stepZ = stepDirection[2]
        const stepSquaredLength = stepX * stepX + stepY * stepY + stepZ * stepZ
        if (!(stepSquaredLength > 0)) {
            return null
        }
        // Unit direction divides the STEP ratios by their direct square-root norm.
        const stepLength = Math.sqrt(stepSquaredLength)
        let directionX = stepX / stepLength
        let directionY = stepY / stepLength
        let directionZ = stepZ / stepLength
        // Keep the coordinates only when their squared modulus is exactly one.
        const geomSquaredLength = directionX * directionX + directionY * directionY + directionZ * directionZ
        if (geomSquaredLength !== 1) {
            const geomLength = Math.sqrt(geomSquaredLength)
            directionX /= geomLength
            directionY /= geomLength
            directionZ /= geomLength
        }
        const magnitude = Number.isFinite(curve.vectorMagnitude) ? curve.vectorMagnitude : 1
        // The STEP magnitude multiplies first, then the active length factor.
        const vectorX = directionX * magnitude * scale
        const vectorY = directionY * magnitude * scale
        const vectorZ = directionZ * magnitude * scale
        const transferredSquaredLength = vectorX * vectorX + vectorY * vectorY + vectorZ * vectorZ
        if (!(transferredSquaredLength > 0)) {
            return null
        }
        // The threshold is the smallest positive normal double, so the fast path applies only when the
        // computed squared modulus rounds to exactly one in binary64 arithmetic.
        if (transferredSquaredLength === 1) {
            return [vectorX, vectorY, vectorZ]
        }
        const transferredLength = Math.sqrt(transferredSquaredLength)
        return [vectorX / transferredLength, vectorY / transferredLength, vectorZ / transferredLength]
    }

    const direction = curve?.direction
    if (!Array.isArray(direction) || direction.length !== 3) {
        return null
    }
    const squaredLength = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
    if (!(squaredLength > 0)) {
        return null
    }
    const length = Math.sqrt(squaredLength)
    return [direction[0] / length, direction[1] / length, direction[2] / length]
}

/**
 * Checks STEP line construction's transferred VECTOR before unit direction normalization.
 * Unlike a topological edge's length, this vector magnitude participates in the
 * linear tolerance test even though 3D line subsequently discards its length.
 * @param {object} curve STEP line descriptor.
 * @param {number} scale STEP length factor in working units.
 * @returns {boolean} Whether the solver can construct the three-dimensional line.
 */
export function isStepLineTransferValid(curve, scale = 1) {
    const ratios = curve?.stepDirection
    if (Array.isArray(ratios) && ratios.length === 3) {
        // Scalar replay of the general branch below for the three STEP direction ratios.
        const length = Math.sqrt(ratios[0] * ratios[0] + ratios[1] * ratios[1] + ratios[2] * ratios[2])
        if (!(length > 0)) {
            return false
        }
        let directionX = ratios[0] / length
        let directionY = ratios[1] / length
        let directionZ = ratios[2] / length
        const square = directionX * directionX + directionY * directionY + directionZ * directionZ
        if (square !== 1) {
            const squareRoot = Math.sqrt(square)
            directionX /= squareRoot
            directionY /= squareRoot
            directionZ /= squareRoot
        }
        const magnitude = curve.vectorMagnitude
        const vectorX = directionX * magnitude
        const vectorY = directionY * magnitude
        const vectorZ = directionZ * magnitude
        if (!Number.isFinite(vectorX) || !Number.isFinite(vectorY) || !Number.isFinite(vectorZ)) {
            return false
        }
        const x = vectorX * scale
        const y = vectorY * scale
        const z = vectorZ * scale
        return x * x + y * y + z * z >= 1e-7 * 1e-7
    }
    let vector = curve?.direction
    if (Array.isArray(ratios)) {
        const length = Math.sqrt(ratios[0] * ratios[0] + ratios[1] * ratios[1] + ratios[2] * ratios[2])
        if (!(length > 0)) {
            return false
        }
        let direction = ratios.map((value) => value / length)
        const square = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]
        if (square !== 1) {
            direction = direction.map((value) => value / Math.sqrt(square))
        }
        vector = direction.map((value) => value * curve.vectorMagnitude)
    }
    if (!Array.isArray(vector) || !vector.every(Number.isFinite)) {
        return false
    }
    const [x, y, z] = vector.map((value) => value * scale)
    return x * x + y * y + z * z >= 1e-7 * 1e-7
}

/**
 * Reports whether every element of a three-element coordinate array is finite.
 * The direct index test decides packed arrays without a callback; any non-finite or absent index
 * defers to `Array.prototype.every`, which skips holes exactly as the original check did.
 * @param {number[]} values Three-element coordinate or direction-ratio array.
 * @returns {boolean} Whether `values.every(Number.isFinite)` holds.
 */
function hasFiniteComponents(values) {
    return (Number.isFinite(values[0]) && Number.isFinite(values[1]) && Number.isFinite(values[2])) || values.every(Number.isFinite)
}
