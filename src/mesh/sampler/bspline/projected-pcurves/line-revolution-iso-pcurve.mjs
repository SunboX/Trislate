import { CircularCurveParameters } from '../../../../brep/curves/circular-point-parameter.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { LineRevolutionGeometry } from '../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/** Builds an isoparametric line pcurve on a revolution. */
export class LineRevolutionIsoPcurve {
    // Smallest positive normal binary64 value.
    static #DIRECTION_RESOLUTION = 2.2250738585072014e-308

    /**
     * Applies the boundary-iso continuation used after line fitting rejects a revolution meridian.
     * Select the natural boundary with the smallest combined endpoint distance.
     * Extrapolate the preceding UV pair to seed Newton refinement, then interpolate
     * a cubic through the resulting UV samples.
     * @param {object} surface Line revolution in working coordinates.
     * @param {{parameter: number, point: number[]}[]} probes Ordered 3D samples of the source curve.
     * @param {{precision?: number}} [options={}] Working transfer precision.
     * @returns {object|null} Stored interpolated meridian pcurve, or an unsupported projection.
     */
    static buildLineRevolutionIsoPcurve(surface, probes, options = {}) {
        if (surface?.basisCurve?.type !== 'line' || probes.length < 4) {
            return null
        }
        const domain = surface.basisCurve.domain ?? [-Infinity, Infinity]
        const candidates = [0, TAU].map((u) => ({
            axis: 0,
            value: u,
            domain: domain.map((v, index) => Number.isFinite(v) ? v : index === 0 ? -1000 : 1000),
            curve: {
                type: 'line',
                origin: LineRevolutionGeometry.rotateRevolutionPoint(surface, surface.basisCurve.origin, u),
                // Line rotation transforms its oriented axis, whose unit direction is normalized
                // again after multiplying by the rotation matrix.
                direction: LineRevolutionIsoPcurve.#normalize(LineRevolutionGeometry.rotateRevolutionPoint({ ...surface, origin: [0, 0, 0] }, surface.basisCurve.direction, u))
            }
        }))
        for (const v of domain.filter(Number.isFinite)) {
            const point = surface.basisCurve.origin.map((x, axis) => x + v * surface.basisCurve.direction[axis])
            const delta = point.map((x, axis) => x - surface.origin[axis])
            const height = Vector3.dot(delta, surface.zAxis)
            const origin = surface.origin.map((x, axis) => x + height * surface.zAxis[axis])
            const radial = point.map((x, axis) => x - origin[axis])
            const radius = Math.sqrt(Vector3.dot(Vector3.cross(delta, surface.zAxis), Vector3.cross(delta, surface.zAxis)))
            if (!(radius > LineRevolutionIsoPcurve.#DIRECTION_RESOLUTION)) {
                continue
            }
            const initialX = LineRevolutionIsoPcurve.#normalize(LineRevolutionIsoPcurve.#normalize(radial))
            const xAxis = LineRevolutionIsoPcurve.#normalize(Vector3.cross(Vector3.cross(surface.zAxis, initialX), surface.zAxis))
            const yAxis = LineRevolutionIsoPcurve.#normalize(Vector3.cross(surface.zAxis, xAxis))
            candidates.push({ axis: 1, value: v, domain: [0, TAU], curve: { type: 'circle', origin, xAxis, yAxis, zAxis: surface.zAxis, radius } })
        }
        let best = null
        let bestDistance = 4 * SQUARE_COINCIDENCE_TOLERANCE
        for (const candidate of candidates) {
            const endpoints = candidate.domain.map((t) => LineRevolutionIsoPcurve.#evaluate(candidate.curve, t))
            const middle = LineRevolutionIsoPcurve.#evaluate(candidate.curve, (candidate.domain[0] + candidate.domain[1]) / 2)
            if (LineRevolutionIsoPcurve.#squareDistance(endpoints[0], endpoints[1]) <= SQUARE_COINCIDENCE_TOLERANCE && LineRevolutionIsoPcurve.#squareDistance(endpoints[0], middle) <= SQUARE_COINCIDENCE_TOLERANCE) {
                continue
            }
            const occupied = [false, false]
            const projections = [probes[0].point, probes.at(-1).point].map((point) => {
                for (const [index, endpoint] of endpoints.entries()) {
                    const distance = LineRevolutionIsoPcurve.#squareDistance(point, endpoint)
                    if (distance <= SQUARE_COINCIDENCE_TOLERANCE && !occupied[index]) {
                        occupied[index] = true
                        return { parameter: candidate.domain[index], distance, endpoint: true }
                    }
                }
                const parameter = LineRevolutionIsoPcurve.#project(candidate, point)
                if (parameter === null) {
                    return null
                }
                const distance = Math.sqrt(LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(candidate.curve, parameter)))
                return distance <= 1e-7 ? { parameter, distance: distance * distance, endpoint: false } : null
            })
            if (!projections.every(Boolean) || Math.abs(projections[0].parameter - projections[1].parameter) < 1e-9) {
                continue
            }
            const distance = projections[0].distance + projections[1].distance
            if (bestDistance <= distance) {
                continue
            }
            bestDistance = distance
            best = { ...candidate, projections }
        }
        if (!best || best.axis !== 0) {
            return null
        }
        for (const { point } of probes.slice(1, -1)) {
            const parameter = LineRevolutionIsoPcurve.#project(best, point)
            if (parameter === null || LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(best.curve, parameter)) > SQUARE_COINCIDENCE_TOLERANCE) {
                return null
            }
        }
        const endpoints = best.projections.map((p) => [best.value, p.parameter])
        const isoPar2d3d = best.projections.every((p) => p.endpoint) && probes.slice(1, -1).every(({ parameter, point }) => {
            const t = endpoints[1][1] > endpoints[0][1] ? parameter : best.domain[0] + best.domain[1] - parameter
            return LineRevolutionIsoPcurve.#squareDistance(point, LineRevolutionIsoPcurve.#evaluate(best.curve, t)) <= SQUARE_COINCIDENCE_TOLERANCE
        })
        const samples = []
        let seed = endpoints[0]
        for (const [index, probe] of probes.entries()) {
            const uv = index === 0 ? endpoints[0] : index === probes.length - 1 ? endpoints[1] : isoPar2d3d
                ? [best.value, endpoints[1][1] > endpoints[0][1] ? probe.parameter : best.domain[0] + best.domain[1] - probe.parameter]
                : LineRevolutionGeometry.refineLineRevolutionParameters(surface, probe.point, seed, options)
            samples.push({ parameter: probe.parameter, uv })
            seed = index > 0 ? uv.map((x, axis) => 2 * x - samples[index - 1].uv[axis]) : uv
        }
        return PcurveInterpolation.buildInterpolatedFromSamples({ domain: [probes[0].parameter, probes.at(-1).parameter] }, samples)
    }

    /**
     * Evaluates one natural boundary line or circle.
     * @param {{ type: string, origin: unknown[], direction: unknown }} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    static #evaluate(curve, parameter) {
        return curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            : curve.origin.map((x, axis) => x + parameter * curve.direction[axis])
    }

    /**
     * Projects to the natural boundary's retained parameter interval.
     * @param {object} candidate Input candidate supplying `curve`, `domain`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number|null} Value, or null when unavailable.
     */
    static #project(candidate, point) {
        if (candidate.curve.type === 'circle') {
            return CircularCurveParameters.projectPointParameterInRange(candidate.curve, point, ...candidate.domain)
        }
        const parameter = Vector3.dot(point.map((x, axis) => x - candidate.curve.origin[axis]), candidate.curve.direction)
        return parameter >= candidate.domain[0] && parameter <= candidate.domain[1] ? parameter : null
    }

    /**
     * Computes the squared distance between two points.
     * @param {number[]} a First sequence in the calculation.
     * @param {unknown[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(a, b) {
        const delta = a.map((x, axis) => x - b[axis])
        return Vector3.dot(delta, delta)
    }

    /**
     * Normalizes a direction with coordinate triple arithmetic.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #normalize(vector) {
        const length = Math.sqrt(Vector3.dot(vector, vector))
        return vector.map((x) => x / length)
    }
}

const TAU = Math.PI * 2
const SQUARE_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7
