import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'

/**
 * Reports whether the working-unit copy of a curve would hold exactly the values of its source.
 *
 * Multiplying a binary64 value by one returns that value unchanged, including signed zeros,
 * infinities and NaN. At unit scale the transferred copy therefore equals the descriptor
 * field by field. `BsplineCurve.evaluateParametricPosition` (default options) and
 * `CurveGeometry.evaluatePoint` read descriptor fields only, keep no identity-keyed state and
 * return newly owned points, so the descriptor itself can stand in for the copy. The guards keep
 * every input on the copying path whose copy construction could behave differently.
 *
 * @param {object} curve Source-coordinate curve descriptor.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {boolean} `true` when the descriptor can be evaluated without a working copy.
 */
function isWorkingCurveIdentical(curve, scale) {
    if (scale !== 1) {
        return false
    }
    if (curve.type === 'bspline_curve') {
        return Array.isArray(curve.controlPoints)
    }
    return (curve.type === 'line' || curve.type === 'circle' || curve.type === 'ellipse') && Array.isArray(curve.origin)
}

/**
 * Transfers one curve descriptor into working units before point evaluation.
 *
 * An operation-owned STEP descriptor is read-only for its scope, so its transferred copy is a
 * function of the descriptor and `scale` alone. Rails evaluate the same edge curve once per owner
 * and phase; `StepGeometryScope.resolveDerivedGeometry` builds that copy once per scope instead.
 * The variant string distinguishes every scale (binary64 to string is round-trip exact). Both
 * endpoint evaluators read descriptor fields only and keep no identity-keyed state (see
 * `isWorkingCurveIdentical`), and the copy never leaves this module, so the shared frozen copy
 * yields exactly the points of a fresh one. Foreign descriptors are rebuilt on every call.
 *
 * @param {object} curve Source-coordinate curve descriptor; not mutated.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {object} The descriptor itself when its working copy would be identical, otherwise a
 * descriptor whose coordinates and lengths are multiplied by `scale`, shared within the scope for owned sources.
 */
function resolveWorkingCurve(curve, scale) {
    if (isWorkingCurveIdentical(curve, scale)) {
        return curve
    }
    return StepGeometryScope.resolveDerivedGeometry(curve, 'projection-endpoint-working:' + scale, () => buildWorkingCurve(curve, scale))
}

/**
 * Builds the working-unit copy of one curve descriptor.
 *
 * @param {object} curve Source-coordinate curve descriptor; not mutated.
 * @param {number} scale Working units per source coordinate unit.
 * @returns {object} New descriptor whose coordinates and lengths are multiplied by `scale`.
 */
function buildWorkingCurve(curve, scale) {
    if (curve.type === 'bspline_curve') {
        return { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    }
    return {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
        ...(['ellipse', 'hyperbola'].includes(curve.type)
            ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale }
            : {}),
        ...(curve.type === 'parabola' ? { focalLength: curve.focalLength * scale } : {})
    }
}

/**
 * Evaluates the 3D curve endpoints retained by pcurve construction's projection cache in working units.
 * STEP transfers curve coordinates before point evaluation. Scaling an evaluated endpoint changes the
 * distance ordering between a closed conic's independently evaluated first and last points.
 * @param {object} curve Source-coordinate curve descriptor.
 * @param {number[]} domain Retained parameter interval; only its first two entries are evaluated.
 * @param {number} scale Working units per source coordinate unit.
 * @param {boolean} [workingParameters=false] Whether the interval already uses the transferred parameter units.
 * @returns {{first: number[], last: number[]}} Newly owned working 3D curve endpoint values; an
 * entry is `undefined` when `domain` has no parameter for it.
 */
export function evaluateProjectionCurveEndpoints(curve, domain, scale, workingParameters = false) {
    const workingCurve = resolveWorkingCurve(curve, scale)
    const isBspline = curve.type === 'bspline_curve'
    // A line or parabola parameter is a length and is transferred with the coordinates.
    const scalesParameter = !isBspline && !workingParameters && (curve.type === 'line' || curve.type === 'parabola')
    let first
    let last
    // The first endpoint is evaluated before the last, in the order of the retained interval.
    if (domain.length > 0) {
        const parameter = scalesParameter ? domain[0] * scale : domain[0]
        first = isBspline ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter) : CurveGeometry.evaluatePoint(workingCurve, parameter)
    }
    if (domain.length > 1) {
        const parameter = scalesParameter ? domain[1] * scale : domain[1]
        last = isBspline ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter) : CurveGeometry.evaluatePoint(workingCurve, parameter)
    }
    return { first, last }
}
