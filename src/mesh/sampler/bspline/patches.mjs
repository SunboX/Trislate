import { sampleBsplineTrimControlReplay } from './trim-control-replay.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/** Selects and samples direct B-spline patches using their parameter ranges. */
export class DirectBsplinePatches {
    /**
     * Samples a direct B-spline face through ordered NURBS range seeds and deflection replay.
     *
     * The mesher uses the same NURBS range subdivision and deflection
     * control for every supported B-spline trim, including multiple wires and analytic
     * boundary curves. The shared replay owns allocation, range nodes and control.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Direct B-spline surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled patch or an empty sample.
     */
    static sampleRangePatch(face, surface, settings) {
        return DirectBsplinePatches.#shouldUseRangePatch(face, surface)
            ? sampleBsplineTrimControlReplay(face, surface, settings)
            : { positions: [], normals: [], indices: [] }
    }

    /**
     * Checks whether every direct-surface trim has a supported stored-pcurve sampler.
     *
     * The mesher applies NURBS range subdivision and deflection control
     * for every B-spline support. Trim edge counts and control-pole counts do not
     * select a different mesh algorithm or an interior-node budget.
     * @param {object} face Face descriptor with an outer wire and optional holes.
     * @param {object} surface B-spline support.
     * @returns {boolean} Whether the wire replay supports every trim edge.
     */
    static #shouldUseRangePatch(face, surface) {
        return surface?.type === 'bspline_surface' && surface.sourceKind === 'direct' &&
            (face?.bounds?.length ?? 0) > 0 && face.bounds.every((bound) =>
                (bound.edges?.length ?? 0) > 0 &&
                bound.edges.every((edge) => ['LINE', 'B_SPLINE_CURVE_WITH_KNOTS', 'CIRCLE', 'ELLIPSE'].includes(edge.curveType)))
    }
}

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
