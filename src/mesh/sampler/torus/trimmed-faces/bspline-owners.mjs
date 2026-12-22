import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { resolveFaceRepairSettings } from '../../wires/face-topology-repair-precision.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/retained-pcurve-evaluation.mjs'

/** Retains owner pcurves and split parameters for toroidal B-spline edges. */
export class TorusBsplineOwners {
    /**
     * Carries shared B-spline pcurves from their actual topology repair face visit through topology replacement and mesh-job cloning.
     * The wire projector uses its preceding endpoints, and periodic wire shift correction translates the resulting coefficients.
     * @param {object} face Original face at this transfer visit.
     * @param {object} surface Toroidal support in document coordinates.
     * @param {object} settings Transfer tolerances and incident faces.
     * @returns {Map|null} Stored working representations keyed by oriented occurrence.
     */
    static retainBsplineOwnerPcurves(face, surface, settings) {
        const shared = new Set()
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (!edge.pcurve && settings.edgeOwnerSamplingInputs?.get(edge.id)?.length > 1 && AnalyticGeometry.describeCurve(edge.curve)?.type === 'bspline_curve') {
                    shared.add(edge)
                }
            }
        }
        if (!shared.size) {
            return null
        }
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, resolveFaceRepairSettings(face, settings))
        if (!context) {
            return null
        }
        const wires = context.wires.map(({ bound, chains }) => ({
            edges: bound.edges,
            chains: chains.map((chain) => (shared.has(chain.edge) ? [{ pcurve: chain.pcurve }] : []))
        }))
        return RetainedOwnerPcurve.retainTransferredOwnerPcurves(wires, context.workingUnitScale, surface)
    }

    /**
     * Reads the stored pcurve occurrence for curve tessellator. A standalone caller or a wire
     * invalidated by a preceding topology replacement must first project the current face with its complete endpoint history.
     * @param {object} owner Physical edge incidence on its torus.
     * @param {object} settings Transfer units, face history and mesh budget.
     * @returns {object|null} Independent raw and adaptor evaluations of the healed coefficients.
     */
    static resolveBsplineOwnerEvaluation(owner, settings) {
        if (!owner.edge || owner.edge.pcurve) {
            return null
        }
        const retained = RetainedOwnerPcurve.resolveOwnerPcurve(owner.edge, settings, owner.surface)
        if (retained) {
            return buildRetainedPcurveEvaluation(retained)
        }
        if (!owner.faceBoundEdges?.length) {
            return null
        }
        const face = {
            id: owner.faceId,
            sameSense: owner.faceSameSense,
            bounds: owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses?.[index] }))
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
        const local = resolveFaceRepairSettings(owner, settings)
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, owner.surface, { ...local, workingUnitScale: scale })
        const entry = context?.entries.find((candidate) => candidate.edge === owner.edge)
        return buildRetainedPcurveEvaluation(entry?.pcurve)
    }

    /**
     * Evaluates segment subdivision with the raw 2D curve and toroidal surface in working units.
     * Both torus parameters are angular, including when the requested output uses a different length unit.
     * @param {number[]} parameters Increasing or decreasing stations of the physical edge.
     * @param {object} curve Supporting 3D B-spline.
     * @param {object} surface Owner geometry in document units.
     * @param {object} settings Physical edge budget and working length factor.
     * @param {object} evaluation Stored pcurve evaluation, including 2D curve point evaluation.
     * @param {number} initialNodeCount Frozen curve sampling station count before any incident face's subdivision.
     * @param {Function} [onSegmentEvaluation] Reports the original working predicates at each recursion.
     * @returns {number[]} Refined parameters in the input order.
     */
    static splitBsplineOwnerParameters(parameters, curve, surface, settings, evaluation, initialNodeCount, onSegmentEvaluation) {
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
        const working = scale === 1 ? surface : {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const hasWorkingBudget =
            Number.isFinite(settings.workingLinearDeflection) && settings.workingDeflectionSource === settings.linearDeflection
        const budget = hasWorkingBudget ? settings.workingLinearDeflection : settings.linearDeflection * scale
        return TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, working, TangentialDeflection.workingSplitSettings(settings, scale, budget), {
            evaluation,
            initialNodeCount,
            onSegmentEvaluation
        })
    }
}
