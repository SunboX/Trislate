/**
 * Projects a point on the curve using a translated dot product.
 *
 * @param {object} surface Plane descriptor.
 * @param {number[]} point Source point.
 * @returns {number[]} Plane parameters.
 */
export function projectPlanarCurvePoint(surface, point) {
    const x = point[0] - surface.origin[0]
    const y = point[1] - surface.origin[1]
    const z = point[2] - surface.origin[2]
    return [
        x * surface.xAxis[0] + y * surface.xAxis[1] + z * surface.xAxis[2],
        x * surface.yAxis[0] + y * surface.yAxis[1] + z * surface.yAxis[2]
    ]
}
