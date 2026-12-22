/**
 * Intersects a planar line with a hyperbola or parabola in its retained parameterization.
 * Curve intersection's implicit-line/parametric-conic equation is quadratic in the parabola
 * parameter, or in exp(parameter) for a hyperbola. Interval acceptance follows
 * Edge intersection check' parameter tolerance guard.
 * @param {object} line Projected line.
 * @param {number[]} lineRange Increasing line interval.
 * @param {object} conic Projected nonperiodic conic.
 * @param {number[]} conicRange Increasing conic interval.
 * @returns {number[][]} Line/conic crossing parameters.
 */
export function intersectPlanarLineConic(line, lineRange, conic, conicRange) {
    const a = line.direction[1]
    const b = -line.direction[0]
    const c = -(a * line.origin[0] + b * line.origin[1])
    const origin = a * conic.origin[0] + b * conic.origin[1] + c
    const x = a * conic.xAxis[0] + b * conic.xAxis[1]
    const y = a * conic.yAxis[0] + b * conic.yAxis[1]
    const parameters = conic.type === 'parabola'
        ? quadraticRoots(x / (4 * conic.focalLength), y, origin)
        : quadraticRoots(x * conic.majorRadius + y * conic.minorRadius, 2 * origin,
            x * conic.majorRadius - y * conic.minorRadius).filter((value) => value > 0).map(Math.log)
    const result = []
    for (const parameter of parameters) {
        if (parameter < conicRange[0] - 1e-9 || parameter > conicRange[1] + 1e-9) {
            continue
        }
        const uv = conic.evaluateUv(parameter)
        const lineParameter = (uv[0] - line.origin[0]) * line.direction[0] + (uv[1] - line.origin[1]) * line.direction[1]
        if (lineParameter < lineRange[0] - 1e-9 || lineParameter > lineRange[1] + 1e-9) {
            continue
        }
        // Points with two endpoint transitions need no adjacent repair.
        if (lineRange.some((value) => Math.abs(value - lineParameter) <= 1e-10) &&
            conicRange.some((value) => Math.abs(value - parameter) <= 1e-10)) {
            continue
        }
        result.push([lineParameter, parameter])
    }
    return result.sort((first, last) => first[0] - last[0])
}

/**
 * Uses the stable normalized quadratic branch of polynomial root solver.
 * @param {number} a First scalar in the calculation.
 * @param {number} b Second scalar in the calculation.
 * @param {number} c C used by the operation.
 * @returns {number[]} Value.
 */
function quadraticRoots(a, b, c) {
    if (Math.abs(a) <= 1e-30) {
        return Math.abs(b) <= 1e-30 ? [] : [-c / b]
    }
    const p = b / a
    const q = c / a
    let discriminant = p * p - 4 * q
    if (Math.abs(discriminant) <= 3 * Number.EPSILON * (p * p + Math.abs(4 * q))) {
        discriminant = 0
    }
    if (discriminant < 0) {
        return []
    }
    if (discriminant === 0) {
        return [-0.5 * p]
    }
    const first = -(p > 0 ? p + Math.sqrt(discriminant) : p - Math.sqrt(discriminant)) / 2
    return [first, q / first]
}
