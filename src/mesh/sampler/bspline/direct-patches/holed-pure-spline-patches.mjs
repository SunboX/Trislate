import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { sampleBsplineTrimControlReplay } from '../trim-control-replay.mjs'

/**
 * Samples a direct B-spline face with an outer frontier and hole frontiers.
 *
 * The solver allocates all retained pcurve nodes in one structure, inserts the complete
 * NURBS range-node batch, and runs deflection control without an interior-node quota.
 * Wire orientations determine the material domain independently of allocation order.
 *
 * @param {object} face Face descriptor.
 * @param {object} surface Direct B-spline support.
 * @param {object} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Control replay or an empty sample.
 */
export function sampleDirectPureBsplineHoledClassifierPatch(face, surface, settings) {
    if (
        surface?.type !== 'bspline_surface' ||
        surface.sourceKind !== 'direct' ||
        (face?.bounds?.length ?? 0) < 2 ||
        face.bounds.some(
            (bound) =>
                (bound.edges?.length ?? 0) === 0 ||
                bound.edges.some((edge) => !['B_SPLINE_CURVE_WITH_KNOTS', 'LINE', 'CIRCLE', 'ELLIPSE'].includes(edge.curveType))
        )
    ) {
        return PlanarGeometry.createEmptySample()
    }
    return sampleBsplineTrimControlReplay(face, surface, settings)
}
