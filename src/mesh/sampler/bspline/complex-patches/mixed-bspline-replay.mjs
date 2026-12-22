import { sampleBsplineTrimControlReplay } from '../trim-control-replay.mjs'

/**
 * Samples mixed B-spline trims through the shared wire and deflection-control stages.
 *
 * The retained edge-node allocation, material-oriented frontier links, original 3D boundary
 * points and healed face tolerance are shared with every other single-wire NURBS surface.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface B-spline surface descriptor.
 * @param {object} settings Meshing settings.
 * @returns {object} Surface sample, or an empty sample when the trim cannot be replayed.
 */
export function sampleMixedBsplineReplay(face, surface, settings) {
    return sampleBsplineTrimControlReplay(face, surface, settings)
}
