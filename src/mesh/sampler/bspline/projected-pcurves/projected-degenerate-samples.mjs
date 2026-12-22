import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ConeRange } from '../../bands/conical/cone-range.mjs'
import { BsplineRevolution } from '../../../../brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'

/** Projects degenerate curves and collects corresponding surface singularities. */
export class DegeneratePcurveSamples {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Applies projection at a surface singularity on both ends of a projected sample walk.
     *
     * The solver first projects every source point, then repairs samples that lie on a collapsed surface
     * iso by copying the free UV coordinate from the first neighboring non-degenerate sample. This is
     * observable even for a single singular endpoint because its small projected residual participates
     * in later classifier and Delaunay predicates.
     *
     * @param {object} surface Hosting B-spline or conical surface in working units.
     * @param {object} curve Source curve in working units.
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {{modelPrecision?: number}} [options={}] Projection options.
     * @returns {void}
     * @internal
     */
    static projectSamples(surface, curve, samples, options = {}) {
        if ((samples?.length ?? 0) < 2) {
            return
        }

        DegeneratePcurveSamples.#projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, 0, 1, options)
        DegeneratePcurveSamples.#projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, samples.length - 1, -1, options)
    }

    /**
     * Collects collapsed surface boundaries in order of increasing gap.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `semiAngle`, `uDomain`.
     * @param {number} precision Coincidence threshold in the current coordinate space.
     * @returns {{ freeAxis: number, position: unknown, fixedValue: unknown, gapSquared: number }[]} Projected surface singularities.
     */
    static collectProjectedSurfaceSingularities(surface, precision) {
        if (surface.type === 'sphere') {
            // Visit the north pole before the south pole. Use the face projection
            // tolerance to include nearby endpoints.
            return [Math.PI / 2, -Math.PI / 2].map((v) => ({
                freeAxis: 0,
                position: AnalyticGeometry.evaluateSurface(surface, [0, v]).position,
                fixedValue: v,
                gapSquared: 0
            }))
        }
        // The cone apex is a collapsed constant-V isoline even when the
        // natural V domain is unbounded.
        if (surface.type === 'cone') {
            const v = -surface.radius / Trigonometry.sin(surface.semiAngle)
            const position = ConeRange.evaluatePoint(surface, [0, v])
            return [{ freeAxis: 0, position, fixedValue: v, gapSquared: 0 }]
        }
        const domains = [surface?.uDomain, surface?.vDomain]
        const singularities = []
        for (let fixedAxis = 0; fixedAxis < 2; fixedAxis += 1) {
            const fixedDomain = domains[fixedAxis]
            const freeDomain = domains[1 - fixedAxis]
            if (!Array.isArray(fixedDomain) || !Array.isArray(freeDomain)) {
                continue
            }
            for (const fixed of fixedDomain) {
                /**
                 * Evaluates one boundary sample without clamping an already transferred UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {unknown} Value produced by the current operation.
                 */
                const at = (parameter) =>
                    DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, fixedAxis === 0 ? [fixed, parameter] : [parameter, fixed])
                const first = at(freeDomain[0])
                const last = at(freeDomain[1])
                const position = at((freeDomain[0] + freeDomain[1]) / 2)
                const gapSquared = Math.max(
                    DegeneratePcurveSamples.#squaredPointDistance(first, last),
                    DegeneratePcurveSamples.#squaredPointDistance(position, first),
                    DegeneratePcurveSamples.#squaredPointDistance(position, last)
                )
                if (gapSquared <= precision * precision) {
                    singularities.push({ freeAxis: 1 - fixedAxis, position, fixedValue: fixed, gapSquared })
                }
            }
        }
        singularities.sort((first, second) => first.gapSquared - second.gapSquared)
        return singularities
    }

    /**
     * Repairs one end of a projected walk when it lies on a collapsed surface iso.
     *
     * @param {object} surface Hosting B-spline or conical surface in working units.
     * @param {object} curve Source curve in working units.
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} endpointIndex Endpoint sample index.
     * @param {1|-1} step Walk direction toward the sample interior.
     * @param {{modelPrecision?: number}} options Projection options.
     * @returns {void}
     * @private
     */
    static #projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, endpointIndex, step, options) {
        const endpoint = samples[endpointIndex]
        const precision = Math.max(Number(options?.modelPrecision) || 0, 1e-7)
        const singularity = DegeneratePcurveSamples.#resolveProjectedEndpointSingularity(
            surface,
            DegeneratePcurveSamples.#evaluateSourcePoint(curve, endpoint.parameter),
            endpoint.uv,
            precision
        )
        if (!singularity) {
            return
        }
        const { freeAxis, position: singularPoint } = singularity
        const precisionSquared = precision * precision
        let neighborIndex = endpointIndex + step
        while (neighborIndex >= 0 && neighborIndex < samples.length) {
            const neighbor = samples[neighborIndex]
            const curvePoint = DegeneratePcurveSamples.#evaluateSourcePoint(curve, neighbor.parameter)
            const surfacePoint = DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, neighbor.uv)
            if (
                DegeneratePcurveSamples.#squaredPointDistance(singularPoint, curvePoint) > precisionSquared &&
                DegeneratePcurveSamples.#squaredPointDistance(singularPoint, surfacePoint) > precisionSquared
            ) {
                break
            }
            neighborIndex += step
        }
        if (neighborIndex < 0 || neighborIndex >= samples.length) {
            const first = samples[0].uv[freeAxis]
            const last = samples.at(-1).uv[freeAxis]
            for (let index = 0; index < samples.length; index += 1) {
                samples[index].uv[freeAxis] = (first * (samples.length - 1 - index) + last * index) / (samples.length - 1)
            }
            return
        }

        const retainedCoordinate = samples[neighborIndex].uv[freeAxis]
        for (let sampleIndex = neighborIndex - step; sampleIndex !== endpointIndex - step; sampleIndex -= step) {
            samples[sampleIndex].uv[freeAxis] = retainedCoordinate
        }
    }

    /**
     * Selects the closest eligible boundary point in 3D for singular endpoint repair.
     *
     * @param {object} surface Hosting B-spline or conical surface.
     * @param {number[]} point Original 3D curve endpoint.
     * @param {number[]} uv Projected endpoint UV.
     * @param {number} precision Working tolerance.
     * @returns {{freeAxis: number, position: number[]}|null} Closest eligible singularity.
     * @private
     */
    static #resolveProjectedEndpointSingularity(surface, point, uv, precision) {
        const singularities = DegeneratePcurveSamples.collectProjectedSurfaceSingularities(surface, precision)
        let selected = null
        let minimum = Infinity
        for (const singularity of singularities) {
            let distance = DegeneratePcurveSamples.#squaredPointDistance(singularity.position, point)
            if (distance > precision * precision) {
                distance = Math.min(distance, DegeneratePcurveSamples.#squaredPointDistance(singularity.position, DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, uv)))
            }
            if (distance <= precision * precision && distance < minimum) {
                selected = singularity
                minimum = distance
            }
        }
        return selected
    }

    /**
     * Evaluates the surface at the projected UV without clamping the parameters again.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {unknown} Value produced by the current degenerate surface point.
     */
    static #evaluateDegenerateSurfacePoint(surface, uv) {
        if (surface.type === 'cone') {
            return ConeRange.evaluatePoint(surface, uv)
        }
        if (surface.type === 'sphere') {
            return AnalyticGeometry.evaluateSurface(surface, uv).position
        }
        if (surface.type === 'surface_of_revolution') {
            return surface.basisCurve?.type === 'bspline_curve'
                ? BsplineRevolution.evaluateParametricPosition(surface, uv)
                : AnalyticGeometry.evaluateSurface(surface, uv).position
        }
        return (
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, DegeneratePcurveSamples.#UNCLAMPED_SURFACE_VALUE) ?? BsplineSurface.evaluatePoint(surface, uv, DegeneratePcurveSamples.#UNCLAMPED_SURFACE_VALUE)
        )
    }

    /**
     * Evaluates the original transferred curve before any singular-parameter repair.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Source point.
     */
    static #evaluateSourcePoint(curve, parameter) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter) : CurveGeometry.evaluatePoint(curve, parameter)
    }

    /**
     * Computes squared 3D distance in component order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredPointDistance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
    }
}
