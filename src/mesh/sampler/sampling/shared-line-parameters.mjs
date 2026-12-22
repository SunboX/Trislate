import { SharedBsplineWireHealing } from '../bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/retained-pcurve-evaluation.mjs'
import { orderMeshingPcurveOwners } from '../wires/meshing-owner-order.mjs'

/**
 * Shares 3D line midpoint splits contributed by retained B-spline co-owners.
 * Curve tessellator starts with two 3D curve parameters and then visits each
 * stored pcurve, retaining the evolving polygon's original two-node prefix.
 * @param {object} edge Source line occurrence.
 * @param {object} curve Source 3D line descriptor.
 * @param {number[]} domain Working 3D curve interval.
 * @param {object} settings Complete owner map and edge meshing budget.
 * @returns {number[]} Sorted shared surface parameters.
 */
export function resolveSharedLineOwnerParameters(edge, curve, domain, settings) {
    let parameters = domain.slice()
    const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? [])
    for (const owner of owners) {
        if (owner.surface.type !== 'bspline_surface') {
            continue
        }
        const wire = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(owner.boundEdges, settings, BsplineSurfaceWire.sampleRawPcurveChains, {
            projectionOnly: true
        })
        const index = wire?.edges.findIndex((candidate) => candidate.id === edge.id)
        const evaluation = index >= 0 ? buildRetainedPcurveEvaluation(wire.chains[index][0]?.pcurve) : null
        if (!evaluation) {
            continue
        }
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, owner.surface, settings, {
            evaluation,
            initialNodeCount: 2
        })
    }
    return parameters
}
