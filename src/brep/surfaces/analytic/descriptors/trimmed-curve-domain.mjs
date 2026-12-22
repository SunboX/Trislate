/**
 * Applies a STEP `TRIMMED_CURVE` numeric domain to an already described basis curve.
 *
 * @param {object} curve Analytic or B-spline basis curve descriptor.
 * @param {object} trimmedCurve STEP `TRIMMED_CURVE` entity.
 * @returns {object} Curve descriptor constrained to the trimmed parameter interval.
 * @private
 */
export function applyTrimmedCurveDomain(curve, trimmedCurve) {
    let first = resolveTrimmedCurveParameter(trimmedCurve.linkedArgs?.[2], curve.domain?.[0])
    let last = resolveTrimmedCurveParameter(trimmedCurve.linkedArgs?.[3], curve.domain?.[1])
    if (!Number.isFinite(first) || !Number.isFinite(last) || Math.abs(first - last) < 1e-12) {
        return curve
    }

    if (curve.type === 'circle' || curve.type === 'ellipse') {
        const angleScale = Number(trimmedCurve.planeAngleUnitScale) || 1
        first *= angleScale
        last *= angleScale
        // Curve trim assignment applies periodic interval adjustment before
        // exposing the natural V bounds of a surface of revolution.
        const period = Math.PI * 2
        const precision = Math.min(Math.abs(last - first) / 2, 1e-9)
        first -= Math.floor(first / period) * period
        if (period - first < precision) {
            first -= period
        }
        last -= Math.floor((last - first) / period) * period
        if (last - first < precision) {
            last += period
        }
        if (trimmedCurve.linkedArgs?.[4] === '.F.') {
            return {
                ...curve,
                yAxis: curve.yAxis.map((value) => -value),
                zAxis: curve.zAxis.map((value) => -value),
                domain: [period - last, period - first]
            }
        }
        return { ...curve, domain: [first, last] }
    }

    if (curve.type === 'bspline_curve' && curve.periodic !== true && Array.isArray(curve.domain)) {
        // Trimmed curve construction clamps nonperiodic trim selects to the
        // basis domain before constructing trimmed curve. Even a trim just
        // outside the last knot must retain the exact natural knot value.
        first = Math.min(curve.domain[1], Math.max(curve.domain[0], first))
        last = Math.min(curve.domain[1], Math.max(curve.domain[0], last))
    }

    return {
        ...curve,
        domain: [Math.min(first, last), Math.max(first, last)]
    }
}

/**
 * Resolves the numeric parameter from one STEP trim select list.
 *
 * @param {unknown} trimSelect STEP trim select value.
 * @param {number|undefined} fallback Fallback parameter when the select stores only points.
 * @returns {number} Numeric trim parameter.
 * @private
 */
function resolveTrimmedCurveParameter(trimSelect, fallback) {
    const values = Array.isArray(trimSelect) ? trimSelect : [trimSelect]
    for (const value of values) {
        if (value?.name === 'PARAMETER_VALUE') {
            // A STEP trimming_select wraps a numeric parameter in PARAMETER_VALUE. The wrapper
            // is a linked typed parameter, not directly coercible to Number.
            return resolveTrimmedCurveParameter(value.linkedArgs?.[0], fallback)
        }
        const parameter = Number(value)
        if (Number.isFinite(parameter)) {
            return parameter
        }
    }

    return Number(fallback)
}
