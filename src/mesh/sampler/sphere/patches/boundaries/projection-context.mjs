import { InverseTrigonometry, Trigonometry } from '../../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { CircularCurveParameters } from '../../../../../brep/curves/curve-projection.mjs'
import { AnalyticPcurveProjection } from '../../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { LongLists } from '../../../../../runtime/data-utils.mjs'

/** Prepares the context, axes, and tolerances for spherical boundary projection. */
export class SphericalProjectionContext {
    /**
     * Retains pcurve construction's two projected endpoints for the next curve on this support.
     * the projection walk changes cache order only when the previous first point closes
     * the new curve's last endpoint within linear tolerance.
     * @param {object|null} context Face-local projection cache.
     * @param {object[]} samples Curve-ordered endpoint positions and unrepaired UVs.
     * @param {number} scale Source-to-working length factor.
     * @returns {void}
     */
    static retainProjectionEndpoints(context, samples, scale) {
        if (!context || samples.length < 2) {
            return
        }
        const first = samples[0]
        const last = samples.at(-1)
        const previous = context.endpoints[0]?.position
        const reverse =
            previous &&
            SphericalProjectionContext.#squaredDistance(previous, first.position) > SphericalProjectionContext.#squaredDistance(previous, last.position) &&
            SphericalProjectionContext.#squaredDistance(previous, last.position) < (1e-7 / scale) ** 2
        context.endpoints = (reverse ? [first, last] : [last, first]).map((sample) => ({
            position: sample.position.slice(),
            uv: sample.uv.slice()
        }))
    }

    /**
     * Resolves spherical endpoint corrections from the isoparametric test before approximation.
     * A non-isoparametric curve can still have one or both endpoints on an iso.
     * @param {object} surface Spherical support in source coordinates.
     * @param {number[][]} points Curve endpoints in source coordinates.
     * @param {number} scale Source-to-working length factor.
     * @returns {(number[]|null)[]} Corrected boundary UVs, or null per ordinary endpoint.
     */
    static resolveProjectionIsoEndpointUvs(surface, points, scale) {
        const samples = points.map((position) => ({ position, uv: [0, 0] }))
        return SphericalProjectionContext.correctProjectionIsoEndpoints(samples, surface, scale).map((onIso, index) => (onIso ? samples[index].uv : null))
    }

    /**
     * Applies the endpoint part of isoparametric curve test on sphere boundary isocurves.
     * Sphere V boundaries are degenerate circles; the two U boundaries are trimmed meridians.
     * @param {object[]} samples Source points and projected UVs, updated in place.
     * @param {object} surface Spherical support.
     * @param {number} scale Working length scale.
     * @returns {boolean[]} Whether each endpoint was resolved on a boundary isocurve.
     */
    static correctProjectionIsoEndpoints(samples, surface, scale) {
        const endpoints = [samples[0], samples.at(-1)]
        // Pcurve construction tests transferred geometry against linear tolerance.
        // Keep its distance comparisons and the adaptor resolution in working units.
        const precision = 1e-7
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            radius: surface.radius * scale
        }
        const best = [null, null]
        let bestPair = null
        for (const u of [0, Math.PI * 2]) {
            const circle = SphericalProjectionContext.#buildSphericalMeridian(workingSurface, u)
            const bounds = [-Math.PI / 2, Math.PI / 2]
            const extrema = bounds.map((v) => AnalyticGeometry.evaluateCirclePoint(circle, v))
            const used = new Set()
            const candidates = endpoints.map((sample) => {
                const point = WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale)
                for (let index = 0; index < 2; index += 1) {
                    const distance = SphericalProjectionContext.#squaredDistance(point, extrema[index])
                    if (!used.has(index) && distance <= precision * precision) {
                        used.add(index)
                        return { uv: [u, bounds[index]], distance }
                    }
                }
                // Trimmed curve moves this circular interval into its positive parameter
                // branch. Curve analysis expands a non-closed trim before extrema.
                // Curve parameter resolution converts a chord tolerance to angle; the
                // arc-length approximation changes periodic interval adjustment's rounded period.
                const resolution = circle.radius > precision / 2 ? 2 * InverseTrigonometry.asin(precision / (2 * circle.radius)) : Math.PI * 2
                const delta = Math.min(resolution, Math.PI * 0.1)
                const parameter = CircularCurveParameters.projectPointParameterInRange(circle, point, Math.PI * 1.5 - delta, Math.PI * 2.5 + delta)
                if (parameter === null || parameter < Math.PI * 1.5 || parameter > Math.PI * 2.5) {
                    return null
                }
                const distance = SphericalProjectionContext.#squaredDistance(point, AnalyticGeometry.evaluateCirclePoint(circle, parameter))
                return distance <= precision * precision ? { uv: [u, parameter], distance } : null
            })
            if (candidates.every(Boolean) && Math.abs(candidates[0].uv[1] - candidates[1].uv[1]) < 1e-9) {
                continue
            }
            for (let index = 0; index < 2; index += 1) {
                if (candidates[index] && (!best[index] || candidates[index].distance < best[index].distance)) {
                    best[index] = candidates[index]
                }
            }
            if (candidates.every(Boolean)) {
                const distance = candidates[0].distance + candidates[1].distance
                if (!bestPair || distance < bestPair.distance) {
                    bestPair = { candidates, distance }
                }
            }
        }
        const selected = bestPair?.candidates ?? best
        selected.forEach((candidate, index) => {
            if (candidate) {
                endpoints[index].uv = candidate.uv.slice()
            }
        })
        return selected.map(Boolean)
    }

    /**
     * Retains pcurve construction's parameter-preserving projection onto a spherical boundary meridian.
     * The projection walk accepts this branch when both vertices coincide with opposite isocurve extremities
     * and every interior source sample equals the isocurve at its original parameter.
     * @param {object[]} samples Projected source lattice with corrected isocurve endpoints.
     * @param {object} surface Spherical support in source units.
     * @param {number} scale Source-to-working length factor.
     * @returns {boolean} Whether the isoparametric parameter test succeeded.
     */
    static retainIsoparametricProjection(samples, surface, scale) {
        const first = samples[0].uv
        const last = samples.at(-1).uv
        if (first[0] !== last[0] || ![0, Math.PI * 2].includes(first[0]) || Math.abs(first[1]) !== Math.PI / 2 || last[1] !== -first[1]) {
            return false
        }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const meridian = SphericalProjectionContext.#buildSphericalMeridian(workingSurface, first[0])
        const increasing = last[1] > first[1]
        for (const sample of samples.slice(1, -1)) {
            const parameter = increasing ? sample.parameter : -sample.parameter
            const point = WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale)
            if (SphericalProjectionContext.#squaredDistance(point, AnalyticGeometry.evaluateCirclePoint(meridian, parameter)) > 1e-14) {
                return false
            }
        }
        for (const sample of samples) {
            sample.uv = [first[0], increasing ? sample.parameter : -sample.parameter]
        }
        return true
    }

    /**
     * Corrects a projected UV walk using periodic bounds without rounding seam residuals.
     * @param {object[]} samples Samples updated in place.
     * @param {number[]} [cachedUv=null] Previous projection endpoint, when available.
     * @returns {void}
     */
    static normalizeProjectionWalk(samples, cachedUv = null) {
        for (const [axis, first, last] of [
            [0, 0, Math.PI * 2],
            [1, -Math.PI / 2, Math.PI / 2]
        ]) {
            const period = last - first
            if (!cachedUv) {
                while (samples[0].uv[axis] < first) {
                    samples[0].uv[axis] += period
                }
                while (samples[0].uv[axis] > last) {
                    samples[0].uv[axis] -= period
                }
            }
            if (cachedUv && axis === 0) {
                let minimum = first
                let maximum = last
                while (minimum > cachedUv[axis]) {
                    minimum -= period
                    maximum -= period
                }
                while (maximum < cachedUv[axis]) {
                    minimum += period
                    maximum += period
                }
                const difference = samples[0].uv[axis] - 0.5 * (minimum + maximum)
                if (Math.abs(difference) > period * 0.5) {
                    samples[0].uv[axis] += (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
                }
            }
            for (let index = 1; index < samples.length; index += 1) {
                const previous = samples[index - 1].uv[axis]
                if (Math.abs(samples[index].uv[axis] - previous) > period * 0.5) {
                    // resolveSeamJump reconstructs its period from this centered
                    // interval through periodic parameter wrapping. Repeated nominal-period addition loses
                    // that interval's cancellation-sensitive rounding at the closing seam.
                    samples[index].uv[axis] = AnalyticPcurveProjection.computedInPeriod(
                        samples[index].uv[axis],
                        previous - period * 0.5,
                        previous + period * 0.5
                    )
                }
            }
            if (!cachedUv) {
                const values = samples.map((sample) => sample.uv[axis])
                const center = 0.5 * (LongLists.minimum(values) + LongLists.maximum(values))
                const shift = center > last ? -period : center < first ? period : 0
                if (shift) {
                    for (const sample of samples) {
                        sample.uv[axis] += shift
                    }
                }
            }
        }
    }

    /**
     * Applies periodic wire shift correction for generated spherical pcurves.
     *
     * The traversal starts at the closing junction. A pole prohibits movement along U,
     * and makes the traversal continue until that junction is reached again. Subsequent
     * ordinary junctions can therefore move earlier curves before the whole-wire shift.
     * @param {object[][]} chains Retained samples with generated pcurve evaluators.
     * @param {object} surface Spherical support.
     * @param {object} settings Projection tolerance.
     * @returns {void}
     */
    static alignSphericalPcurveWire(chains, surface, settings) {
        if (!chains.length || chains.some((chain) => !chain[0]?.projectedUvEvaluator)) {
            return
        }
        const periods = [Math.PI * 2, Math.PI]
        const scale = Number(settings?.lengthUnitScale) || 1
        const tolerance = Math.max(Number(settings?.repairPrecision ?? settings?.modelPrecision) || 1e-7 / scale, 1e-7 / scale)
        const bounds = []
        let stop = chains.length - 1
        let stoppedAtPole = false
        let changed = false
        for (let current = 0, previous = chains.length - 1, end = false; !end; previous = current, current = (current + 1) % chains.length) {
            if (current === stop) {
                end = true
            }
            const first = chains[previous]
            const second = chains[current]
            const point = second[0].position
            const relative = point.map((value, axis) => value - surface.origin[axis])
            const height = relative.reduce((sum, value, axis) => sum + value * surface.zAxis[axis], 0)
            const pole =
                Math.abs(Math.abs(height) - surface.radius) < tolerance &&
                SphericalProjectionContext.#squaredDistance(
                    relative,
                    surface.zAxis.map((value) => value * height)
                ) <
                    tolerance * tolerance
            if (pole && !stoppedAtPole) {
                stop = current
                stoppedAtPole = true
            }
            const firstUv = first[0].projectedUvEvaluator.evaluateRaw(first.at(-1).parameter)
            const secondUv = second[0].projectedUvEvaluator.evaluateRaw(second[0].parameter)
            bounds.push(firstUv)
            const shift = [0, 0]
            for (let axis = 0; axis < 2; axis += 1) {
                if (pole && axis === 0) {
                    continue
                }
                const distance = Math.abs(secondUv[axis] - firstUv[axis])
                if (distance > periods[axis] * 0.8) {
                    shift[axis] = SphericalProjectionContext.#adjustByPeriod(secondUv[axis], firstUv[axis], periods[axis])
                } else if (distance > periods[axis] * 0.2 && stop === chains.length - 1) {
                    stop = current
                }
            }
            if (shift.some(Boolean)) {
                second[0].projectedUvEvaluator.translate(shift)
                changed = true
            }
        }
        /**
         * Computes the current pcurve bound along one parameter axis.
         * @param {number[][]} points Points used by the operation.
         * @param {number} axis Axis used by the operation.
         * @returns {number[]} Value.
         */
        const range = (points, axis) => [
            LongLists.minimum(points.map((point) => point[axis])),
            LongLists.maximum(points.map((point) => point[axis]))
        ]
        const uRange = range(bounds, 0)
        const vRange = range(bounds, 1)
        if (changed || Math.abs(uRange[0] + uRange[1] - periods[0]) >= periods[0] || Math.abs(vRange[0] + vRange[1]) >= periods[1]) {
            const samples = chains.flatMap((chain) => {
                const evaluator = chain[0].projectedUvEvaluator
                return [evaluator.evaluateRaw(chain[0].parameter), evaluator.evaluateRaw(0.5 * (chain[0].parameter + chain.at(-1).parameter))]
            })
            const shift = periods.map((period, axis) => {
                const extrema = range(samples, axis)
                return SphericalProjectionContext.#adjustByPeriod(0.5 * (extrema[0] + extrema[1]), axis === 0 ? Math.PI : 0, period)
            })
            if (shift.some(Boolean)) {
                for (const chain of chains) {
                    chain[0].projectedUvEvaluator.translate(shift)
                }
            }
        }
        for (const chain of chains) {
            const evaluator = chain[0].projectedUvEvaluator
            for (const sample of chain) {
                sample.uv = evaluator(sample.parameter)
            }
        }
    }

    /**
     * Builds the orthonormal frame of one spherical U-isocurve.
     * @param {object} surface Support surface descriptor for this operation with `xAxis`, `yAxis`, `zAxis`.
     * @param {number} u U coordinate in the surface parameter space.
     * @returns {{ type: string, origin: unknown, radius: unknown, xAxis: unknown, yAxis: unknown, zAxis: unknown }} Spherical meridian.
     */
    static #buildSphericalMeridian(surface, u) {
        const xAxis = SphericalProjectionContext.#normalize(
            surface.xAxis.map((value, axis) => Trigonometry.cos(u) * value + Trigonometry.sin(u) * surface.yAxis[axis])
        )
        const zAxis = SphericalProjectionContext.#normalize(Vector3.cross(xAxis, surface.zAxis))
        // Constant-U meridian of the sphere constructs orthonormal frame(N, Vx). Its constructor
        // normalizes N x (Vx x N) before constructing Y = N x X; normalizing
        // the inner cross first changes the stored circle and its extrema.
        const retainedX = SphericalProjectionContext.#normalize(Vector3.cross(zAxis, Vector3.cross(xAxis, zAxis)))
        const yAxis = SphericalProjectionContext.#normalize(Vector3.cross(zAxis, retainedX))
        return { type: 'circle', origin: surface.origin, radius: surface.radius, xAxis: retainedX, yAxis, zAxis }
    }

    /**
     * Normalizes with unit direction's squared-magnitude arithmetic.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const squared = vector.reduce((sum, value) => sum + value * value, 0)
        const length = squared === 1 ? 1 : Math.sqrt(squared)
        return vector.map((value) => value / length)
    }

    /**
     * Computes squared Cartesian distance.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(a, b) {
        return a.reduce((sum, value, axis) => sum + (value - b[axis]) ** 2, 0)
    }

    /**
     * Returns nearest periodic offset's whole-period translation.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static #adjustByPeriod(value, target, period) {
        const difference = value - target
        return Math.abs(difference) <= period * 0.5 ? 0 : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }
}
