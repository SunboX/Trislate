import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'

const workingSurfaces = new WeakMap()

/**
 * Constructs the 3D curve evaluator used by the NURBS analytical filter.
 *
 * Extract the isoline poles from the transferred surface, then evaluate the
 * resulting curve with its own polynomial cache. Direct surface derivatives
 * round differently, especially when an isoline collapses to a point.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {0|1} fixedAxis Axis held constant.
 * @param {number} fixedParam Fixed iso parameter.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {{sample: (parameter: number) => object, point: (parameter: number) => number[]}|null} Iso evaluator.
 */
export function buildBsplineRangeIsoEvaluator(surface, fixedAxis, fixedParam, workingScale = 1) {
    if (surface?.type !== 'bspline_surface') {
        return null
    }
    let cached = workingSurfaces.get(surface)
    if (!cached || cached.scale !== workingScale) {
        cached = {
            scale: workingScale,
            surface: workingScale === 1 ? surface : {
                ...surface,
                controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * workingScale)))
            }
        }
        workingSurfaces.set(surface, cached)
    }
    const iso = BsplineIsoProjection.resolveIsoCurvePoles(cached.surface, fixedAxis, fixedParam)
    if (!iso) {
        return null
    }
    const domain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
    const curve = { type: 'bspline_curve', ...iso, controlPoints: iso.poles, domain }
    const options = { clampParameter: false, adaptorBounds: domain }
    return {
        /**
         * Evaluates the tangent using the full bounds of the isoline.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ position: number[], tangent: number[] }} Value.
         */
        sample(parameter) {
            const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 1, options)
            return { position: derivatives[0], tangent: derivatives[1] }
        },
        /**
         * Evaluates a point using the independent position cache.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        point(parameter) {
            return BsplineCurve.evaluateDerivatives(curve, parameter, 0, options)[0]
        }
    }
}
