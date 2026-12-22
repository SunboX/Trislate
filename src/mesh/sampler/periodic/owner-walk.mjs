import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { PeriodicSeam } from './missing-seam.mjs'
import { hasCallbackSetting } from '../sampling/callback-settings.mjs'

/** Shares face repair wire preparations among circular edges in one physical owner traversal. */
export class PeriodicOwnerWalk {
    /**
     * Starts a scratch table for an uninterrupted read of private STEP owner wires. Topology repair
     * publishes new topology and tolerances between face visits, so each caller discards
     * this table before changing settings, publishing a repair or visiting another face.
     * @param {object} surface Read-only transferred support for this traversal.
     * @param {object} settings Projection settings held fixed throughout the traversal.
     * @param {WeakMap|undefined} [retainedEvaluations] Completed checker evaluations when privately owned by this traversal.
     * @returns {WeakMap<object, object>|null} Prepared wires by owner bounds, or null for observable projection state.
     */
    static begin(surface, settings, retainedEvaluations) {
        if (
            !StepMeshingScope.hasPrivateStepGeometryInput(surface) ||
            settings.retainedPcurveEvaluations !== retainedEvaluations ||
            settings.periodicPcurveOccurrences ||
            settings.storedPcurveProjectionCache ||
            settings.sphericalProjectionContext ||
            PcurveCache.isProjectionTracing() ||
            hasCallbackSetting(settings)
        ) {
            return null
        }
        return new WeakMap()
    }

    /**
     * Reads the wires of this physical owner at its current transfer revision, in working units.
     * @param {object} owner Incident cylindrical or conical face from the owner map.
     * @param {number} period Surface U period.
     * @param {object} settings Working-unit and projection context of this query.
     * @param {WeakMap|null} [preparedOwners] Owner wires retained only for this read-only traversal and recursion path.
     * @returns {{anchor: number, edgePcurves: function(number): object[]}} Seam anchor and access to the repaired pcurves of each physical edge.
     */
    static prepare(owner, period, settings, preparedOwners) {
        const bounds = owner.faceBoundEdges
        const previous = preparedOwners?.get(bounds)
        if (previous) {
            return previous
        }
        const ownerFace = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: (owner.faceBoundEdges ?? []).map((edges, index) => ({
                edges,
                sameSense: owner.faceBoundSameSenses?.[index] !== false,
                // Natural boundary insertion expands a singular VERTEX_LOOP into its
                // degenerate periodic wire before missing seam repair chooses a cut.
                ...(Array.isArray(owner.faceBoundVertices?.[index])
                    ? {
                          loopType: 'vertex',
                          vertex: owner.faceBoundVertices[index],
                          periodicConicalApex: owner.faceBoundPeriodicConicalApices?.[index]
                      }
                    : {})
            }))
        }
        const prepared = PeriodicSeam.preparePeriodicMissingSeam(ownerFace, owner.surface, period, {
            ...settings,
            includeSingleClosedRail: true
        })
        if (bounds) {
            preparedOwners?.set(bounds, prepared)
        }
        return prepared
    }
}
