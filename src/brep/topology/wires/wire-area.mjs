import { bsplineCompactKnotCount } from '../../curves/bspline-compact-knot-count.mjs'

/**
 * Computes the fourfold intersection sample count budget shared by
 * Curve sampling and UV face classifier setup.
 * @param {import('./types.mjs').WirePcurveAdaptor} edge Bounded pcurve adaptor.
 * @returns {number} Number of sample parameters, including both endpoints.
 */
export function wireSampleCount(edge) {
    if (edge.curveType === 'line') {
        return 2
    }
    let count = 20
    if (edge.curveType === 'bspline_curve') {
        count = Math.min(300, Math.max(2, bsplineCompactKnotCount(edge.curve) * edge.curve.degree))
    } else if (edge.curveType === 'circle' && edge.radius > 1) {
        count = Math.max(count, Math.trunc((edge.range[1] - edge.range[0]) / 0.283079))
    }
    return count > 2 ? count * 4 : count
}

/**
 * Computes signed wire area with the curve sampling budget.
 * @param {import('./types.mjs').WirePcurveAdaptor[]} edges Stored pcurve adaptors in forward-face traversal order.
 * @returns {number} Signed area, including the closing segment.
 */
export function pcurveWireArea(edges) {
    let firstU, firstV, previousU, previousV
    let area = 0
    let coordinates = new Float64Array(0)
    for (const edge of edges) {
        const [lower, upper] = edge.range
        const count = wireSampleCount(edge)
        const step = (upper - lower) / (count - 1)
        const sampleCount = Math.trunc(count)
        if (coordinates.length < sampleCount * 2) {
            coordinates = new Float64Array(sampleCount * 2)
        }
        // Curve sampling appends each 2D point by value before signed wire area
        // reverses the completed sequence. Keep the same ascending point evaluation calls
        // even when an adaptor reuses its evaluation buffer.
        const valueInto = edge.value2dInto
        for (let index = 0; index < sampleCount; index += 1) {
            const parameter = index === count - 1 ? upper : lower + step * index
            if (valueInto) {
                valueInto(parameter, coordinates, index * 2)
            } else {
                const uv = edge.value2d(parameter)
                coordinates[index * 2] = uv[0]
                coordinates[index * 2 + 1] = uv[1]
            }
        }
        const stride = edge.reversed ? -2 : 2
        let offset = edge.reversed ? (sampleCount - 1) * 2 : 0
        for (let index = 0; index < sampleCount; index += 1) {
            const u = coordinates[offset]
            const v = coordinates[offset + 1]
            if (firstU === undefined) {
                firstU = previousU = u
                firstV = previousV = v
            }
            area += ((previousU - u) * (previousV + v)) / 2
            previousU = u
            previousV = v
            offset += stride
        }
    }
    return firstU === undefined ? 0 : area + ((previousU - firstU) * (previousV + firstV)) / 2
}
