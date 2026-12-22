import { sampleBsplineTrimControlReplay } from '../../trim-control-replay.mjs'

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
