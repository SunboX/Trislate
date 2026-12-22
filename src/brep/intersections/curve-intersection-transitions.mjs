/** Resolves and compares transitions at planar intersections. */
export class CurveIntersectionTransitions {
    // Implicit and parametric curve intersection uses these two geometric tests independently of coincidence tolerance.
    static #ANGULAR_TOLERANCE = 1e-8
    static #NULL_DERIVATIVE = 1e-12

    /**
     * Applies intersection transition classification for the duplicate check.
     * @param {object} context Curve adaptors for this intersection.
     * @param {number[]} point First and second parameters with their position enums.
     * @returns {object[]} Transition descriptors for the first and second curves.
     */
    static resolve(context, point) {
        const first = context.firstCurve.derivatives(point[0])
        const second = context.secondCurve.derivatives(point[1])
        let firstTangent = first.d1
        let secondTangent = second.d1
        let firstMagnitude = CurveIntersectionTransitions.#magnitude(firstTangent)
        let secondMagnitude = CurveIntersectionTransitions.#magnitude(secondTangent)
        let cross = CurveIntersectionTransitions.#crossed(firstTangent, secondTangent)
        if (
            firstMagnitude > CurveIntersectionTransitions.#NULL_DERIVATIVE &&
            secondMagnitude > CurveIntersectionTransitions.#NULL_DERIVATIVE &&
            Math.abs(cross) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE * (firstMagnitude * secondMagnitude)
        ) {
            return cross < 0 ? [{ type: 0 }, { type: 1 }] : [{ type: 1 }, { type: 0 }]
        }

        let firstCurvature = true
        let secondCurvature = true
        if (CurveIntersectionTransitions.#squaredMagnitude(firstTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
            firstTangent = first.d2
            firstCurvature = false
            if (CurveIntersectionTransitions.#squaredMagnitude(firstTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
                return [{ type: 3 }, { type: 3 }]
            }
        }
        if (CurveIntersectionTransitions.#squaredMagnitude(secondTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
            secondTangent = second.d2
            secondCurvature = false
            if (CurveIntersectionTransitions.#squaredMagnitude(secondTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
                return [{ type: 3 }, { type: 3 }]
            }
        }
        cross = CurveIntersectionTransitions.#crossed(firstTangent, secondTangent)
        firstMagnitude = CurveIntersectionTransitions.#magnitude(firstTangent)
        secondMagnitude = CurveIntersectionTransitions.#magnitude(secondTangent)
        if (Math.abs(cross) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE * (firstMagnitude * secondMagnitude)) {
            return cross < 0 ? [{ type: 0 }, { type: 1 }] : [{ type: 1 }, { type: 0 }]
        }

        const opposite = firstTangent[0] * secondTangent[0] + firstTangent[1] * secondTangent[1] < 0
        let firstSituation = 2
        let secondSituation = 2
        if (firstCurvature || secondCurvature) {
            const normal = [-firstTangent[1], firstTangent[0]]
            const firstValue = firstCurvature ? normal[0] * first.d2[0] + normal[1] * first.d2[1] : 0
            const secondValue = secondCurvature ? normal[0] * second.d2[0] + normal[1] * second.d2[1] : 0
            if (Math.abs(firstValue - secondValue) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE) {
                if (secondValue > firstValue) {
                    secondSituation = 0
                    firstSituation = opposite ? 0 : 1
                } else {
                    secondSituation = 1
                    firstSituation = opposite ? 1 : 0
                }
            }
        }
        return [
            { type: 2, tangent: true, situation: firstSituation, opposite },
            { type: 2, tangent: true, situation: secondSituation, opposite }
        ]
    }

    /**
     * Tests two transition records for equality before storing an intersection.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Value produced by the current operation.
     */
    static equal(first, second) {
        return first.every((transition, index) => {
            const other = second[index]
            return (
                transition.type === other.type &&
                (transition.type !== 2 ||
                    (transition.tangent === other.tangent &&
                        transition.situation === other.situation &&
                        transition.opposite === other.opposite))
            )
        })
    }

    /**
     * Computes 2D cross product without changing evaluation order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #crossed(first, second) {
        return first[0] * second[1] - first[1] * second[0]
    }

    /**
     * Computes squared 2D vector length.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number} Value.
     */
    static #squaredMagnitude(vector) {
        return vector[0] * vector[0] + vector[1] * vector[1]
    }

    /**
     * Computes 2D vector length.
     * @param {unknown} vector Direction or displacement components used by the computation.
     * @returns {number} Value.
     */
    static #magnitude(vector) {
        return Math.sqrt(CurveIntersectionTransitions.#squaredMagnitude(vector))
    }
}
