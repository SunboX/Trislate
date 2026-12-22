/**
 * Describes a STEP conic in its resolved placement frame.
 *
 * Semiaxes and focal distances carry the STEP length unit. Hyperbola parameters are
 * dimensionless, parabola parameters are lengths, and only circles and ellipses are periodic.
 *
 * @param {object} curve Resolved STEP conic entity.
 * @param {object} frame Placement origin and orthonormal axes.
 * @returns {object|null} Analytic conic descriptor, or `null` for an unsupported entity.
 */
export function describeConicCurve(curve, frame) {
    if (curve.name === 'CIRCLE') {
        return { type: 'circle', ...frame, radius: Number(curve.linkedArgs?.[2]) || 0 }
    }
    if (curve.name === 'ELLIPSE' || curve.name === 'HYPERBOLA') {
        return {
            type: curve.name === 'ELLIPSE' ? 'ellipse' : 'hyperbola',
            ...frame,
            majorRadius: Number(curve.linkedArgs?.[2]) || 0,
            minorRadius: Number(curve.linkedArgs?.[3]) || 0,
            degree: 2,
            domain: curve.name === 'ELLIPSE' ? [0, Math.PI * 2] : [-Infinity, Infinity]
        }
    }
    if (curve.name === 'PARABOLA') {
        return {
            type: 'parabola',
            ...frame,
            focalLength: Number(curve.linkedArgs?.[2]) || 0,
            degree: 2,
            domain: [-Infinity, Infinity]
        }
    }
    return null
}
