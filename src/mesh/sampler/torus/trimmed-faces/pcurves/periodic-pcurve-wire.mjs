import { CircularTorusPcurve } from './circular-pcurve.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ProjectedPcurveEvaluation } from '../../../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolvePcurveParameterBasis } from '../../../pcurves/parameters.mjs'

/** Aligns and samples retained torus wire pcurves. */
export class TorusPcurveWire {
    /**
     * Evaluates a stored analytic or B-spline torus pcurve at its retained curve parameter.
     * @param {{ origin: unknown[], direction: number[] }} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current toroidal pcurve.
     */
    static evaluatePcurve(pcurve, parameter) {
        return pcurve.controlPoints ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) : CircularTorusPcurve.evaluate(pcurve, parameter)
    }

    /**
     * Returns the latitude at shell assembly's U cutting line. Line intersection parameters
     * averages both representations of a closed junction. An interior crossing
     * instead uses the actual line intersection, including the pcurve's V slope.
     * @param {{domain: number[], pcurve: object}} entry Full periodic latitude.
     * @param {number} seamU Longitude of the cutting line.
     * @param {number} [shiftV=0] Raw missing seam repair translation of the stored latitude.
     * @returns {number} Intersection parameter along the cutting line.
     */
    static intersectLatitudeAtSeam(entry, seamU, shiftV = 0) {
        const [first, last] = entry.domain
        const pcurve = shiftV ? { ...entry.pcurve, origin: [entry.pcurve.origin[0], entry.pcurve.origin[1] + shiftV] } : entry.pcurve
        const ends = [first, last].map((parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter))
        const difference = ends[0][0] - seamU
        if (Math.abs(difference - TAU * Math.round(difference / TAU)) < 1e-9) {
            return 0.5 * (ends[0][1] + ends[1][1])
        }
        let parameter = (seamU - pcurve.origin[0]) / pcurve.direction[0]
        while (parameter < first) {
            parameter += TAU
        }
        while (parameter > last) {
            parameter -= TAU
        }
        return TorusPcurveWire.evaluatePcurve(pcurve, parameter)[1]
    }

    /**
     * Translates the actual pcurve coefficients before reevaluating its retained polygon.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `replacementChains`.
     * @param {number[]} shift Shift used by the operation.
     * @returns {void}
     */
    static translatePcurveChain(chain, shift) {
        for (const child of chain.replacementChains ?? []) {
            TorusPcurveWire.translatePcurveChain(child, shift)
        }
        const curve = chain.pcurve
        chain.pcurve = curve.controlPoints
            ? { ...curve, controlPoints: curve.controlPoints.map((point) => [point[0] + shift[0], point[1] + shift[1], point[2] ?? 0]) }
            : { ...curve, origin: curve.origin.map((value, axis) => value + shift[axis]) }
        for (const sample of chain) {
            sample.pcurve = chain.pcurve
            sample.uv = TorusPcurveWire.evaluatePcurve(chain.pcurve, sample.parameter)
        }
    }

    /**
     * Applies periodic wire shift correction for a non-degenerate wire on a doubly periodic torus.
     * Join shifts precede the whole-wire shift derived from starts and parametric midpoints.
     * Keeping the successive coefficient translations preserves their rounding history.
     * @param {object[]} chains Pcurve polygons in topological wire order.
     * @returns {void}
     */
    static alignPeriodicPcurveWire(chains) {
        let stop = chains.length - 1
        let changed = false
        let finished = chains.length === 0
        const endpointBox = []
        for (let index = 0; !finished; index = (index + 1) % chains.length) {
            finished = index === stop
            const previousChain = chains[(index + chains.length - 1) % chains.length]
            const previous = TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(previousChain.pcurve, previousChain.at(-1).parameter)
            const current = TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chains[index].pcurve, chains[index][0].parameter)
            endpointBox.push(previous)
            const shift = current.map((value, axis) =>
                Math.abs(value - previous[axis]) > TAU * 0.8 ? TAU * Math.round((previous[axis] - value) / TAU) : 0
            )
            if (
                current.some((value, axis) => Math.abs(value - previous[axis]) > TAU * 0.2 && Math.abs(value - previous[axis]) <= TAU * 0.8) &&
                stop === chains.length - 1
            ) {
                stop = index
            }
            if (shift.some((value) => value !== 0)) {
                TorusPcurveWire.translatePcurveChain(chains[index], shift)
                changed = true
            }
        }
        if (!endpointBox.length) {
            return
        }
        if (
            !changed &&
            [0, 1].every((axis) => {
                const values = endpointBox.map((uv) => uv[axis])
                return Math.abs(Math.min(...values) + Math.max(...values) - TAU) < TAU
            })
        ) {
            return
        }
        const points = chains.flatMap((chain) => [
            TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chain.pcurve, chain[0].parameter),
            TorusPcurveWire.#evaluateUnderlyingToroidalPcurve(chain.pcurve, (chain[0].parameter + chain.at(-1).parameter) * 0.5)
        ])
        const shift = [0, 1].map((axis) => {
            const values = points.map((point) => point[axis])
            const midpoint = (Math.min(...values) + Math.max(...values)) * 0.5
            // Nearest periodic offset leaves exact half-period ties unchanged.
            // Math.round((pi-midpoint)/period) incorrectly moves a zero latitude to 2*pi.
            const difference = midpoint - Math.PI
            if (Math.abs(difference) <= Math.PI) {
                return 0
            }
            return (difference > 0 ? -TAU : TAU) * Math.floor(Math.abs(difference) / TAU + 0.5)
        })
        if (shift.some((value) => value !== 0)) {
            for (const chain of chains) {
                TorusPcurveWire.translatePcurveChain(chain, shift)
            }
        }
    }

    /**
     * Repairs a wire whose missing pcurves were generated during STEP transfer.
     * Wire repair first calls periodic wire shift correction inside edge curve repair; because
     * pcurve creation sets Fixed, its subsequent notched edge repair block calls it again
     *. These coefficient translations must remain separate.
     * @param {object[]} chains Newly projected pcurve chains in topological wire order.
     * @returns {void}
     */
    static healProjectedPcurveWire(chains) {
        TorusPcurveWire.alignPeriodicPcurveWire(chains)
        TorusPcurveWire.alignPeriodicPcurveWire(chains)
    }

    /**
     * Evaluates 2D curve point evaluation during healing, before adaptor-cache meshing.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `parameterUnitScale`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current underlying toroidal pcurve.
     */
    static #evaluateUnderlyingToroidalPcurve(curve, parameter) {
        return curve.controlPoints
            ? BsplineCurve.evaluateParametricPosition(
                  resolvePcurveParameterBasis(curve), parameter * (curve.parameterUnitScale ?? 1), { clampParameter: false }
              ).slice(0, 2)
            : CircularTorusPcurve.evaluate(curve, parameter)
    }
}

const TAU = Math.PI * 2
