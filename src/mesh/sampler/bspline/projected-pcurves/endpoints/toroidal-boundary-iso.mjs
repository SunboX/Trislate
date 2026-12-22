import { CircularCurveParameters } from '../../../../../brep/curves/circular-point-parameter.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'

const TAU = Math.PI * 2
const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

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
