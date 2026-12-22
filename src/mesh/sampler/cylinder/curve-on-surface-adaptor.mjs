import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

const ANGULAR_PRECISION = 1e-12 // Angular tolerance in radians for classifying isoparametric lines.

/**
 * Builds an analytic evaluator for a cylindrical generator or circle.
 * Ignore transverse slopes below the angular tolerance on isoparametric lines and
 * construct the exact line or circle before applying the origin and orientation.
 * Evaluating the original UV on the cylinder changes edge validation's distance.
 * @param {object} surface Cylinder in working coordinates.
 * @param {object} pcurve Retained 2D line descriptor.
 * @returns {((parameter: number) => number[])|null} Analytic adaptor, or an unsupported curve.
 */
export function createCylinderCurveOnSurfaceEvaluator(surface, pcurve) {
    if (surface?.type !== 'cylinder' || pcurve?.type !== 'line') {
        return null
    }
    const [u, v] = pcurve.origin
    const [du, dv] = pcurve.direction
    const horizontal = parallelDirection(du, -dv)
    if (horizontal.parallel) {
        // right-handed frame extraction converts an indirect placement to its right-handed frame.
        let z = surface.zAxis
        if (Vector3.dot(Vector3.cross(surface.xAxis, surface.yAxis), z) < 0) {
            z = z.map((value) => -value)
        }
        const basisX = normalize(Vector3.cross(z, Vector3.cross(surface.xAxis, z)))
        const basisY = normalize(Vector3.cross(z, basisX))
        const rotation = { origin: surface.origin, zAxis: normalize(Vector3.cross(surface.xAxis, surface.yAxis)) }
        const vectorRotation = { ...rotation, origin: [0, 0, 0] }
        const origin = LineRevolutionGeometry.rotateRevolutionPoint(
            rotation,
            surface.origin.map((value, axis) => value + surface.zAxis[axis] * v),
            u
        )
        let xAxis = LineRevolutionGeometry.rotateRevolutionPoint(vectorRotation, basisX, u)
        let yAxis = LineRevolutionGeometry.rotateRevolutionPoint(vectorRotation, basisY, u)
        z = normalize(Vector3.cross(xAxis, yAxis))
        if (horizontal.opposite) {
            // frame axis assignment recomputes both in-plane directions.
            z = z.map((value) => -value)
            xAxis = normalize(Vector3.cross(z, Vector3.cross(xAxis, z)))
            yAxis = normalize(Vector3.cross(z, xAxis))
        }
        const circle = { type: 'circle', origin, xAxis, yAxis, zAxis: z, radius: surface.radius }
        return (parameter) => CurveGeometry.evaluatePoint(circle, parameter)
    }
    const vertical = parallelDirection(dv, du)
    if (!vertical.parallel) {
        return null
    }
    // Constant-U generator of the cylinder evaluates first derivative(U, 0), then translates the line by V.
    const point = AnalyticGeometry.evaluateSurface(surface, [u, 0], UNCLAMPED_SURFACE_VALUE).position
    const direction = normalize(surface.zAxis)
    const origin = point.map((value, axis) => value + direction[axis] * v)
    const line = { type: 'line', origin, direction: vertical.opposite ? direction.map((value) => -value) : direction }
    return (parameter) => CurveGeometry.evaluatePoint(line, parameter)
}

/**
 * Applies signed angle between 2D directions and its parallel/opposite comparisons with a unit axis.
 * @param {unknown} cosine Cosine used by the operation.
 * @param {number} sine Sine used by the operation.
 * @returns {{ parallel: boolean, opposite: boolean }} Value.
 */
function parallelDirection(cosine, sine) {
    let angle
    if (cosine > -0.70710678118655 && cosine < 0.70710678118655) {
        angle = sine > 0 ? Math.acos(cosine) : -Math.acos(cosine)
    } else if (cosine > 0) {
        angle = Math.asin(sine)
    } else {
        angle = sine > 0 ? Math.PI - Math.asin(sine) : -Math.PI - Math.asin(sine)
    }
    const magnitude = Math.abs(angle)
    const opposite = Math.PI - magnitude <= ANGULAR_PRECISION
    return { parallel: magnitude <= ANGULAR_PRECISION || opposite, opposite }
}

/**
 * Normalizes a unit direction cross product with coordinate triple's ordered square modulus.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Value produced by the current operation.
 */
function normalize(vector) {
    const length = Math.sqrt(Vector3.dot(vector, vector))
    return vector.map((value) => value / length)
}
