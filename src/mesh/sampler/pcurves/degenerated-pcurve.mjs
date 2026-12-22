/**
 * Constructs wire repair's 2D line for a missing singularity edge.
 * Its normalized direction and retained length must be evaluated again at both
 * endpoints; copying the last UV probe bypasses line arithmetic.
 * @param {object} first Previous retained pcurve endpoint.
 * @param {object} last Next retained pcurve endpoint.
 * @returns {object[]} Two endpoint samples carrying the generated line.
 */
export function buildDegeneratedPcurveSamples(first, last) {
    const du = last.uv[0] - first.uv[0]
    const dv = last.uv[1] - first.uv[1]
    const length = Math.sqrt(du * du + dv * dv)
    const pcurve = {
        type: 'line',
        origin: [...first.uv, 0],
        direction: [du / length, dv / length, 0],
        domain: [0, length]
    }
    return [first, last].map((sample, index) => ({
        position: sample.position.slice(),
        uv: [0, 1].map((axis) => pcurve.origin[axis] + index * length * pcurve.direction[axis]),
        parameter: index * length,
        pcurve
    }))
}
