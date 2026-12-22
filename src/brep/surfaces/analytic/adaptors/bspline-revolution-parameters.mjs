import { RevolutionIsoProjection } from './revolution-iso-projection.mjs'
import { BsplineRevolution } from '../../bspline/adaptors/revolution-evaluation.mjs'
import { BsplineSurfaceExtrema } from '../../bspline/extrema/surface-extrema.mjs'
import { BsplineCurve } from '../../bspline/curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { resolveUnseededProjection, unobservedProjectionSource } from '../../bspline/extrema/extrema-workspace-cache.mjs'

/** Projects and refines parameters on a revolved B-spline profile. */
export class BsplineRevolutionParameters {
    static #extremaContexts = new WeakMap()

    /**
     * Applies point-to-surface projection for a B-spline-meridian revolution.
     * The algorithm uses the shared point-to-surface extrema search minimum grid with 32 samples on each axis,
     * or 100 meridian samples when a natural endpoint lies on the rotation axis.
     * Surface analysis extends only an open meridian, by its curve resolution.
     * @param {object} surface Revolution in working units.
     * @param {number[]} point Projection target in the same units.
     * @param {{precision?: number}} [options={}] Projection precision.
     * @returns {number[]|null} Closest UV, or unavailable extrema.
     */
    static projectOntoGeometry(surface, point, options = {}) {
        const curve = surface.basisCurve
        if (curve?.type !== 'bspline_curve') {
            return null
        }
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        return resolveUnseededProjection(surface, point, precision, () => BsplineRevolutionParameters.#project(surface, point, precision))
    }

    /**
     * Performs surface analysis's extrema, Newton and isocurve comparisons on a spline meridian.
     * @param {object} surface Revolution support with a B-spline basis in working units.
     * @param {number[]} point Target XYZ in the support's coordinate frame.
     * @param {number} precision Positive distance tolerance in working units.
     * @returns {number[]|null} The solver-selected UV or null if the extrema search fails.
     */
    static #project(surface, point, precision) {
        const curve = surface.basisCurve
        let contexts = BsplineRevolutionParameters.#extremaContexts.get(surface)
        if (!contexts) {
            BsplineRevolutionParameters.#extremaContexts.set(surface, (contexts = new Map()))
        }
        let context = contexts.get(precision)
        if (!context) {
            context = BsplineRevolutionParameters.#buildRevolutionExtremaContext(surface, precision)
            contexts.set(precision, context)
        }
        const probes = BsplineRevolution.prepareExtremaProbes(context.surface, context.vParameters, unobservedProjectionSource(surface))
        let uv = BsplineSurfaceExtrema.projectPointToSurfaceExtrema(
            context.surface, point, context.bounds, context.uParameters, context.vParameters, context, probes
        )?.uv
        if (!uv) {
            return null
        }

        let distance = Math.sqrt(BsplineRevolutionParameters.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, uv)))
        if (distance <= precision) {
            return uv
        }

        // Point projection first attempts Newton surface projection, then checks the natural and current
        // isocurves unless the residual is already locally normal to a smooth surface.
        const uResolution = precision * 0.01
        const vResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, precision)
        const newton = BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, uv, [
            [-uResolution, Math.PI * 2 + uResolution],
            [curve.domain[0] - vResolution, curve.domain[1] + vResolution]
        ])
        if (newton) {
            const newtonDistance = Math.sqrt(BsplineRevolutionParameters.#squaredDistance(point, BsplineRevolution.evaluateParametricPosition(surface, newton)))
            if (newtonDistance < distance) {
                uv = newton
                distance = newtonDistance
            }
        }
        let locallyNormal = false
        if (distance < 10 * precision && !BsplineRevolutionParameters.#isRevolutionBasisC0(curve)) {
            const state = BsplineRevolution.evaluateOrderedDerivativeState(surface, uv, 1)
            const normal = Vector3.cross(state.tangentU, state.tangentV)
            const normalSquared = Vector3.dot(normal, normal)
            if (normalSquared > 1e-10) {
                const residual = point.map((value, index) => value - state.point[index])
                const normalProjection = Vector3.dot(residual, normal)
                locallyNormal = Vector3.dot(residual, residual) - (normalProjection * normalProjection) / normalSquared < 1e-14
            }
        }
        if (!locallyNormal) {
            const iso = RevolutionIsoProjection.refineRevolutionProjectionByIsoCurves(surface, point, uv, precision)
            if (Math.sqrt(iso.distance) < distance) {
                uv = iso.uv
            }
        }
        return uv
    }

    /**
     * Tries a second-order iteration from the previous UV, then searches for independent extrema if Newton fails.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} seed Seed used by the operation.
     * @param {{ precision: number|undefined }} [options={}] Optional overrides for this operation.
     * @returns {{}|null} Value produced by the current operation.
     */
    static refineProjection(surface, point, seed, options = {}) {
        const precision = Number(options.precision) > 0 ? Number(options.precision) : 1e-7
        const uResolution = precision * 0.01
        const vResolution = BsplineSurfaceExtrema.resolveBsplineCurveResolution(surface.basisCurve, precision)
        const domain = surface.basisCurve.domain
        return (
            BsplineSurfaceExtrema.refinePointToSurfaceFromSeed(surface, point, seed, [
                [-uResolution, Math.PI * 2 + uResolution],
                [domain[0] - vResolution, domain[1] + vResolution]
            ]) ?? BsplineRevolutionParameters.projectOntoGeometry(surface, point, options)
        )
    }

    /**
     * Tests the interior-knot continuity used by B-spline curve continuity.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `knotVector`, `degree`.
     * @returns {boolean} Whether the input meets the revolution basis c0 condition.
     */
    static #isRevolutionBasisC0(curve) {
        const multiplicities = new Map()
        for (const knot of curve.knotVector ?? []) {
            multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
        }
        return [...multiplicities].some(([knot, count]) => knot > curve.domain[0] && knot < curve.domain[1] && count >= curve.degree)
    }

    /**
     * Retains the point-independent extrema grid for one support and projection precision.
     * @param {object} surface Support surface descriptor for this operation with `zAxis`, `basisCurve`, `origin`.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{ surface: unknown, bounds: unknown[][], uParameters: number[], vParameters: number[], resolveExtremaLattice(unusedU: unknown, unusedV: unknown, build: unknown): unknown }} Revolution extrema context.
     */
    static #buildRevolutionExtremaContext(surface, precision) {
        const curve = surface.basisCurve
        const natural = curve.domain
        const endpoints = natural.map((parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter))
        const closed = curve.periodic === true || BsplineRevolutionParameters.#squaredDistance(endpoints[0], endpoints[1]) <= 1e-14
        const extension = closed ? 0 : Math.min((natural[1] - natural[0]) / 20, BsplineSurfaceExtrema.resolveBsplineCurveResolution(curve, precision))
        const bounds = [
            [0, Math.PI * 2],
            [natural[0] - extension, natural[1] + extension]
        ]
        const singular = endpoints.some((position) => {
            const radial = position.map((value, axis) => value - surface.origin[axis])
            const height = radial.reduce((sum, value, axis) => sum + value * surface.zAxis[axis], 0)
            const perpendicular = radial.map((value, axis) => value - height * surface.zAxis[axis])
            return perpendicular.reduce((sum, value) => sum + value * value, 0) < 1e-14
        })
        const uParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters([], 0, bounds[0], 32)
        const vParameters = BsplineSurfaceExtrema.buildExtremaAxisParameters(
            BsplineSurfaceExtrema.resolveExtremaAxisKnots(curve.knots, curve.knotVector, curve.degree, curve.periodic),
            curve.degree,
            bounds[1],
            singular ? 100 : 32
        )
        let lattice = null
        return {
            surface: {
                ...surface,
                uPeriodic: true,
                uDomain: [0, Math.PI * 2],
                vPeriodic: curve.periodic === true,
                vDomain: natural
            },
            bounds,
            uParameters,
            vParameters,
            /**
             * Reuses point-to-surface extrema search's adaptor lattice throughout the projected-curve walk.
             * @param {unknown} unusedU Unused u used by the operation.
             * @param {unknown} unusedV Unused v used by the operation.
             * @param {() => unknown} build Build used by the operation.
             * @returns {unknown} Value produced by the current extrema lattice.
             */
            resolveExtremaLattice(unusedU, unusedV, build) {
                return (lattice ??= build())
            }
        }
    }

    /**
     * Computes squared 3D distance with its accumulation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
    }
}
