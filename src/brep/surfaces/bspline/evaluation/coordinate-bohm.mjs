/**
 * Applies Boehm knot-span reduction's fixed dimension-3 case, including pointer-offset storage.
 * @param {number} parameter Evaluation parameter.
 * @param {number} degree Curve degree.
 * @param {number} derivativeOrder Highest derivative factor to retain.
 * @param {ArrayLike<number>} knots Local 2*degree knot window, read as the divided differences advance.
 * @param {{[index: number]: number}} poles Mutable coordinate storage. Each intermediate calculation writes back at the storage precision.
 * @param {number} offset First scalar of the active block.
 * @returns {void}
 */
export function applyCoordinateBohm3(parameter, degree, derivativeOrder, knots, poles, offset) {
    const maxOrder = Math.min(derivativeOrder, degree)
    let doubledDegreeOffset = (degree << 1) + 1
    for (let level = 0; level < degree; level++) {
        doubledDegreeOffset--
        let poleOffset = offset + degree * 3
        let previousPoleOffset = poleOffset - 3
        let knotOffset = doubledDegreeOffset
        for (let index = degree - 1; index >= level; index--) {
            knotOffset--
            const coefficient = knots[knotOffset] === knots[index] ? 0 : 1 / (knots[knotOffset] - knots[index])
            poles[poleOffset + 0] -= poles[previousPoleOffset + 0]
            poles[poleOffset + 0] *= coefficient
            poles[poleOffset + 1] -= poles[previousPoleOffset + 1]
            poles[poleOffset + 1] *= coefficient
            poles[poleOffset + 2] -= poles[previousPoleOffset + 2]
            poles[poleOffset + 2] *= coefficient
            poleOffset -= 3
            previousPoleOffset -= 3
        }
    }
    let baseOffset = offset - 3
    for (let level = 0; level < degree; level++) {
        baseOffset += 3
        let poleOffset = baseOffset
        let nextPoleOffset = poleOffset + 3
        const coefficient = parameter - knots[level]
        for (let index = level; index >= 0; index--) {
            poles[poleOffset + 0] += coefficient * poles[nextPoleOffset + 0]
            poles[poleOffset + 1] += coefficient * poles[nextPoleOffset + 1]
            poles[poleOffset + 2] += coefficient * poles[nextPoleOffset + 2]
            poleOffset -= 3
            nextPoleOffset -= 3
        }
    }
    let factor = degree
    let remainingDegree = degree
    let poleOffset = offset + 3
    for (let order = 1; order <= maxOrder; order++) {
        poles[poleOffset + 0] *= factor
        poles[poleOffset + 1] *= factor
        poles[poleOffset + 2] *= factor
        poleOffset += 3
        remainingDegree--
        factor *= remainingDegree
    }
}

/**
 * Applies Boehm knot-span reduction's fixed dimension-4 case, including pointer-offset storage.
 * @param {number} parameter Evaluation parameter.
 * @param {number} degree Curve degree.
 * @param {number} derivativeOrder Highest derivative factor to retain.
 * @param {ArrayLike<number>} knots Local 2*degree knot window, read as the divided differences advance.
 * @param {{[index: number]: number}} poles Mutable coordinate storage. Each intermediate calculation writes back at the storage precision.
 * @param {number} offset First scalar of the active block.
 * @returns {void}
 */
export function applyCoordinateBohm4(parameter, degree, derivativeOrder, knots, poles, offset) {
    const maxOrder = Math.min(derivativeOrder, degree)
    let doubledDegreeOffset = (degree << 1) + 1
    for (let level = 0; level < degree; level++) {
        doubledDegreeOffset--
        let poleOffset = offset + degree * 4
        let previousPoleOffset = poleOffset - 4
        let knotOffset = doubledDegreeOffset
        for (let index = degree - 1; index >= level; index--) {
            knotOffset--
            const coefficient = knots[knotOffset] === knots[index] ? 0 : 1 / (knots[knotOffset] - knots[index])
            poles[poleOffset + 0] -= poles[previousPoleOffset + 0]
            poles[poleOffset + 0] *= coefficient
            poles[poleOffset + 1] -= poles[previousPoleOffset + 1]
            poles[poleOffset + 1] *= coefficient
            poles[poleOffset + 2] -= poles[previousPoleOffset + 2]
            poles[poleOffset + 2] *= coefficient
            poles[poleOffset + 3] -= poles[previousPoleOffset + 3]
            poles[poleOffset + 3] *= coefficient
            poleOffset -= 4
            previousPoleOffset -= 4
        }
    }
    let baseOffset = offset - 4
    for (let level = 0; level < degree; level++) {
        baseOffset += 4
        let poleOffset = baseOffset
        let nextPoleOffset = poleOffset + 4
        const coefficient = parameter - knots[level]
        for (let index = level; index >= 0; index--) {
            poles[poleOffset + 0] += coefficient * poles[nextPoleOffset + 0]
            poles[poleOffset + 1] += coefficient * poles[nextPoleOffset + 1]
            poles[poleOffset + 2] += coefficient * poles[nextPoleOffset + 2]
            poles[poleOffset + 3] += coefficient * poles[nextPoleOffset + 3]
            poleOffset -= 4
            nextPoleOffset -= 4
        }
    }
    let factor = degree
    let remainingDegree = degree
    let poleOffset = offset + 4
    for (let order = 1; order <= maxOrder; order++) {
        poles[poleOffset + 0] *= factor
        poles[poleOffset + 1] *= factor
        poles[poleOffset + 2] *= factor
        poles[poleOffset + 3] *= factor
        poleOffset += 4
        remainingDegree--
        factor *= remainingDegree
    }
}
