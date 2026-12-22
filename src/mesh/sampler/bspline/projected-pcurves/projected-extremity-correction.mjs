import { DegeneratePcurveSamples } from './projected-degenerate-samples.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'

/**
 * Applies projection endpoint correction after the dense walk.
 * Unlike projection at a surface singularity, this pass uses each transferred vertex's tolerance,
 * then intersects successive projected chords with the endpoint's fixed-coordinate iso.
 * @param {object} surface Working support with its natural parameter domains.
 * @param {object} curve Transferred 3D curve.
 * @param {object[]} samples Mutable parameter/UV walk.
 * @param {object} options Projection and vertex tolerances.
 * @param {function(number[],number[]):number[]} project Continued surface projection.
 * @returns {void}
 */
export function correctProjectedCurveExtremities(surface, curve, samples, options, project) {
    if (samples.length < 3) {
        return
    }
    const singularities = DegeneratePcurveSamples.collectProjectedSurfaceSingularities(surface, 1e-7)
    for (const singularity of singularities) {
        for (const [endpoint, direction] of [
            [0, 1],
            [samples.length - 1, -1]
        ]) {
            const point = value(curve, samples[endpoint].parameter)
            const delta = point.map((v, axis) => v - singularity.position[axis])
            const tolerance = options.computedProjectionEndpointTolerances?.[endpoint === 0 ? 0 : 1] ?? 1e-7
            if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > tolerance) {
                continue
            }
            const free = singularity.freeAxis,
                fixed = 1 - free
            const end = samples[endpoint].uv,
                finish = end[fixed]
            let first = samples[endpoint + 2 * direction].uv.slice()
            let second = samples[endpoint + direction].uv.slice()
            let firstParameter = samples[endpoint + 2 * direction].parameter
            let secondParameter = samples[endpoint + direction].parameter
            const endParameter = samples[endpoint].parameter
            if ((singularity.fixedValue > finish && second[fixed] > finish) || (singularity.fixedValue < finish && second[fixed] < finish)) {
                continue
            }
            if (Math.abs(end[free] - second[free]) <= 2 * Math.abs(second[free] - first[free])) {
                continue
            }
            let result = end.slice()
            result[free] = second[free]
            for (;;) {
                if (Math.abs(second[fixed] - finish) <= 2e-9) {
                    break
                }
                const delta = second.map((v, axis) => v - first[axis])
                const square = delta[0] * delta[0] + delta[1] * delta[1]
                if (square <= 1e-32) {
                    break
                }
                const magnitude = Math.sqrt(square)
                const chordDirection = delta.map((v) => v / magnitude)
                const isoDirection = free === 0 ? [1, 0] : [0, 1]
                result = intersectLines(end, isoDirection, first, chordDirection) ?? result
                const previous = first
                first = second
                firstParameter = secondParameter
                secondParameter = (firstParameter + endParameter) / 2
                if (Math.abs(secondParameter - firstParameter) <= 2e-9) {
                    break
                }
                second = project(value(curve, secondParameter), first).slice()
                const periodic = [surface.uPeriodic, surface.vPeriodic]
                for (let axis = 0; axis < 2; axis += 1) {
                    if (!periodic[axis]) {
                        continue
                    }
                    const domain = axis === 0 ? surface.uDomain : surface.vDomain
                    const period = domain[1] - domain[0]
                    while (second[axis] < first[axis] - period / 2) {
                        second[axis] += period
                    }
                    while (second[axis] > first[axis] + period / 2) {
                        second[axis] -= period
                    }
                }
                if (Math.abs(second[free] - first[free]) > 2 * Math.abs(first[free] - previous[free])) {
                    break
                }
            }
            samples[endpoint].uv = result
        }
    }
}

/**
 * Evaluates the supporting 3D curve without clamping its transferred interval.
 * @param {object} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number[]} Value.
 */
function value(curve, parameter) {
    return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter) : CurveGeometry.evaluatePoint(curve, parameter)
}

/**
 * Computes the intersection of two unbounded lines using the second line's parameter.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} firstDirection First direction used by the operation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @param {unknown[]} secondDirection Second direction used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function intersectLines(first, firstDirection, second, secondDirection) {
    const [x1, y1] = firstDirection,
        [x2, y2] = secondDirection
    const dx = second[0] - first[0],
        dy = second[1] - first[1]
    const determinant = y1 * x2 - x1 * y2
    // Angular tolerance shared with curve intersection transition classification.
    if (Math.abs(determinant) < 1e-15) {
        return null
    }
    const v = (dy * x1 - dx * y1) / determinant
    return second.map((coordinate, axis) => coordinate + v * secondDirection[axis])
}
