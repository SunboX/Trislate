import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { SphericalCircleProjection } from './boundaries/projected-circle-pcurves.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { projectBsplineEdgePcurve } from '../../bspline/rails/edge-pcurve.mjs'
import { describeProjectionLine } from '../../sampling/projected-line-samples.mjs'
import { fixSphericalWireShifts } from './wire-shifts.mjs'

/** Builds and retains owner pcurves for spherical wires. */
export class SphericalWirePcurves {
    /**
     * Retains shared circular pcurves at the original topology repair face visit. Topology replacement copies and mesh workers
     * carry the same independently owned coefficients that pcurve lookup returns later.
     * @param {object} face Ordered spherical face in the transfer graph.
     * @param {object} surface Spherical support in document coordinates.
     * @param {object} settings Face-local repair precision, scale and physical edge incidence.
     * @returns {Map|null} Transferred representations indexed by their original oriented occurrences.
     */
    static retainWireOwnerPcurves(face, surface, settings) {
        const shared = new Set()
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (edge.curveType === 'CIRCLE' && !edge.pcurve && settings.edgeOwnerSamplingInputs?.get(edge.id)?.length > 1) {
                    shared.add(edge)
                }
            }
        }
        if (!shared.size) {
            return null
        }

        const projection = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        const wires = []
        for (const bound of face.bounds) {
            const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, projection)
            if (!chains) {
                return null
            }
            wires.push({
                edges: bound.edges,
                chains: chains.map((chain, index) =>
                    shared.has(bound.edges[index]) ? [{ pcurve: chain[0].projectedUvEvaluator.surfacePcurve }] : []
                )
            })
        }
        return RetainedOwnerPcurve.retainTransferredOwnerPcurves(wires, settings.lengthUnitScale, surface)
    }

    /**
     * Reads the stored circle on its owning sphere after the preceding topology repair wire projections
     * and periodic wire shift correction have placed its coefficients. Each face has its own projector endpoint history.
     * @param {object} owner Located incident face and the selected oriented edge.
     * @param {object} settings Transfer scale and resolved precision for the owning face.
     * @returns {Function|null} Stored spherical pcurve evaluator in the physical edge parameter domain.
     */
    static resolveWireOwnerPcurve(owner, settings) {
        const retained = RetainedOwnerPcurve.resolveOwnerPcurve(owner.edge, settings, owner.surface)
        if (retained) {
            return SphericalCircleProjection.createSphericalPcurveEvaluator(retained)
        }

        const boundIndex = owner.faceBoundEdges?.indexOf(owner.boundEdges) ?? -1
        const edgeIndex = owner.boundEdges?.indexOf(owner.edge) ?? -1
        if (boundIndex < 0 || edgeIndex < 0) {
            return null
        }

        const face = { sameSense: owner.faceSameSense }
        const projection = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        for (let index = 0; index <= boundIndex; index += 1) {
            const bound = { edges: owner.faceBoundEdges[index], sameSense: owner.faceBoundSameSenses?.[index] }
            const chains = SphericalWirePcurves.buildWirePcurves(face, bound, owner.surface, projection)
            if (!chains) {
                return null
            }
            if (index === boundIndex) {
                return chains[edgeIndex][0].projectedUvEvaluator
            }
        }
        return null
    }

    /**
     * Projects a forward face wire with edge repair's shared endpoint history and applies its coefficient shifts.
     * Bounds and same-parameter validation both read these retained pcurves before meshing.
     * @param {object} face Face orientation and transferred topology.
     * @param {object} bound Ordered wire of oriented edges.
     * @param {object} surface Spherical support.
     * @param {object} settings Working scale, projection precision and face-local projection context.
     * @returns {object[][]|null} Pcurve endpoint chains in source occurrence order.
     */
    static buildWirePcurves(face, bound, surface, settings) {
        if (!bound.edges?.length) {
            return null
        }
        const chains = []
        const projectionOrder = bound.edges.map((unused, index) => index)
        const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
        if (reverseWire) {
            projectionOrder.reverse()
        }
        for (const edgeIndex of projectionOrder) {
            const edge = bound.edges[edgeIndex]
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!['line', 'circle', 'bspline_curve'].includes(curve?.type)) {
                return null
            }
            if (curve.type === 'line') {
                const line = describeProjectionLine(edge, settings)
                const evaluator = line && SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(line.sourceCurve, surface, ...line.domain, settings)
                if (!evaluator) {
                    return null
                }
                const parameters = edge.curveMatchesEdgeOrientation === false ? line.domain.toReversed() : line.domain
                chains[edgeIndex] = parameters.map((parameter, index) => ({
                    parameter,
                    position: index === 0 ? edge.start : edge.end,
                    uv: evaluator(parameter),
                    projectedUvEvaluator: evaluator
                }))
                continue
            }
            const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
            const evaluation = curve.type === 'bspline_curve' ? projectBsplineEdgePcurve(edge, curve, surface, settings).evaluation : null
            const parameters = range ? [range.startParameter, range.endParameter] : (evaluation?.pcurve?.domain ?? curve.domain)?.slice()
            if (!parameters || (!range && !evaluation?.pcurve)) {
                return null
            }
            if ((parameters[1] < parameters[0]) !== (edge.curveMatchesEdgeOrientation === false)) {
                parameters.reverse()
            }
            const evaluator = range
                ? SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, ...parameters, settings)
                : SphericalCircleProjection.createSphericalPcurveEvaluator(evaluation.pcurve)
            if (!evaluator) {
                return null
            }
            chains[edgeIndex] = parameters.map((parameter, index) => ({
                parameter,
                position: index === 0 ? edge.start : edge.end,
                uv: evaluator(parameter),
                projectedUvEvaluator: evaluator
            }))
        }
        return fixSphericalWireShifts(bound.edges, chains, surface, settings, reverseWire)
    }
}
