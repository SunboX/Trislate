import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveEdgeEndpointDeflectionSettings } from './edge-endpoint-deflection.mjs'

/**
 * Applies mesh deflection's edge-to-wire-to-face averaging on actual composed wires.
 *
 * The wire loop includes both occurrences of a seam and every retained replacement
 * edge. Sequential addition in transferred units is observable even when every edge
 * has the same budget; averaging source units or counting the original STEP edges
 * changes arc angle increment at rounding boundaries.
 * @param {object[][]} wires Physical edge chains in wire order.
 * @param {object} settings Shape budget and propagated face tolerance.
 * @returns {object} Settings with the working face budget.
 */
export function resolveWireFaceDeflectionSettings(wires, settings) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const base = resolveWorkingEdgeDeflection(settings, scale)
    let sum = 0
    let generatedCurveTolerance = 0
    for (const wire of wires) {
        let wireSum = 0
        for (const chain of wire) {
            if (chain.physicalSeam?.workingUnitCurve) {
                // 3D edge curve reconstruction passes at least 1e-5 working units
                // to boundary construction, which retains that tolerance on a nonplanar seam.
                generatedCurveTolerance = Math.max(generatedCurveTolerance, 1e-5)
            }
            let edgeSettings = settings
            // Edge range validation returns false for a singular edge with
            // no 3D curve; its apex is not compared against a synthetic origin.
            if (chain.samples === null && chain.curve && chain.edge) {
                edgeSettings = resolveEdgeEndpointDeflectionSettings(chain.edge, chain.curve, settings)
            } else if (chain.curve && chain.curve.type !== 'degenerate' && chain.samples?.length >= 2) {
                const first = chain.samples[0]
                const last = chain.samples.at(-1)
                const domain = [first.parameter, last.parameter].map((value) => (chain.curve.type === 'line' ? value / scale : value))
                edgeSettings = resolveEdgeEndpointDeflectionSettings(
                    { ...chain.edge, start: first.position, end: last.position },
                    chain.curve,
                    settings,
                    domain
                )
            }
            wireSum += resolveWorkingEdgeDeflection(edgeSettings, scale)
        }
        sum += wire.length ? wireSum / wire.length : base
    }
    const workingFaceLinearDeflection = Math.max(
        base,
        2 * generatedCurveTolerance,
        // An unchanged discrete face budget is the original working-unit scalar. A
        // source-unit round trip can raise it by one ULP before arc angle increment.
        settings.faceChordTolerance === settings.linearDeflection
            ? base
            : (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
        wires.length ? sum / wires.length : base
    )
    return { ...settings, workingFaceLinearDeflection, faceChordTolerance: workingFaceLinearDeflection / scale }
}

/**
 * Resolves an unchanged edge budget without a source-unit conversion round trip.
 * @param {object} settings Meshing settings for the current face or occurrence with `workingLinearDeflection`, `linearDeflection`, `workingDeflectionSource`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {number} Working edge deflection.
 */
function resolveWorkingEdgeDeflection(settings, scale) {
    return Number.isFinite(settings?.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        ? settings.workingLinearDeflection
        : settings.linearDeflection * scale
}
