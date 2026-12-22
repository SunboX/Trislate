import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'

/** Evaluates analytic curve positions and tangents using reusable scratch state. */
export class AnalyticCurveEvaluation {
    static #anglePair = new Float64Array(2)

    /**
     * Allocates the caller-owned point and vectors used by first-order surface evaluation.
     * @returns {{point:number[], firstU:number[], firstV:number[]}} Independently mutable scratch state.
     */
    static createWorkspace() {
        return { point: [0, 0, 0], firstU: [0, 0, 0], firstV: [0, 0, 0] }
    }

    /**
     * Writes the surface point and its U and V partial derivatives into caller-owned arrays.
     * Combine the axes only after scaling the angular coefficients. On a torus, the
     * derivative calculation clips the four radial coefficients near machine precision
     * and preserves the unrounded axial height.
     * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], zAxis: number[],
     *     radius?: number, semiAngle?: number, minorRadius?: number, majorRadius?: number}} surface
     *     Transferred primitive with an orthonormal frame and its radii and angles in working units.
     * @param {number} u U parameter.
     * @param {number} v V parameter. Cones use slant distance.
     * @param {{point:number[], firstU:number[], firstV:number[]}} state Reusable output arrays.
     * @returns {{point: number[], firstU: number[], firstV: number[]}|null} The updated state, or null for an unsupported support.
     */
    static d1(surface, u, v, state) {
        const x = surface.xAxis,
            y = surface.yAxis,
            z = surface.zAxis,
            origin = surface.origin
        if (surface.type === 'plane') {
            for (let i = 0; i < 3; i++) {
                state.point[i] = u * x[i] + v * y[i] + origin[i]
                state.firstU[i] = x[i]
                state.firstV[i] = y[i]
            }
            return state
        }
        // Analytic surface evaluation shares each angle between the point and both partial derivatives.
        // Keep the U coefficients in locals while the second angle reuses the pair.
        const pair = AnalyticCurveEvaluation.#anglePair
        Trigonometry.sinCosInto(u, pair)
        const su = pair[0]
        const cu = pair[1]
        let a1,
            a2,
            a3 = 0,
            a4 = 0,
            height,
            r1 = 0,
            coneCos = 0
        if (surface.type === 'cylinder') {
            a1 = surface.radius * cu
            a2 = surface.radius * su
            height = v
        } else if (surface.type === 'cone') {
            Trigonometry.sinCosInto(surface.semiAngle, pair)
            const sa = pair[0]
            coneCos = pair[1]
            const radius = surface.radius + v * sa
            a1 = radius * cu
            a2 = radius * su
            height = v * coneCos
            a3 = sa * cu
            a4 = sa * su
        } else if (surface.type === 'sphere' || surface.type === 'torus') {
            const radius = surface.type === 'sphere' ? surface.radius : surface.minorRadius
            Trigonometry.sinCosInto(v, pair)
            r1 = radius * pair[1]
            height = radius * pair[0]
            const radial = surface.type === 'sphere' ? r1 : surface.majorRadius + r1
            a1 = radial * cu
            a2 = radial * su
            a3 = height * cu
            a4 = height * su
            if (surface.type === 'torus') {
                const epsilon = 10 * (radius + surface.majorRadius) * Number.EPSILON
                if (Math.abs(a1) <= epsilon) {
                    a1 = 0
                }
                if (Math.abs(a2) <= epsilon) {
                    a2 = 0
                }
                if (Math.abs(a3) <= epsilon) {
                    a3 = 0
                }
                if (Math.abs(a4) <= epsilon) {
                    a4 = 0
                }
            }
        } else {
            return null
        }
        for (let i = 0; i < 3; i++) {
            state.point[i] = a1 * x[i] + a2 * y[i] + height * z[i] + origin[i]
            state.firstU[i] = -a2 * x[i] + a1 * y[i]
            state.firstV[i] =
                surface.type === 'cylinder'
                    ? z[i]
                    : surface.type === 'cone'
                      ? a3 * x[i] + a4 * y[i] + coneCos * z[i]
                      : -a3 * x[i] - a4 * y[i] + r1 * z[i]
        }
        return state
    }

    /**
     * Evaluates the surface point for the chord test when the surface normal vanishes.
     * @param {object} surface Transferred analytic support.
     * @param {number} u U parameter.
     * @param {number} v V parameter. Cones use slant distance.
     * @param {{point:number[], firstU:number[], firstV:number[]}} state Reusable output arrays.
     * @returns {{point:number[], firstU:number[], firstV:number[]}|null} Updated state, or null for an unsupported surface.
     */
    static d0(surface, u, v, state) {
        if (!AnalyticCurveEvaluation.d1(surface, u, v, state)) {
            return null
        }
        if (surface.type === 'torus') {
            const height = surface.minorRadius * Trigonometry.sin(v)
            const epsilon = 10 * (surface.minorRadius + surface.majorRadius) * Number.EPSILON
            if (Math.abs(height) <= epsilon) {
                // The point-only calculation clips the axial height too. Recompute the position
                // in the original order to avoid subtracting an already rounded height.
                const radius = surface.majorRadius + surface.minorRadius * Trigonometry.cos(v)
                let a1 = radius * Trigonometry.cos(u),
                    a2 = radius * Trigonometry.sin(u)
                if (Math.abs(a1) <= epsilon) {
                    a1 = 0
                }
                if (Math.abs(a2) <= epsilon) {
                    a2 = 0
                }
                for (let i = 0; i < 3; i++) {
                    state.point[i] = a1 * surface.xAxis[i] + a2 * surface.yAxis[i] + 0 * surface.zAxis[i] + surface.origin[i]
                }
            }
        }
        return state
    }
}
