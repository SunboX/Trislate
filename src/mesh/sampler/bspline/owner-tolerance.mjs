import { BsplineWireShifts } from './wires/shifts.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { WorkingTangentialCurve } from './rails/working-tangential-curve-evaluation.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { PcurveEvaluation } from './rails/curve-on-surface-evaluation.mjs'
import {
    AnalyticPcurveProjection,
    resolvePeriodicAnalyticEdgeDomain
} from '../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { BsplineRailSampling } from './rails/sampling-core.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/curve-parameters.mjs'
import { buildStoredPcurveEvaluation } from '../pcurves/stored/boundary.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'
import { ParameterMeasurements } from '../pcurves/shared-parameter-measurements.mjs'
import { transferBsplineFaceWires } from '../../../brep/topology/wires/bspline-wire-transfer.mjs'
import { resolveBsplineSurfaceClosure } from '../../../brep/surfaces/bspline/domain/surface-closure.mjs'
import {
    resolveStoredPcurveEndpointUvs
} from './rails/index.mjs'

/** Resolves working tolerance for a B-spline edge from its owner face. */
export class BsplineOwnerTolerance {
    static #ownerPcurves = new WeakMap()

    /**
     * Measures a retained B-spline-owner pcurve on the transferred geometry.
     *
     * Curve projection onto a surface retains its generated line or interpolated pcurve.
     * Edge validation measures that curve through the adaptors' polynomial caches,
     * rather than projecting fresh points in source units. The resulting edge
     * tolerance also widens planar co-owners' 3D bounding box and changes relative deflection.
     * @param {object} edge Owner-local topological edge.
     * @param {object} surface B-spline support in source coordinates.
     * @param {object} options STEP transfer precision and working-unit context.
     * @returns {number|null} Tolerance in source units, or null for an unsupported pcurve kind.
     */
    static resolve(edge, surface, options) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve)
        if (surface?.type !== 'bspline_surface' || !['bspline_curve', 'line', 'circle', 'ellipse'].includes(curve?.type)) {
            return null
        }
        const scale = Number(options?.workingLengthScale ?? options?.lengthUnitScale ?? 1)
        if (!(scale > 0)) {
            return null
        }
        // Bounding-box callers carry the conversion as workingLengthScale.
        // STEP edge transfer must project vertices in those same units before linear tolerance
        // decides whether to retain the natural knot endpoint.
        const domain = BsplineOwnerTolerance.#resolveOwnerCurveDomain(edge, curve, { ...options, lengthUnitScale: scale })
        const settings = {
            ...options,
            lengthUnitScale: scale,
            trimmedDomain: domain,
            modelPrecision: options?.repairPrecision ?? options?.modelPrecision
        }
        return withBsplineSurfaceEvaluationContext(surface, () => {
            const retained = BsplineOwnerTolerance.#resolveTransferredOwnerPcurve(edge, surface, options, scale)
            const pcurve = retained ?? BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, curve, surface, settings)
            if (!['bspline_curve', 'line'].includes(pcurve?.type)) {
                return null
            }
            // Away from unit scale the support below is new in every call, so its adaptor starts without spans, like the
            // one of a wire replay. At unit scale the projection above may have moved the spans of the shared adaptor.
            const measurements =
                scale !== 1 && curve.type === 'bspline_curve' && !curve.workingUnitCurve && domain
                    ? ParameterMeasurements.of(curve, surface)
                    : null
            const known = measurements && ParameterMeasurements.find(measurements, surface, pcurve, domain, scale)
            if (known) {
                return known.tolerance === null ? null : known.tolerance / scale
            }
            const workingCurve = BsplineOwnerTolerance.#buildOwnerWorkingCurve(curve, scale)
            const workingSurface =
                scale === 1
                    ? surface
                    : {
                          ...surface,
                          controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                      }
            return withBsplineSurfaceEvaluationContext(workingSurface, () => {
                const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, pcurve, { domain })
                if (measurements) {
                    ParameterMeasurements.retain(measurements, surface, pcurve, domain, scale, tolerance)
                }
                if (globalThis.process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(edge.id)) {
                    console.error(
                        'DEBUG_BSPLINE_OWNER_TOLERANCE',
                        JSON.stringify({
                            edgeId: edge.id,
                            faceId: options.owningFace?.id,
                            domain,
                            scale,
                            pcurve,
                            tolerance,
                            modelPrecision: options.modelPrecision,
                            repairPrecision: options.repairPrecision,
                            workingRepairPrecision: options.workingRepairPrecision
                        })
                    )
                }
                return tolerance === null ? null : tolerance / scale
            })
        })
    }

    /**
     * Retains the face projector's endpoint cache and serialized repair precision before validation.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} options Optional overrides for this operation with `modelPrecision`, `repairPrecision`, `owningFace`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {unknown} Value produced by the current transferred owner pcurve.
     */
    static #resolveTransferredOwnerPcurve(edge, surface, options, scale) {
        const face = options?.owningFace
        if (!face?.bounds) {
            return null
        }
        let contexts = BsplineOwnerTolerance.#ownerPcurves.get(face)
        if (!contexts) {
            contexts = new Map()
            BsplineOwnerTolerance.#ownerPcurves.set(face, contexts)
        }
        const key = `${scale}|${options.modelPrecision}|${options.repairPrecision}|${options.workingRepairPrecision}`
        if (!contexts.has(key)) {
            contexts.set(key, {
                pcurves: new Map(),
                settings: { ...options, lengthUnitScale: scale, edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs([face]) }
            })
        }
        const context = contexts.get(key)
        if (!context.pcurves.has(edge)) {
            // Resolve the transfer-order predecessor chain without building
            // unrelated later pcurves merely to measure this owner's tolerance.
            const projection = {
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, context.settings, surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, context.settings, surface)
            }
            const pcurve = BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, AnalyticGeometry.describeCurve(edge.curve), surface, { ...context.settings, ...projection })
            context.pcurves.set(edge, pcurve)
            const endpoints = resolveStoredPcurveEndpointUvs(pcurve)
            if (endpoints) {
                BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, context.settings, endpoints, surface)
            }
        }
        const precision = Math.max(Number(options.repairPrecision ?? options.modelPrecision) || 0, 1e-7 / scale)
        context.hasClosedAxis ??= [0, 1].some((axis) => resolveBsplineSurfaceClosure(surface, axis, precision, 1e-7 / scale).closed)
        if (context.hasClosedAxis) {
            if (!context.shiftedPcurves) {
                context.shiftedPcurves = BsplineOwnerTolerance.#resolveShiftedOwnerPcurves(face, surface, context)
            }
            return context.shiftedPcurves.get(edge) ?? context.pcurves.get(edge)
        }
        return context.pcurves.get(edge)
    }

    /**
     * Retains periodic wire shift correction's whole-wire pcurve translations before shared parameterization validation.
     * Spatially closed supports can remain nonperiodic; extrapolating an unshifted
     * pcurve there measures a different geometric continuation and inflates tolerance.
     * @param {object} face Source owner face.
     * @param {object} surface Source support.
     * @param {{pcurves:Map<object,object>,settings:object}} context Face projector context.
     * @returns {Map<object,object>} Translated stored pcurves in source edge order.
     * @private
     */
    static #resolveShiftedOwnerPcurves(face, surface, context) {
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                if (curve?.type !== 'bspline_curve' || context.pcurves.has(edge)) {
                    continue
                }
                const settings = {
                    ...context.settings,
                    endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, context.settings, surface),
                    reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, context.settings, surface)
                }
                const pcurve = BsplineOwnerTolerance.#selectValidatedOwnerPcurve(edge, curve, surface, settings)
                context.pcurves.set(edge, pcurve)
                const endpoints = resolveStoredPcurveEndpointUvs(pcurve)
                if (endpoints) {
                    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, context.settings, endpoints, surface)
                }
            }
        }
        const result = new Map()
        const wires = transferBsplineFaceWires(face, surface, context.settings, { retainedPcurves: context.pcurves })
        for (const [index, wire] of (wires ?? []).entries()) {
            const reverseWire = (face.sameSense !== false) !== (face.bounds[index].sameSense !== false)
            const shifted = BsplineWireShifts.fix(wire.edges, wire.chains, surface, context.settings, reverseWire)
            wire.edges.forEach((edge, edgeIndex) => result.set(edge, shifted[edgeIndex][0].pcurve))
        }
        return result
    }

    /**
     * Applies pcurve validation's replacement trial after successful same-range transfer.
     * Shape processor tries missing pcurve construction when the stored curve's tolerance
     * exceeds min(1, 2 * read precision), then keeps the curve with lower tolerance.
     * @param {object} edge Owner-local edge, optionally carrying a supplied pcurve.
     * @param {object} curve Source 3D spline or analytic curve.
     * @param {object} surface Source B-spline support.
     * @param {object} settings Transfer precision, working scale and projector context.
     * @returns {object|null} Retained supplied or generated pcurve.
     */
    static #selectValidatedOwnerPcurve(edge, curve, surface, settings) {
        const original = BsplineOwnerTolerance.#resolveOwnerPcurve(edge, curve, surface, settings)
        if (!original || !edge.pcurve || !buildStoredPcurveEvaluation(edge, surface, settings)) {
            return original
        }
        const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
        const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7 / scale
        const domain = BsplineOwnerTolerance.#resolveOwnerCurveDomain(edge, curve, { ...settings, lengthUnitScale: scale })
        const workingCurve = BsplineOwnerTolerance.#buildOwnerWorkingCurve(curve, scale)
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        return withBsplineSurfaceEvaluationContext(workingSurface, () => {
            const originalTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, original, { domain })
            if (originalTolerance === null || originalTolerance <= Math.min(1, 2 * precision * scale)) {
                return original
            }
            // Pcurve validation runs before face repair's precision correction and uses
            // read precision directly, without its later six-digit serialization.
            const replacement = BsplineOwnerTolerance.#resolveOwnerPcurve({ ...edge, pcurve: null }, curve, surface, {
                ...settings,
                lengthUnitScale: scale,
                repairPrecision: precision,
                workingRepairPrecision: precision * scale
            })
            if (!replacement) {
                return original
            }
            const replacementTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, replacement, { domain })
            return replacementTolerance !== null && replacementTolerance < originalTolerance ? replacement : original
        })
    }

    /**
     * Resolves the retained pcurve through the existing spline or analytic transfer path.
     * @param {object} edge Owner-local edge occurrence.
     * @param {object} curve Source 3D curve.
     * @param {object} surface B-spline owner support.
     * @param {object} settings Projection precision and endpoint-cache context.
     * @returns {object|null} Retained line or B-spline pcurve.
     */
    static #resolveOwnerPcurve(edge, curve, surface, settings) {
        if (curve.type === 'bspline_curve') {
            return PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)?.pcurve ?? null
        }
        return AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
            edge, surface, settings, [edge.start, edge.end], settings
        )[0]?.pcurve ?? null
    }

    /**
     * Resolves the trimmed basis interval, retaining working-length line parameters.
     * @param {object} edge Owner-local edge occurrence.
     * @param {object} curve Source 3D curve.
     * @param {object} settings Working-unit and transferred edge-range context.
     * @returns {number[]|null} The solver basis interval.
     */
    static #resolveOwnerCurveDomain(edge, curve, settings) {
        if (curve.type === 'line') {
            return AnalyticPcurveProjection.resolveLineEdgeDomain(edge, curve, settings)
        }
        if (curve.type === 'circle' || curve.type === 'ellipse') {
            return resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        }
        return resolveTrimmedCurveParameterRange(edge, curve, settings)
    }

    /**
     * Builds the same transferred 3D curve used while generating its retained pcurve.
     * @param {object} curve Source 3D curve.
     * @param {number} scale Source-to-working unit conversion.
     * @returns {object} Working-unit curve.
     */
    static #buildOwnerWorkingCurve(curve, scale) {
        return curve.type === 'bspline_curve'
            ? WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    }
}
