/**
 * Applies the initial STEP pcurve checks in pcurve validation.
 *
 * Validate the transferred curve parameters in increasing order. A reversed 2D curve is discarded,
 * even when reversing it would put its endpoints close to the 3D curve. Shape fixing subsequently
 * projects a new pcurve. The surface-span check uses the unrestricted support bounds.
 *
 * @param {object} surface Owner support surface.
 * @param {number[][]} uvs Pcurve endpoints in increasing parameter order.
 * @param {number[][]} surfacePoints Lifted pcurve endpoints in that order.
 * @param {number[][]} curvePoints 3D endpoints in increasing source parameter order.
 * @param {{modelPrecision?: number}} settings STEP transfer precision in document units.
 * @returns {boolean} Whether the importer retains the pcurve for same-parameter validation.
 */
export function checkStoredPcurveTransfer(surface, uvs, surfacePoints, curvePoints, settings) {
    const periodicU = ['cylinder', 'cone', 'sphere', 'torus'].includes(surface.type)
    const domains = [
        periodicU ? [0, Math.PI * 2] : surface.uDomain,
        surface.type === 'sphere' ? [-Math.PI / 2, Math.PI / 2] : surface.type === 'torus' ? [0, Math.PI * 2] : surface.vDomain
    ]
    for (let axis = 0; axis < 2; axis += 1) {
        const domain = domains[axis]
        if (domain && Math.abs(uvs[0][axis] - uvs[1][axis]) / 8 > domain[1] / 6 - domain[0] / 6) {
            return false
        }
    }
    const precision = Number(settings?.modelPrecision) || 1e-3
    return surfacePoints.every((point, index) =>
        Math.hypot(...point.map((value, axis) => value - curvePoints[index][axis])) <= precision
    )
}
