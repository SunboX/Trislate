import { TorusChordCache } from '../../../torus/chord-cache.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry, AnalyticSurfacePosition } from '../../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularCurveParameters } from '../../../../../brep/curves/curve-projection.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { ConeRange } from '../../../bands/conical/cone-range.mjs'

const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

/**
 * Squares the working tolerance. Values above one reset to the same binary64
 * product that supplies the lower bound for small tolerances.
 * @param {number} precision Projection precision in working units.
 * @returns {number} Initial squared distance for the strict endpoint-cache test.
 */
export function projectedLineSquareTolerance(precision) {
    const squared = precision * precision
    return squared > 1 ? SQUARE_COINCIDENCE_TOLERANCE : Math.max(squared, SQUARE_COINCIDENCE_TOLERANCE)
}

/**
 * Projects both toroidal endpoints before the two interior probes.
 * Pcurve construction retains the last cache hit among all four probes as the saved
 * periodic coordinate. A near-end interior probe can replace an endpoint hit.
 * @param {object} curve Transferred supporting curve.
 * @param {object} surface Transferred toroidal support.
 * @param {number[]} parameters First, second, penultimate and last parameters.
 * @param {object} options Working precision and preceding 3D curve/UV endpoint cache.
 * @returns {{probes: number[][], savedIndex: number, savedUv: number[]|null}} Raw projections and the saved cache point.
 */
export function projectToroidalEndpointProbes(curve, surface, parameters, options = {}) {
    const probes = new Array(4)
    const precision = Number(options.modelPrecision) || 1e-7
    let toleranceSquared = projectedLineSquareTolerance(precision)
    let savedIndex = -1
    let savedUv = null
    for (const index of [0, 3, 1, 2]) {
        const point =
            curve.type === 'bspline_curve'
                ? BsplineCurve.evaluateParametricPosition(curve, parameters[index])
                : CurveGeometry.evaluatePoint(curve, parameters[index])
        TorusChordCache.recordProbe(point, toleranceSquared, index)
        const cached = options.endpointProjectionCache?.find((entry) => {
            const x = entry.point[0] - point[0]
            const y = entry.point[1] - point[1]
            const z = entry.point[2] - point[2]
            return x * x + y * y + z * z < toleranceSquared
        })
        const seed =
            cached?.uv ?? (index === 0 ? options.endpointProjectionSeeds?.[0] : index === 3 ? options.endpointProjectionSeeds?.[1] : null)
        if (seed) {
            savedIndex = index
            savedUv = seed
        }
        // Analytic projection from the previous UV returns the canonical torus projection. The
        // cache selects the later periodic window without translating this UV.
        probes[index] = AnalyticGeometry.projectToSurface(surface, point)
        const projected = AnalyticGeometry.evaluateSurface(surface, probes[index]).position
        const x = projected[0] - point[0]
        const y = projected[1] - point[1]
        const z = projected[2] - point[2]
        const gap = Math.sqrt(x * x + y * y + z * z)
        // Widen the cache search after each projection using its squared distance.
        toleranceSquared = Math.max(toleranceSquared, gap * gap)
    }
    return { probes, savedIndex, savedUv }
}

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

const TAU = Math.PI * 2

/**
 * Tests the four natural boundary circles of a torus. An endpoint can lie on a
 * boundary even when the intervening curve leaves it. Accepted UVs take precedence
 * over cached projections.
 * Geometry must already use working length units.
 * @param {object} surface Working toroidal support.
 * @param {number[][]} points First and last evaluated source curve points.
 * @returns {(number[]|null)[]} Accepted endpoint UVs.
 */
export function resolveToroidalBoundaryIsoEndpointUvs(surface, points) {
    const result = [null, null]
    if (surface?.type !== 'torus') {
        return result
    }
    const minimumDistances = [4 * SQUARE_COINCIDENCE_TOLERANCE, 4 * SQUARE_COINCIDENCE_TOLERANCE]
    for (const [axis, value] of [[0, 0], [0, TAU], [1, 0], [1, TAU]]) {
        const circle = buildToroidalIsoCircle(surface, axis, value)
        const first = AnalyticGeometry.evaluateCirclePoint(circle, 0)
        const last = AnalyticGeometry.evaluateCirclePoint(circle, TAU)
        const middle = AnalyticGeometry.evaluateCirclePoint(circle, Math.PI)
        if (squareDistance(first, last) <= SQUARE_COINCIDENCE_TOLERANCE && squareDistance(first, middle) <= SQUARE_COINCIDENCE_TOLERANCE) {
            continue
        }
        const occupied = [false, false]
        const candidates = points.map((point) => {
            for (const [index, endpoint] of [first, last].entries()) {
                const distance = squareDistance(point, endpoint)
                if (distance <= SQUARE_COINCIDENCE_TOLERANCE && !occupied[index]) {
                    occupied[index] = true
                    return { parameter: index * TAU, squareDistance: distance }
                }
            }
            const parameter = CircularCurveParameters.projectPointParameterInRange(circle, point, 0, TAU)
            if (parameter === null) {
                return null
            }
            // Square the distance returned by the curve projection when comparing
            // successive boundary candidates. The intermediate rounding can affect ties.
            const distance = Math.sqrt(squareDistance(point, AnalyticGeometry.evaluateCirclePoint(circle, parameter)))
            return distance <= 1e-7 ? { parameter, squareDistance: distance * distance } : null
        })
        if (candidates[0] && candidates[1] && Math.abs(candidates[0].parameter - candidates[1].parameter) < 1e-9) {
            continue
        }
        for (let index = 0; index < candidates.length; index += 1) {
            const candidate = candidates[index]
            if (!candidate || (result[index] !== null && candidate.squareDistance >= minimumDistances[index])) {
                continue
            }
            result[index] = axis === 0 ? [value, candidate.parameter] : [candidate.parameter, value]
            minimumDistances[index] = candidate.squareDistance
        }
    }
    return result
}

/**
 * Constructs constant-parameter circles of a torus, including the radius reversal on a spindle torus.
 * @param {object} surface Support surface descriptor for this operation with `zAxis`, `minorRadius`, `xAxis`.
 * @param {number} axis Axis used by the operation.
 * @param {number} value Input value to evaluate or validate.
 * @returns {{ type: string, origin: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown, radius: unknown }} Toroidal iso circle.
 */
function buildToroidalIsoCircle(surface, axis, value) {
    const cosine = Trigonometry.cos(value)
    const sine = Trigonometry.sin(value)
    if (axis === 0) {
        const radial = normalize(surface.xAxis.map((component, index) => component * cosine + surface.yAxis[index] * sine))
        const zAxis = normalize(Vector3.cross(radial, surface.zAxis))
        // Reorthogonalize the requested X direction with a double cross product.
        const xAxis = normalize(Vector3.cross(Vector3.cross(zAxis, radial), zAxis))
        const yAxis = normalize(Vector3.cross(zAxis, xAxis))
        return {
            type: 'circle',
            origin: surface.origin.map((component, index) => component + radial[index] * surface.majorRadius),
            xAxis, yAxis, zAxis, radius: surface.minorRadius
        }
    }
    const radius = surface.majorRadius + surface.minorRadius * cosine
    return {
        type: 'circle',
        origin: surface.origin.map((component, index) => component + surface.zAxis[index] * (surface.minorRadius * sine)),
        xAxis: surface.xAxis.map((component) => radius < 0 ? -component : component),
        yAxis: surface.yAxis.map((component) => radius < 0 ? -component : component),
        zAxis: surface.zAxis,
        radius: Math.abs(radius)
    }
}

/**
 * Normalizes a direction while preserving vectors of exact unit length.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Value produced by the current operation.
 */
function normalize(vector) {
    const squareLength = vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]
    if (squareLength === 1) {
        return vector
    }
    const length = Math.sqrt(squareLength)
    return vector.map((component) => component / length)
}

/**
 * Computes the squared distance between two points in component order.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squareDistance(first, second) {
    const delta = first.map((component, index) => component - second[index])
    return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
}

/**
 * Finds individual endpoints on a cone's constant-U generators. Near the apex,
 * projection onto a normalized generator can differ from direct recovery of the
 * surface parameters. Interpolation retains the projected coordinates.
 * @param {object} surface Cone in working units.
 * @param {number[][]} points Evaluated 3D curve interval endpoints.
 * @returns {(number[]|null)[]} Accepted boundary-iso endpoint UVs.
 */
export function resolveConeBoundaryIsoEndpointUvs(surface, points) {
    const result = [null, null]
    const distances = [4e-14, 4e-14]
    const sine = Trigonometry.sin(surface.semiAngle)
    const cosine = Trigonometry.cos(surface.semiAngle)
    for (const u of [0, Math.PI * 2]) {
        const origin = ConeRange.evaluatePoint(surface, [u, 0])
        const r1 = sine * Trigonometry.cos(u)
        const r2 = sine * Trigonometry.sin(u)
        const direction = surface.zAxis.map((value, axis) => r1 * surface.xAxis[axis] + r2 * surface.yAxis[axis] + cosine * value)
        const length = Math.sqrt(Vector3.dot(direction, direction))
        const unit = direction.map((value) => value / length)
        const projections = points.map((point) => {
            const parameter = Vector3.dot(
                point.map((value, axis) => value - origin[axis]),
                unit
            )
            if (parameter < -1000 || parameter > 1000) {
                return null
            }
            const residual = point.map((value, axis) => value - (origin[axis] + parameter * unit[axis]))
            const squaredDistance = Vector3.dot(residual, residual)
            return squaredDistance <= 1e-14 ? { parameter, squaredDistance } : null
        })
        if (projections.every(Boolean) && Math.abs(projections[0].parameter - projections[1].parameter) < 1e-9) {
            continue
        }
        projections.forEach((projection, index) => {
            if (projection && (result[index] === null || projection.squaredDistance < distances[index])) {
                result[index] = [u, projection.parameter]
                distances[index] = projection.squaredDistance
            }
        })
    }
    return result
}
