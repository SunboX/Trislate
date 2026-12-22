/**
 * Measures a 3D line against a 2D line on a plane in working units.
 * Approximation error check uses 22 intervals. A rounded interior
 * station can exceed both endpoint distances, so evaluate the entire lattice.
 * Line point evaluation and plane point evaluation group the products before translation.
 * @param {{origin:number[], direction:number[]}} line Transferred 3D line in working units.
 * @param {{origin:number[], xAxis:number[], yAxis:number[]}} plane Transferred plane frame.
 * @param {{origin:number[], direction:number[]}} pcurve Projected line in the plane's UV frame.
 * @param {number} first First parameter of the trimmed 3D and 2D adaptors.
 * @param {number} last Last parameter of those adaptors.
 * @returns {number} Enlarged maximum distance in working units.
 */
export function measurePlanarLineTolerance(line, plane, pcurve, first, last) {
    const { origin, direction } = line
    const { origin: uvOrigin, direction: uvDirection } = pcurve
    const { origin: location, xAxis, yAxis } = plane
    let maximumSquaredDistance = 0
    for (let index = 0; index <= 22; index += 1) {
        const parameter = ((22 - index) * first + index * last) / 22
        const u = parameter * uvDirection[0] + uvOrigin[0]
        const v = parameter * uvDirection[1] + uvOrigin[1]
        const dx = (parameter * direction[0] + origin[0]) - ((u * xAxis[0] + v * yAxis[0]) + location[0])
        const dy = (parameter * direction[1] + origin[1]) - ((u * xAxis[1] + v * yAxis[1]) + location[1])
        const dz = (parameter * direction[2] + origin[2]) - ((u * xAxis[2] + v * yAxis[2]) + location[2])
        maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
    }
    return Math.sqrt(maximumSquaredDistance) * 1.00001
}
