import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { measureSharedParameterPcurveTolerance } from './shared-parameter-validation.mjs'
import { transferCurveGeometry } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../../brep/transfer/nonperiodic-conic-range.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { orderMeshingPcurveOwners } from '../wires/meshing-owner-order.mjs'

/** Builds a conic owner pcurve with parameter refinement and tolerance. */
export class NonperiodicConicPcurve {
    /**
     * Builds the stored cone pcurve for a transferred hyperbola or parabola.
     * Pcurve construction tries line fitting before interpolating its uniform projection lattice.
     * @param {object} edge Source occurrence.
     * @param {object} curve Source conic.
     * @param {object} surface Source cone.
     * @param {object} settings Transfer settings.
     * @returns {{pcurve: object, parameterScale: number, workingRange: number[]}|null} Retained representation and its physical interval.
     */
    static buildOwnerPcurve(edge, curve, surface, settings) {
        if (surface.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
            return null
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const parameterScale = curve.type === 'parabola' ? scale : 1
        const workingCurveDomain = resolveStepNonperiodicConicWorkingRange(edge, curve, scale).sort((a, b) => a - b)
        const domain = workingCurveDomain.map((parameter) => parameter / parameterScale)
        const pcurve = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, { ...settings, workingCurveDomain })
        return pcurve ? { pcurve, parameterScale, workingRange: workingCurveDomain } : null
    }

    /**
     * Applies curve tessellation's owner pcurve passes after the initial 3D conic walk.
     * Each owner snapshots the original node-count prefix of the evolving polygon.
     * @param {object} edge Source occurrence.
     * @param {object} curve Source conic.
     * @param {number[]} parameters Initial transferred curve parameters.
     * @param {object} settings Shared edge meshing and owner context.
     * @returns {number[]} Shared parameters including surface-deflection insertions.
     */
    static refineOwnerParameters(edge, curve, parameters, settings) {
        const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? [])
        const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
            ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
            : settings
        let refined = parameters.slice()
        for (const owner of owners) {
            const retained = NonperiodicConicPcurve.buildOwnerPcurve(
                owner.edge,
                curve,
                owner.surface,
                resolveFaceRepairSettings(owner, splitSettings)
            )
            if (!retained) {
                continue
            }
            const { pcurve } = retained
            refined = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(refined, curve, owner.surface, splitSettings, {
                initialNodeCount: parameters.length,
                evaluation: {
                    pcurve,
                    /**
                     * Evaluates UV.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} UV.
                     */
                    evaluateParameters: (parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                }
            })
        }
        return refined
    }

    /**
     * Validates the retained conical pcurve against its original nonperiodic 3D conic.
     * Edge validation preserves the error of a generated straight UV segment, including the
     * interior deviation of a spatial hyperbola or parabola relative to that interpolated trim.
     * @param {object} edge Owner-local STEP edge occurrence.
     * @param {object} surface Document-space cone.
     * @param {object} options Transfer and face precision.
     * @returns {number|null} Edge tolerance in document units when this pcurve is supported.
     */
    static resolveOwnerTolerance(edge, surface, options) {
        // Supplied STEP pcurves use their own retained validation and edge range alignment path.
        if (edge?.pcurve) {
            return null
        }
        const curve = AnalyticGeometry.describeCurve(edge?.curve)
        if (curve?.type !== 'hyperbola' && curve?.type !== 'parabola') {
            return null
        }
        const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
        const settings = { ...options, lengthUnitScale: scale }
        const retained = NonperiodicConicPcurve.buildOwnerPcurve(edge, curve, surface, settings)
        if (!retained) {
            return null
        }
        const pcurve = retained.pcurve.workingUnitPcurve ?? retained.pcurve
        const workingCurve = transferCurveGeometry(curve, scale)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain: retained.workingRange })
        // Topological tolerance reads every physical edge at least at linear tolerance.
        return tolerance === null ? null : Math.max(1e-7, tolerance) / scale
    }
}
