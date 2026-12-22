/**
 * Selects the shorter retraced straight pcurve using bounded projections.
 * @param {object} first Previous transferred edge.
 * @param {object} second Current transferred edge.
 * @param {number} tolerance Wire fixer's current minimum tolerance in working units.
 * @returns {{shortSecond: boolean, parameter: number}|null} Notch decision.
 */
export function describeLineNotch(first, second, tolerance) {
    if (first.curve?.type !== 'line' || second.curve?.type !== 'line' || first.id === second.id) {
        return null
    }
    if (first.vertices[1].id !== second.vertices[0].id) {
        return null
    }
    const firstEnd = first.range[first.reversed ? 0 : 1],
        secondStart = second.range[second.reversed ? 1 : 0]
    const a = first.value2d(firstEnd),
        b = second.value2d(secondStart)
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > tolerance) {
        return null
    }
    const u = first.curve.direction.map((v) => v * (first.reversed ? 1 : -1))
    const v = second.curve.direction.map((v) => v * (second.reversed ? -1 : 1))
    if (Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) > 0.1) {
        return null
    }
    const ontoFirst = project(first, second.value2d(second.range[second.reversed ? 0 : 1]))
    const ontoSecond = project(second, first.value2d(first.range[first.reversed ? 1 : 0]))
    if (ontoFirst.distance > tolerance && ontoSecond.distance > tolerance) {
        return null
    }
    const shortSecond = ontoFirst.distance < ontoSecond.distance
    const short = shortSecond ? second : first,
        long = shortSecond ? first : second
    let parameter = short.range[0]
    const step = (short.range[1] - short.range[0]) / 23
    for (let index = 1; index < 23; index += 1, parameter += step) {
        if (project(long, short.value2d(parameter)).distance > tolerance) {
            return null
        }
    }
    return { shortSecond, parameter: (shortSecond ? ontoFirst : ontoSecond).parameter }
}

/**
 * Projects onto a bounded straight pcurve.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `range`, `curve`, `value2d`.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @returns {{ parameter: number, distance: number }} Value.
 */
function project(edge, point) {
    const { origin, direction } = edge.curve
    const raw = (point[0] - origin[0]) * direction[0] + (point[1] - origin[1]) * direction[1]
    const parameter = Math.max(edge.range[0], Math.min(edge.range[1], raw))
    const projected = edge.value2d(parameter)
    return { parameter, distance: Math.hypot(projected[0] - point[0], projected[1] - point[1]) }
}
