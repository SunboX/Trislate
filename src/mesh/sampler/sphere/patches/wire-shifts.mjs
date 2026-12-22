import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { SphericalCircleProjection } from './boundaries/projected-circle-pcurves.mjs'

/**
 * Applies the shared periodic wire shift correction replay to spherical stored pcurves.
 * Its two-singularity meridian branch translates one side of a spherical
 * lune by a period; skipping that branch selects the opposite hemisphere.
 * @param {object[]} edges Published source occurrences.
 * @param {object[][]} chains Samples with retained spherical pcurve evaluators.
 * @param {object} surface Spherical support.
 * @param {object} settings Tolerance and working units.
 * @param {boolean} reverseWire Forward-face wire traversal.
 * @returns {object[][]} Translated stored curves in original occurrence order.
 */
export function fixSphericalWireShifts(edges, chains, surface, settings, reverseWire) {
    const shifted = BsplineWireShifts.fix(
        edges,
        chains.map((chain) =>
            chain.map((sample) => ({
                ...sample,
                pcurve: sample.projectedUvEvaluator.surfacePcurve
            }))
        ),
        surface,
        settings,
        reverseWire
    )
    return shifted.map((chain) => {
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(chain[0].pcurve)
        return chain.map((sample) => ({ ...sample, projectedUvEvaluator: evaluator }))
    })
}
