import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'

/** Evaluates periodic torus samples and places them in the working chart. */
export class TorusPeriodicSampling {
    /**
     * Normalizes a torus U parameter into the primary full period.
     *
     * @param {number} value Raw U parameter.
     * @returns {number} Normalized U parameter.
     * @internal
     */
    static normalizeUToFullPeriod(value) {
        let normalized = value % TAU
        if (normalized < 0) {
            normalized += TAU
        }
        return normalized
    }

    /**
     * Builds one evaluated torus sample.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} uv Surface UV parameter.
     * @returns {{position: number[], uv: number[]}} Surface sample.
     * @internal
     */
    static buildSample(surface, uv) {
        return {
            uv,
            position: AnalyticGeometry.evaluateSurface(surface, uv).position
        }
    }

    /**
     * Reads the V extent of a fixed frontier once for every node projected onto its chart.
     * The extent depends only on the frontier, so callers projecting many triangulation
     * nodes reuse it instead of rescanning every boundary UV per node.
     *
     * @param {number[][]} boundaryUvs Frontier UVs in the working chart.
     * @returns {[number, number]} Minimum and maximum V; an empty frontier yields [Infinity, -Infinity].
     * @internal
     */
    static resolveBoundaryVRange(boundaryUvs) {
        const allVValues = boundaryUvs.map((candidate) => candidate[1])
        return [Math.min(...allVValues), Math.max(...allVValues)]
    }

    /**
     * Resolves a stable UV for a triangulated torus position against a precomputed frontier V extent.
     * The principal V branch is preferred, then one period above and one below, matching the
     * first candidate that lies within the frontier extent widened by 1e-8 radians.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} position Surface position.
     * @param {[number, number]} vRange Frontier V extent from `resolveBoundaryVRange`.
     * @returns {number[]} Surface UV parameter.
     * @internal
     */
    static projectPositionToUvInVRange(surface, position, vRange) {
        const uv = TorusPeriodicSampling.#projectPointToUv(surface, position)
        const u = TorusPeriodicSampling.normalizeUToFullPeriod(uv[0])
        const [vMin, vMax] = vRange
        const vCandidates = [uv[1], uv[1] + TAU, uv[1] - TAU]
        const v = vCandidates.find((candidate) => candidate >= vMin - 1e-8 && candidate <= vMax + 1e-8) ?? uv[1]
        return [u, v]
    }

    /**
     * Projects a world point to torus UV parameters.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} position Surface position.
     * @returns {number[]} Surface UV parameter.
     * @private
     */
    static #projectPointToUv(surface, position) {
        const relative = [position[0] - surface.origin[0], position[1] - surface.origin[1], position[2] - surface.origin[2]]
        const x = relative[0] * surface.xAxis[0] + relative[1] * surface.xAxis[1] + relative[2] * surface.xAxis[2]
        const y = relative[0] * surface.yAxis[0] + relative[1] * surface.yAxis[1] + relative[2] * surface.yAxis[2]
        const z = relative[0] * surface.zAxis[0] + relative[1] * surface.zAxis[1] + relative[2] * surface.zAxis[2]
        const u = Math.atan2(y, x)
        const radial = Math.hypot(x, y) - surface.majorRadius
        return [u < 0 ? u + TAU : u, Math.atan2(z, radial)]
    }
}

const TAU = Math.PI * 2
