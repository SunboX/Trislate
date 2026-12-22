import { AnalyticSurfacePosition } from '../../../../../brep/surfaces/analytic/position.mjs'

/**
 * Finds projected source endpoints on a cylinder's natural U-boundary iso-lines.
 *
 * Measure distances to the two seam generators at U = 0 and U = 2π independently
 * of whether the entire curve follows a generator. Accepted endpoint coordinates
 * replace the first and last UV samples before interpolation. All lengths and
 * tolerances are in working units.
 * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number}} surface
 *     Cylinder frame and radius in working units.
 * @param {number[][]} points Source curve's first and last evaluated points. They are read only.
 * @returns {(number[]|null)[]} Accepted endpoint UVs, or null for endpoints outside coincidenceTolerance. The caller owns the result.
 */
export function resolveCylinderBoundaryIsoEndpointUvs(surface, points) {
    const result = [null, null]
    if (surface?.type !== 'cylinder') {
        return result
    }
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    const zAxis = surface.zAxis
    const hasFirstPoint = points.length > 0
    const hasLastPoint = points.length > 1
    // Axial parameter and square distance of each endpoint on the current generator.
    const first = [0, 0]
    const last = [0, 0]
    let firstMinimumDistance = 4 * coincidenceToleranceSquared
    let lastMinimumDistance = 4 * coincidenceToleranceSquared
    for (let seam = 0; seam < 2; seam += 1) {
        const u = seam === 0 ? 0 : Math.PI * 2
        // Evaluate the generator origin at (u, 0), adding both radial terms before
        // translation. Rounding can break ties between the two seam generators.
        const origin = AnalyticSurfacePosition.evaluateCylinderPosition(surface, u, 0)
        const firstAccepted = hasFirstPoint && measureGeneratorCandidate(points[0], origin, zAxis, coincidenceToleranceSquared, first)
        const lastAccepted = hasLastPoint && measureGeneratorCandidate(points[1], origin, zAxis, coincidenceToleranceSquared, last)
        if (firstAccepted && lastAccepted && Math.abs(first[0] - last[0]) < 1e-9) {
            continue
        }
        if (firstAccepted && (result[0] === null || first[1] < firstMinimumDistance)) {
            result[0] = [u, first[0]]
            firstMinimumDistance = first[1]
        }
        if (lastAccepted && (result[1] === null || last[1] < lastMinimumDistance)) {
            result[1] = [u, last[0]]
            lastMinimumDistance = last[1]
        }
    }
    return result
}

/**
 * Projects one endpoint onto a seam generator and checks the squared distance against the tolerance.
 *
 * The generator is the line through `origin` along the cylinder axis. Each coordinate keeps the
 * operation order of the per-axis form: the difference to the origin first, then the axial dot
 * product summed in X, Y, Z order, then the residual against `origin + parameter * axis`.
 *
 * @param {ArrayLike<number>} point Evaluated source endpoint in working units. It is read only.
 * @param {ArrayLike<number>} origin Generator point at V = 0. It is read only.
 * @param {ArrayLike<number>} zAxis Unit cylinder axis. It is read only.
 * @param {number} coincidenceToleranceSquared Squared linear tolerance.
 * @param {number[]} out Caller-owned pair receiving the axial parameter at `0` and the square distance at `1`.
 *     Both entries are meaningful only when the function returns `true`.
 * @returns {boolean} `true` when the point lies within coincidenceTolerance of the generator inside the bounded range.
 */
function measureGeneratorCandidate(point, origin, zAxis, coincidenceToleranceSquared, out) {
    const x = point[0]
    const y = point[1]
    const z = point[2]
    const parameter = (x - origin[0]) * zAxis[0] + (y - origin[1]) * zAxis[1] + (z - origin[2]) * zAxis[2]
    // Restrict the infinite generator to axial parameters between −1000 and 1000.
    if (parameter < -1000 || parameter > 1000) {
        return false
    }
    const residualX = x - (origin[0] + parameter * zAxis[0])
    const residualY = y - (origin[1] + parameter * zAxis[1])
    const residualZ = z - (origin[2] + parameter * zAxis[2])
    const squareDistance = residualX * residualX + residualY * residualY + residualZ * residualZ
    if (!(squareDistance <= coincidenceToleranceSquared)) {
        return false
    }
    out[0] = parameter
    out[1] = squareDistance
    return true
}
