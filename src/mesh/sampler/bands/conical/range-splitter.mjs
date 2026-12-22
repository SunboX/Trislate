/** Resolves the cone range subdivision and produces its interior UVs. */
export class ConeRangeSplitter {
    /**
     * Resolves the physical face metric used by range triangulation for cone UVs.
     *
     * The cone classifier evaluates Delaunay predicates in a metric where U is circumferential
     * length at the reference radius and V is slant length. Raw UV space makes shallow cone bands look
     * too thin and can change the diagonal selected for cocircular samples.
     *
     * @param {object} surface Conical surface descriptor.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} Geometry scale, or `null`.
     * @internal
     */
    static resolveOpenConicalBandGeometryScale(surface, settings, boundaryUvs) {
        const lengthUnitScale = Number(settings?.lengthUnitScale) || 1
        const cosine = Math.abs(Math.cos(Number(surface?.semiAngle)))
        const tangent = Math.tan(Number(surface?.semiAngle) || 0)
        const uValues = boundaryUvs.map((uv) => uv[0]).filter(Number.isFinite)
        const vValues = boundaryUvs.map((uv) => uv[1]).filter(Number.isFinite)
        if (cosine <= 1e-12 || uValues.length === 0 || vValues.length === 0) {
            return null
        }

        const rangeU = [Math.min(...uValues), Math.max(...uValues)]
        const rangeV = [Math.min(...vValues), Math.max(...vValues)]
        const uSpan = rangeU[1] - rangeU[0]
        const vSpan = rangeV[1] - rangeV[0]
        if (uSpan <= 1e-12 || vSpan <= 1e-12) {
            return null
        }

        const vMid = (rangeV[0] + rangeV[1]) / 2
        const radii = [rangeV[0], vMid, rangeV[1]].map((v) => Math.abs((Number(surface?.radius) || 0) + v * tangent))
        const uChordStep = 2 * Math.sin(uSpan / 40)
        const lengthU = (20 * uChordStep * radii.reduce((sum, radius) => sum + radius, 0)) / 3
        const lengthV = vSpan / cosine
        if (lengthU <= 1e-12 || lengthV <= 1e-12) {
            return null
        }

        return {
            rangeU,
            rangeV,
            deltaU: uSpan / (lengthU * lengthUnitScale),
            deltaV: vSpan / (lengthV * lengthUnitScale)
        }
    }
}
