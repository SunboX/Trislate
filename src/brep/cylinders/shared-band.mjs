import { PeriodicOwnerWalk } from '../../mesh/sampler/periodic/owner-walk.mjs'
import { PeriodicCircleSeam } from '../../mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { resolvePeriodicMissingSeamEllipseCuts } from '../../mesh/sampler/periodic/ellipse-edge-sampling.mjs'

/** Identifies shared edge replacements that the current cylindrical patch cannot publish. */
export class SharedCylinderBand {
    /**
     * Checks whether a single-patch composition still depends on a shell-wide edge replacement.
     * Topology replacement presents each physical child on all of its incident faces. A local cut
     * on a shared edge must reach the other owners with their own pcurves and polygon allocation order.
     * @param {{id: number, surface: object}} face Owner of the current cylindrical patch.
     * @param {{split: {pieces: {edge: object, curve: object, physical: object, pcurve: object}[]}[]}} graph Physical intervals from shell assembly.
     * @param {object} settings Transfer units, tolerances and the ordered owner schedule for these shared edges.
     * @returns {boolean} Whether the shared-edge schedule must complete before this patch can be discretized.
     */
    static hasDeferredSharedCylinderCuts(face, graph, settings) {
        const seen = new Set()
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        const options = { includeStages: true, preparedOwners: PeriodicOwnerWalk.begin(surface, settings) }
        for (const { pieces } of graph.split) {
            for (const chain of pieces) {
                const { edge, curve, physical } = chain
                if (seen.has(edge.id) || !SharedCylinderBand.#isShared(edge, face, settings)) {
                    continue
                }
                seen.add(edge.id)
                const localCut = physical.id !== edge.id
                if (curve.type === 'circle') {
                    const schedule = PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings, options)
                    if (schedule?.stages.some((stage) => stage.cuts.length && (localCut || stage.faceId !== face.id))) {
                        return true
                    }
                } else if (curve.type === 'ellipse') {
                    const { cuts } = resolvePeriodicMissingSeamEllipseCuts(edge, curve, settings)
                    if (cuts.some((cut) => localCut || cut.faceId !== face.id)) {
                        return true
                    }
                } else if (curve.type === 'bspline_curve' || (curve.type === 'line' && chain.pcurve.type === 'bspline_curve')) {
                    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, physical.sourceDomain, settings)
                    if (cuts.some((cut) => localCut || cut.faceId !== face.id)) {
                        return true
                    }
                } else if (curve.type === 'line' && chain.pcurve.type === 'line' && localCut) {
                    // splitPeriodicCylinderWires handles this exact straight 2D curve intersection.
                    return true
                }
            }
        }
        return false
    }

    /**
     * Compares the original signed physical edge incidence, independent of wire or shape order.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `sourceEdgeId`, `id`.
     * @param {object} face Transferred face or face occurrence being processed with `id`.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @returns {boolean} Whether the input meets the shared condition.
     */
    static #isShared(edge, face, settings) {
        return settings.edgeOwnerSamplingInputs?.get(edge.sourceEdgeId ?? edge.id)?.some((owner) => owner.faceId !== face.id) === true
    }
}
