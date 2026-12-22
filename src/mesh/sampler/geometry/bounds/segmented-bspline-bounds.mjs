import { segmentNonperiodicBspline } from '../../../../brep/curves/bspline-segment.mjs'
import { createBsplineBoundsAdaptor } from './bspline-bounds-adaptor.mjs'

/**
 * Applies 3D curve bounding box expansion without the separately retained 3D bounding box gap.
 * The bounding routine clips and segments the basis before bounding box expansion samples each surviving
 * knot span. Its sag enlargement is intersected with the ORIGINAL pole hull.
 * @param {object} curve Nonperiodic clamped spline with compact knots.
 * @param {number[]} range Retained increasing topology access parameter interval.
 * @param {number} tolerance Working-unit edge tolerance used by Parametric.
 * @returns {{min: number[], max: number[]}|null} Unenlarged working-coordinate bounds, or an empty span set.
 */
export function resolveSegmentedBsplineBounds(curve, range, tolerance) {
    const { degree, knots, controlPoints } = curve
    const needSegment = Math.abs(knots[0] - range[0]) > tolerance * 0.01 || Math.abs(knots.at(-1) - range[1]) > tolerance * 0.01
    const segmented = needSegment
        ? segmentNonperiodicBspline(curve, Math.max(range[0], knots[0]), Math.min(range[1], knots.at(-1)))
        : curve
    const domain = [segmented.knots[0], segmented.knots.at(-1)]
    const descriptor = {
        type: 'bspline_curve', degree, domain,
        knotVector: segmented.knots.flatMap((knot, index) => Array(segmented.multiplicities[index]).fill(knot)),
        controlPoints: segmented.controlPoints,
        weights: segmented.weights ?? null
    }
    const adaptor = createBsplineBoundsAdaptor(descriptor, domain)
    const sampled = sampleBsplineBounds(segmented.knots, degree, adaptor.value)
    if (!sampled) {
        return null
    }
    const { min, max, sag } = sampled
    const poleMin = [Infinity, Infinity, Infinity]
    const poleMax = [-Infinity, -Infinity, -Infinity]
    for (const pole of controlPoints) {
        for (let axis = 0; axis < 3; axis += 1) {
        poleMin[axis] = Math.min(poleMin[axis], pole[axis])
        poleMax[axis] = Math.max(poleMax[axis], pole[axis])
    }
    }
    // Geometric bounds's fixed weakness factor is 1.5, not a fitted sampling allowance.
    return {
        min: min.map((value, axis) => Math.max(value - 1.5 * sag, poleMin[axis])),
        max: max.map((value, axis) => Math.min(value + 1.5 * sag, poleMax[axis]))
    }
}

/**
 * Samples knot spans in a single 3D bounding box following curve bounding box construction.
 * @param {number[]} knots Increasing knot or trim boundaries.
 * @param {number} degree Number of sag probes per span.
 * @param {(parameter: number) => number[]} value Curve adaptor point evaluation.
 * @returns {{min: number[], max: number[], sag: number}|null} Sample extrema and largest midpoint sag, or no spans.
 */
export function sampleBsplineBounds(knots, degree, value) {
    let min = null
    let max = null
    /**
     * Adds an exact point evaluation value to the temporary bounding box expansion.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    function add(point) {
        // 3D bounding box update initializes from its first point and subsequently
        // keeps each existing extremum when a comparison is unordered or tied.
        if (!min) {
            min = point.slice()
            max = point.slice()
            return
        }
        for (let axis = 0; axis < 3; axis += 1) {
            if (point[axis] < min[axis]) {
                min[axis] = point[axis]
            }
            if (point[axis] > max[axis]) {
                max[axis] = point[axis]
            }
        }
    }
    let sag = 0
    for (let knot = 0; knot < knots.length - 1; knot += 1) {
        const first = knots[knot]
        const last = knots[knot + 1]
        let previous = value(first)
        add(previous)
        // Parameter tolerance is linear tolerance*0.01, including its rounding.
        if (Math.abs(last - first) <= 1e-7 * 0.01) {
            add(value(first))
            add(value(last))
            continue
        }
        const step = (last - first) / (2 * degree)
        let parameter = first
        for (let index = 0; index < degree; index += 1) {
            parameter += step
            const mid = value(parameter)
            add(mid)
            parameter += step
            const next = value(parameter)
            add(next)
            const dx = (previous[0] + next[0]) / 2 - mid[0]
            const dy = (previous[1] + next[1]) / 2 - mid[1]
            const dz = (previous[2] + next[2]) / 2 - mid[2]
            const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
            if (distance > sag) {
                sag = distance
            }
            previous = next
        }
    }
    return min ? { min, max, sag } : null
}
