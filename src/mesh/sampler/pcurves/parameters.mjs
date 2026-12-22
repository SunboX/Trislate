/**
 * Exposes a transferred line's pcurve in source parameters while retaining its
 * knot arithmetic. Refitting a scaled polynomial cache changes seam UVs
 * enough to change Delaunay connectivity after unit conversion.
 * @param {object|null} pcurve Stored pcurve in physical line parameters.
 * @param {number} scale Working units per source unit.
 * @returns {object|null} Source-parameter descriptor retaining the working basis.
 */
export function retainPcurveParameters(pcurve, scale) {
    if (!pcurve || scale === 1) {
        return pcurve
    }
    const result = {
        ...pcurve,
        domain: pcurve.domain?.map((value) => value / scale),
        parameterUnitScale: scale,
        parameterDomain: pcurve.domain,
        ...(pcurve.knotVector
            ? {
                  knotVector: pcurve.knotVector.map((value) => value / scale),
                  parameterKnots: pcurve.knotVector
              }
            : {}),
        ...(pcurve.type === 'line'
            ? {
                  direction: pcurve.direction.map((value) => value * scale),
                  parameterDirection: pcurve.direction
              }
            : {})
    }
    const endpoints = Object.getOwnPropertyDescriptor(pcurve, 'projectionEndpointUvs')
    if (endpoints) {
        Object.defineProperty(result, 'projectionEndpointUvs', endpoints)
    }
    return result
}

/**
 * Restores the working parameter basis without replacing healed UV coefficients.
 * @param {object} pcurve Stored source-parameter pcurve.
 * @returns {object} Descriptor for polynomial or underlying-curve evaluation.
 */
export function resolvePcurveParameterBasis(pcurve) {
    if (!pcurve?.parameterUnitScale) {
        return pcurve
    }
    return {
        ...pcurve,
        parameterUnitScale: undefined,
        domain: pcurve.parameterDomain,
        ...(pcurve.parameterKnots ? { knotVector: pcurve.parameterKnots } : {}),
        ...(pcurve.parameterDirection ? { direction: pcurve.parameterDirection } : {})
    }
}
