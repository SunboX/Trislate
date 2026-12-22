import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'

/**
 * Resolves physical circle replacements introduced by a torus latitude seam.
 * Shared owners consume those children before selecting their own periodic cut.
 * @param {object} owner Shared toroidal face-owner record.
 * @param {number} edgeId Original shared circle identity.
 * @param {number[]} domain Increasing original circular interval.
 * @param {object} settings Transfer units and projection precision.
 * @returns {number[]} Strictly interior replacement parameters.
 */
export function resolveToroidalCircleOwnerCuts(owner, edgeId, domain, settings) {
    return TorusFacePcurveContext.circleCutParameters(owner, edgeId, domain, settings)
}

/**
 * Retains shell assembly's cut vertices evaluated through the support surface.
 * Evaluate the stored pcurve at the cut parameter and lift its UV to the support surface.
 * @param {object} owner Shared toroidal face-owner record.
 * @param {number} edgeId Original circle identity.
 * @param {number[]} domain Original circular interval.
 * @param {object} settings Transfer units.
 * @returns {{parameter: number, position: number[]}[]} Physical split vertices.
 */
export function resolveToroidalCircleOwnerCutSamples(owner, edgeId, domain, settings) {
    return TorusFacePcurveContext.circleCutSamples(owner, edgeId, domain, settings)
}
