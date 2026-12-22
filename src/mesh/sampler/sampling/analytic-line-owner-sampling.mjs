import { MeshingPcurveOwner } from '../pcurves/meshing-owner-pcurves.mjs'
import { EdgeSamplingSettings } from './edge-settings.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { GeometryMath } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { orderMeshingPcurveOwners } from '../wires/meshing-owner-order.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'

/**
 * Retains pcurve deflection refinement splits from analytic co-owners.
 * The pcurve's lifted midpoint controls splitting, while inserted XYZ nodes
 * remain on the authoritative 3D line, even when the two representations differ.
 * @param {object} edge Straight edge occurrence.
 * @param {object} settings Shared edge budget and owner map.
 * @returns {number[][]|null} Shared line polygon, or no supported analytic owner.
 */
export function sampleAnalyticLineOwnerPoints(edge, settings) {
    const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter((owner) =>
        ['cylinder', 'cone', 'sphere'].includes(owner.surface?.type)
    )
    if (!owners.length) {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const transfer = transferParametricEdge(edge, settings)
    if (!transfer.curve || transfer.range[0] === transfer.range[1]) {
        return null
    }
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateSplitBudget(settings)
    const deflection =
        Number(edgeSettings.workingDeflectionSource) === Number(edgeSettings.linearDeflection)
            ? edgeSettings.workingLinearDeflection
            : edgeSettings.linearDeflection * scale
    // Deflection calculation reads both physical vertices against
    // the transferred 3D curve endpoints before curve tessellation halves this budget.
    let edgeDeflection = deflection
    for (const [index, parameter] of transfer.range.entries()) {
        const vertex = (index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? edge.start : edge.end
        const workingVertex = WorkingPoint.read(vertex, scale) ?? vertex.map((coordinate) => coordinate * scale)
        edgeDeflection = Math.max(edgeDeflection, Math.sqrt(GeometryMath.pointDistanceSquared(transfer.value3d(parameter), workingVertex)))
    }
    const workingSettings = TangentialDeflection.workingSplitSettings(edgeSettings, scale, edgeDeflection)
    let parameters = transfer.range.slice()
    for (const owner of owners) {
        const split = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, resolveFaceRepairSettings(owner, settings))
        if (split) {
            parameters = split(parameters, transfer.curve, workingSettings, 2)
        }
    }
    if (edge.curveMatchesEdgeOrientation === false) {
        parameters.reverse()
    }
    return parameters.map((parameter, index) => {
        // 3D edge sampling replaces endpoint evaluated points with the physical vertices.
        if (index === 0 || index === parameters.length - 1) {
            return BsplineSampleParameters.retainParameter(index === 0 ? edge.start : edge.end, edge.curve, parameter)
        }
        const working = transfer.value3d(parameter)
        const point = WorkingPoint.retain(working.map((value) => value / scale), working, scale)
        return BsplineSampleParameters.retainParameter(point, edge.curve, parameter)
    })
}
