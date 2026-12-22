import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { sampleBsplineTrimControlReplay } from '../trim-control-replay.mjs'

/** Samples bilinear B-spline patches with closed boundaries and holes. */
export class BilinearBsplinePatches {
    /**
     * Samples one direct bilinear B-spline classifier loop through the NURBS replay.
     *
     * A planar support still uses stored edge pcurves and frontier allocation. In particular,
     * nearby trim endpoints remain distinct nodes even when a geometric polygon deduper merges them.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Direct bilinear B-spline surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled loop face.
     */
    static sampleLoopPatch(face, surface, settings) {
        if (!BilinearBsplinePatches.#isDirectBilinearBsplineLoopPatch(face, surface)) {
            return PlanarGeometry.createEmptySample()
        }

        return sampleBsplineTrimControlReplay(face, surface, settings)
    }

    /**
     * Tests for a planar bilinear B-spline face with a single boundary made entirely of splines.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {boolean} `true` for degree-1 direct B-spline support faces with one retained loop.
     * @private
     */
    static #isDirectBilinearBsplineLoopPatch(face, surface) {
        if (
            surface?.type !== 'bspline_surface' ||
            surface?.sourceKind !== 'direct' ||
            surface?.uDegree !== 1 ||
            surface?.vDegree !== 1 ||
            (surface?.controlPoints?.length ?? 0) !== 2 ||
            (surface?.controlPoints?.[0]?.length ?? 0) !== 2 ||
            (face?.bounds?.length ?? 0) !== 1
        ) {
            return false
        }

        const edges = face.bounds[0]?.edges ?? []
        return edges.length >= 2 && edges.every((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
    }
}
