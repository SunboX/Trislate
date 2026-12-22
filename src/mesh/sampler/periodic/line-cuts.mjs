import { PeriodicCutPlacement } from './cut-placement.mjs'

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Intersects a retained straight pcurve after shell assembly's periodic placement.
 * Wire splitting along a line calls periodic range normalization with [seam-period,seam]
 * before 2D curve intersection intersects the translated coefficients. The interval's
 * computed width can differ from the nominal period; moving a solved parameter
 * by a period afterward does not preserve the intersection arithmetic.
 * @param {object} pcurve Stored straight pcurve, optionally retaining working units.
 * @param {number[]} domain Increasing source-curve parameter interval.
 * @param {number} seam Periodic cutting line's U coordinate.
 * @param {number} [period=Math.PI*2] Surface period.
 * @returns {number[]} Strictly interior split parameters in intersection order.
 */
export function resolvePeriodicLineCutParameters(pcurve, domain, seam, period = Math.PI * 2) {
    return resolvePeriodicGridLineCutParameters(pcurve, domain, seam, seam + period - seam)
}

/**
 * Intersects the translated raw line using the grid span stored in shell assembly setup.
 * Rectangularly trimmed surface can adjust both joints independently of the selected periodic seam.
 * @param {object} pcurve Stored straight pcurve, optionally retaining working units.
 * @param {number[]} domain Increasing source-curve parameter interval.
 * @param {number} seam Working coordinate of the vertical cutting line.
 * @param {number} compositionPeriod Actual upper joint minus lower joint.
 * @returns {number[]} Strictly interior pcurve intersection parameters.
 */
export function resolvePeriodicGridLineCutParameters(pcurve, domain, seam, compositionPeriod) {
    const working = pcurve?.workingUnitPcurve ?? pcurve
    // 2D curve intersection dispatches two lines to conic intersection.
    // Its line-line intersection angular threshold is 1e-15.
    if (working?.type !== 'line' || Math.abs(working.direction[0]) < 1e-15) {
        return []
    }
    const [first, last] = domain
    let origin = working.origin[0]
    const direction = working.direction[0]
    const endpoints = domain.map((parameter) => origin + parameter * direction)
    const minimum = Math.min(...endpoints)
    const maximum = Math.max(...endpoints)
    const shift = PeriodicCutPlacement.shift(minimum, seam, compositionPeriod)
    origin += shift
    const upperDifference = maximum + shift - seam
    const nextShift = upperDifference > 0 ? -compositionPeriod : compositionPeriod
    const iterations = Math.trunc(1 + Math.abs(upperDifference) / compositionPeriod)
    const cuts = []
    for (let iteration = 0; iteration < iterations; iteration += 1) {
        // Line coincidence test promotes an isolated
        // intersection to a segment when both trim endpoints lie within
        // the greater of the intersection and parameter tolerances of the cutting line. Shell assembly
        // handles that segment as an on-seam edge; it does not split its middle.
        const coincident =
            Math.abs(origin + first * direction - seam) < PARAMETRIC_COINCIDENCE_TOLERANCE &&
            Math.abs(origin + last * direction - seam) < PARAMETRIC_COINCIDENCE_TOLERANCE
        const parameter = (seam - origin) / direction
        if (!coincident && parameter > first + PARAMETRIC_COINCIDENCE_TOLERANCE && parameter < last - PARAMETRIC_COINCIDENCE_TOLERANCE) {
            cuts.push(parameter)
        }
        origin += nextShift
    }
    return cuts
}
