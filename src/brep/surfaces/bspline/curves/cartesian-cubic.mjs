/**
 * Evaluates a Cartesian cubic B-spline directly on its four active poles.
 * A cubic de Boor reduction has three blends on the first row, two on the next
 * and one on the last. The weights belong to the flat-knot interval, independent
 * of the XYZ component. Keep the multiply-then-add order in each blend.
 * The position goes to packed storage. The parameter is read from storage as well:
 * the kernel is called without inlining, and a computed double argument would be boxed.
 * @param {number[][]} poles Cartesian control points in working units.
 * @param {number} first Index of the first of four consecutive control points.
 * @param {number[]} knots Full flat-knot array in the curve parameterization.
 * @param {Float64Array} parameters Storage holding the parameter after normalization and trim handling.
 * @param {number} parameterIndex Index of the parameter inside `parameters`.
 * @param {Float64Array} out Destination receiving X, Y and Z.
 * @param {number} offset Index of X inside `out`.
 * @returns {void}
 */
export function writeCartesianCubic(poles, first, knots, parameters, parameterIndex, out, offset) {
    const parameter = parameters[parameterIndex]
    const start = first + 1
    const firstKnot = knots[start]
    const secondKnot = knots[start + 1]
    const thirdKnot = knots[start + 2]
    const fourthKnot = knots[start + 3]
    const fifthKnot = knots[start + 4]
    const sixthKnot = knots[start + 5]
    const leftNumerator = fourthKnot - parameter
    const middleNumerator = fifthKnot - parameter
    const rightNumerator = sixthKnot - parameter
    // A zero difference selects the following pole, as in the general reduction.
    const left = weight(leftNumerator, fourthKnot - firstKnot)
    const middle = weight(middleNumerator, fifthKnot - secondKnot)
    const right = weight(rightNumerator, sixthKnot - thirdKnot)
    const innerLeft = weight(leftNumerator, fourthKnot - secondKnot)
    const innerRight = weight(middleNumerator, fifthKnot - thirdKnot)
    const last = weight(leftNumerator, fourthKnot - thirdKnot)
    const firstPole = poles[first], second = poles[first + 1], third = poles[first + 2], fourth = poles[first + 3]
    // Each third coordinate places a planar pole in z = 0, exactly as `pole[2] ?? 0` does. It is read
    // once through a length guard: a read that can run past the end yields undefined, and V8 then
    // boxes every float64 coordinate loaded at that site, so a planar pole never makes the element
    // read of a spatial pole produce a boxed value. The four reads are written out because the
    // kernel's inlining budget is spent on the six weights, and a returned coordinate is boxed.
    // A number is accepted before the nullish test: comparing a double loaded from a holey array
    // with null or undefined would box it.
    let firstDepth = 0
    if (firstPole.length > 2) {
        const value = firstPole[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            firstDepth = value
        }
    }
    let secondDepth = 0
    if (second.length > 2) {
        const value = second[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            secondDepth = value
        }
    }
    let thirdDepth = 0
    if (third.length > 2) {
        const value = third[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            thirdDepth = value
        }
    }
    let fourthDepth = 0
    if (fourth.length > 2) {
        const value = fourth[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            fourthDepth = value
        }
    }
    // The three components run the same blends with the interval weights, written out per component.
    // Adding positive zero to each control point coordinate normalizes signed zero before blending.
    let a = firstPole[0] + 0
    let b = second[0] + 0
    let c = third[0] + 0
    let d = fourth[0] + 0
    let ab = a * left + (1 - left) * b
    let bc = b * middle + (1 - middle) * c
    let cd = c * right + (1 - right) * d
    let abc = ab * innerLeft + (1 - innerLeft) * bc
    let bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset] = abc * last + (1 - last) * bcd
    a = firstPole[1] + 0
    b = second[1] + 0
    c = third[1] + 0
    d = fourth[1] + 0
    ab = a * left + (1 - left) * b
    bc = b * middle + (1 - middle) * c
    cd = c * right + (1 - right) * d
    abc = ab * innerLeft + (1 - innerLeft) * bc
    bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset + 1] = abc * last + (1 - last) * bcd
    a = firstDepth + 0
    b = secondDepth + 0
    c = thirdDepth + 0
    d = fourthDepth + 0
    ab = a * left + (1 - left) * b
    bc = b * middle + (1 - middle) * c
    cd = c * right + (1 - right) * d
    abc = ab * innerLeft + (1 - innerLeft) * bc
    bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset + 2] = abc * last + (1 - last) * bcd
}

/**
 * Computes the weight on the left pole in a de Boor blend.
 * @param {number} numerator Difference between the upper knot and evaluation parameter.
 * @param {number} denominator Length of the active blend interval.
 * @returns {number} Left-pole weight, or zero for a collapsed interval.
 */
function weight(numerator, denominator) {
    return denominator === 0 ? 0 : numerator / denominator
}
