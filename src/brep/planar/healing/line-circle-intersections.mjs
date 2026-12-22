/**
 * Intersects trimmed planar lines and circles with conic intersection's
 * geometric tolerance tube and retained parameter ordering.
 *
 * @param {object} line Projected line.
 * @param {number[]} lineRange Retained increasing line interval.
 * @param {object} circle Projected circle.
 * @param {number[]} circleRange Retained increasing circular interval.
 * @returns {number[][]} Line/circle parameters and endpoint positions (0=head, 1=middle, 2=end).
 */
export function intersectPlanarLineCircle(line, lineRange, circle, circleRange) {
    const tolerance = 1e-10
    const [dx, dy] = line.direction
    const offset = circle.origin.map((value, axis) => value - line.origin[axis])
    const distance = Math.abs(offset[0] * dy - offset[1] * dx)
    const radius = circle.majorRadius
    if (distance > radius + tolerance) {
        return []
    }
    let alpha = 0
    if (
        distance <= radius - tolerance ||
        (radius > distance + tolerance && 4 * (radius * radius - distance * distance) > tolerance * tolerance)
    ) {
        alpha = Math.atan2(Math.sqrt(Math.max(0, radius * radius - distance * distance)), distance)
    }
    // implicit line coefficients and signed angle between 2D directions determine the original circle phase.
    const a = dy
    const b = -dx
    const c = -(a * line.origin[0] + b * line.origin[1])
    const signedDistance = a * circle.origin[0] + b * circle.origin[1] + c
    let angle = directionAngle(circle.xAxis, line.direction) + (signedDistance > 0 ? Math.PI / 2 : -Math.PI / 2)
    if (angle < 0) {
        angle += Math.PI * 2
    } else if (angle > Math.PI * 2) {
        angle -= Math.PI * 2
    }
    const direct = circle.xAxis[0] * circle.yAxis[1] - circle.xAxis[1] * circle.yAxis[0] > 0
    const phases = alpha * radius < tolerance ? [angle] : [angle - alpha, angle + alpha]
    const result = []
    for (let phase of phases) {
        if (!direct) {
            phase = -phase
        }
        // Curve intersection's periodic interval normalizes the geometric interval before
        // intersecting the trim domain, then normalizes the resulting interval again.
        // Line projection and domain clipping evaluates that canonical representative;
        // only the exported circular parameter is shifted back into the original trim.
        while (phase > Math.PI * 2) {
            phase -= Math.PI * 2
        }
        while (phase < 0) {
            phase += Math.PI * 2
        }
        phase += Math.ceil((circleRange[0] - tolerance / radius - phase) / (Math.PI * 2)) * Math.PI * 2
        if (phase > circleRange[1] + tolerance / radius) {
            continue
        }
        const circlePosition = positionOnCurve(phase, circleRange, tolerance / radius)
        if (circlePosition !== 1) {
            phase = circleRange[circlePosition === 0 ? 0 : 1]
        }
        let projectionPhase = phase
        if (circlePosition === 1) {
            while (projectionPhase > Math.PI * 2) {
                projectionPhase -= Math.PI * 2
            }
            while (projectionPhase < 0) {
                projectionPhase += Math.PI * 2
            }
        }
        const point = circle.evaluateUv(projectionPhase)
        let parameter = (point[0] - line.origin[0]) * dx + (point[1] - line.origin[1]) * dy
        if (parameter < lineRange[0] - tolerance || parameter > lineRange[1] + tolerance) {
            continue
        }
        const linePosition = positionOnCurve(parameter, lineRange, tolerance)
        if (linePosition !== 1) {
            parameter = lineRange[linePosition === 0 ? 0 : 1]
        }
        result.push([parameter, phase, linePosition, circlePosition])
    }
    return result.sort((first, second) => first[0] - second[0])
}

/**
 * Classifies 2D intersection results endpoint tolerance without changing an interior parameter.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {number} Value.
 */
function positionOnCurve(parameter, range, tolerance) {
    if (Math.abs(parameter - range[0]) <= tolerance) {
        return 0
    }
    if (Math.abs(parameter - range[1]) <= tolerance) {
        return 2
    }
    return 1
}

/**
 * Computes the signed angle between two unit directions using asin or acos.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function directionAngle(first, second) {
    const cosine = first[0] * second[0] + first[1] * second[1]
    const sine = first[0] * second[1] - first[1] * second[0]
    if (cosine > -0.70710678118655 && cosine < 0.70710678118655) {
        return sine > 0 ? Math.acos(cosine) : -Math.acos(cosine)
    }
    if (cosine > 0) {
        return Math.asin(sine)
    }
    return sine > 0 ? Math.PI - Math.asin(sine) : -Math.PI - Math.asin(sine)
}
