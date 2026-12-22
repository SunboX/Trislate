import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticCurveProjection } from '../../pcurves/analytic-pcurve-projection.mjs'
import { CylinderStoredPcurve } from '../../cylinder/stored-pcurve.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplinePcurveWalk } from '../projected-pcurves/projection-walk.mjs'
import { StoredPcurveGeometry } from '../../pcurves/stored/geometry.mjs'
import { StepEdgeParameters } from '../../../../brep/transfer/edge-parameter.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { ProjectedCurveOnSurface } from '../projected-pcurves/eligibility.mjs'
import { findClosestBsplineParameter } from '../segment-sampling.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { checkProjectedEndpointLine } from '../projected-pcurves/endpoints/line-check.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/retained-pcurve-evaluation.mjs'

/** Evaluates retained B-spline pcurves and their lifted surface derivatives. */
export class PcurveEvaluation {
    /**
     * Resolves one owner-local curve-on-surface evaluation helper when that face needs a stored pcurve analogue.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number, workingRepairPrecision?: number,
     *     vertexToleranceById?: Map<number, number>, linearDeflection?: number, angularDeflection?: number}} settings Meshing and transfer settings.
     * @param {function(): object} [resolveProjection] Returns the working wire's current endpoint hints when a new projection is needed.
     * @param {object|null} [projectionFields=null] Per-edge fields that extend `settings`: the evaluation behaves
     * exactly as if it received `{...settings,...projectionFields}`. Callers pass a small record instead of
     * that large copy; it is merged only into the settings copies the projection paths build anyway. The record
     * must not contain `lengthUnitScale`, `workingLengthScale`, `vertexToleranceById` or
     * `transferredPcurveContextInvalidated`, which are read from `settings` before any merge.
     * @returns {object|null} Owner-local evaluation helpers or `null` when the raw curve path is sufficient.
     * @internal
     */
    static resolveOwnerEvaluation(edge, curve, surface, settings, resolveProjection, projectionFields = null) {
        if (!surface) {
            return null
        }
        if (projectionFields !== null && (edge.composedCylinderPcurve || resolveProjection)) {
            // These paths read or extend the merged record itself, so they receive exactly that copy.
            settings = { ...settings, ...projectionFields }
            projectionFields = null
        }
        if (edge.composedCylinderPcurve) {
            const domain = PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
            const evaluation = CylinderStoredPcurve.resolveComposedPcurveEvaluation(edge, surface, settings, domain)
            if (evaluation) {
                return evaluation
            }
        }
        // The owner settings copy carries pcurve construction's endpoint tolerances for projection.
        // A stored PCURVE is replayed only on a B-spline support; buildStoredPcurveEvaluation
        // returns null for every other support before reading settings. The retained owner
        // pcurve reads only plain scalar flags that the copy shares with `settings`. Most owner
        // evaluations resolve there, so the large copy is made only when a consumer needs it.
        // Without a supplied PCURVE entity, buildStoredPcurveEvaluation and its line variant
        // return null after describePcurve2d(null) without reading settings, so the copy is
        // deferred to the projection branches below. They build the same keys in the same order,
        // and the retained owner pcurve leaves the edge tolerances and settings unchanged.
        // Merging `projectionFields` into the tolerance copy builds the same keys, in the same order and
        // with the same values, as copying the merged record first: object spread keeps the position of a
        // key `settings` already has and appends the others in their record order. The tolerances read only
        // `lengthUnitScale` and `vertexToleranceById`, and the retained owner pcurve only
        // `transferredPcurveContextInvalidated`, `lengthUnitScale` and `workingLengthScale`;
        // callers' projection fields never contain those keys, so `settings` supplies the merged values.
        let ownerSettings = null
        if (surface.type === 'bspline_surface' && edge?.pcurve?.curve != null) {
            ownerSettings = PcurveEvaluation.#withProjectionEndpointTolerances(edge, settings, projectionFields)
            // STEP transfer validates a supplied owner pcurve before topology repair can generate a
            // replacement. A successful endpoint-line probe must not overwrite that retained curve.
            const storedEvaluation = buildStoredPcurveEvaluation(edge, surface, ownerSettings)
            if (storedEvaluation) {
                return storedEvaluation
            }
        }
        const retained = RetainedOwnerPcurve.resolveOwnerPcurve(edge, ownerSettings ?? settings, surface)
        if (retained) {
            return ProjectedCurveOnSurface.buildEvaluationFromPcurve(retained, surface)
        }
        if (ownerSettings) {
            settings = resolveProjection ? { ...ownerSettings, ...resolveProjection() } : ownerSettings
        } else if (resolveProjection) {
            // One literal yields the object the tolerance copy followed by the projection copy
            // produced: the owner keys in their order, then the tolerances, then the endpoint
            // cache. The tolerances are still resolved before the wire's endpoint cache is read.
            settings = {
                ...settings,
                computedProjectionEndpointTolerances: PcurveEvaluation.#projectionEndpointTolerances(edge, settings),
                ...resolveProjection()
            }
        } else {
            settings = PcurveEvaluation.#withProjectionEndpointTolerances(edge, settings, projectionFields)
        }

        // Check for uneven B-spline parameterization before fitting a line or
        // approximating the pcurve. The check leaves the endpoint cache untouched.
        const computedProjected = AnalyticCurveProjection.build(
            curve,
            surface,
            PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings),
            settings
        )
        if (computedProjected) {
            return ProjectedCurveOnSurface.buildEvaluationFromPcurve(computedProjected, surface)
        }

        if (
            surface.type === 'bspline_surface' &&
            StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve) &&
            Number(settings?.modelPrecision) > 0
        ) {
            // Validate each supplied pcurve while reading its edge loop,
            // before shape processing. A rejected pcurve is regenerated with
            // the original transfer precision before rounding or automatic
            // face tolerance correction.
            settings = {
                ...settings,
                repairPrecision: settings.modelPrecision,
                workingRepairPrecision: settings.modelPrecision * (Number(settings.lengthUnitScale) || 1)
            }
        }

        // Compute a single projection before choosing a straight or curved pcurve.
        // Reuse the immutable result for the line probe and the final owner
        // evaluator to avoid repeating the same search for extrema.
        const projectedEvaluation =
            edge?.curveType === 'B_SPLINE_CURVE_WITH_KNOTS' &&
            curve?.type === 'bspline_curve' &&
            (surface.type === 'cylinder' || surface.type === 'bspline_surface')
                ? PcurveEvaluation.#resolveBsplineEvaluationFromOwnedOptions(
                      curve,
                      surface,
                      {
                          ...settings,
                          trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                      },
                      true
                  )
                : undefined
        // On a cylinder the approximation has already tested a line through four periodic
        // probes. If it recomputes the unwrapped samples, the cubic's endpoints can
        // lie on a different period. The solver never tests a new chord through those endpoints.
        if (surface.type === 'cylinder' && projectedEvaluation !== undefined) {
            return projectedEvaluation
        }
        if (
            (PcurveEvaluation.#isEndpointLinePcurve(projectedEvaluation?.pcurve) ||
                (projectedEvaluation && PcurveEvaluation.#hasRejectedEndpointChord(edge, curve, surface, settings, projectedEvaluation.pcurve))) &&
            !(typeof process !== 'undefined' && process.env.DEBUG_ENDPOINT_LINE_PCURVE === '1')
        ) {
            // Pcurve approximation runs line fitting once.
            // A line already holds the stored chord. A completed interpolation still
            // carries its rejected probes, which can settle the same chord test here.
            return projectedEvaluation
        }
        if (PcurveEvaluation.shouldUseEndpointLinePcurve(edge, curve, surface, settings, projectedEvaluation)) {
            return PcurveEvaluation.#buildEndpointLineCurveOnSurfaceEvaluation(edge, curve, surface, settings, projectedEvaluation)
        }

        if (projectedEvaluation !== undefined) {
            return projectedEvaluation
        }

        const evaluationOptions =
            surface.type === 'linear_extrusion'
                ? {
                      ...settings,
                      forceProjectedCurveOnSurface: true,
                      trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                  }
                : {
                      ...settings,
                      trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                  }

        return PcurveEvaluation.#resolveBsplineEvaluationFromOwnedOptions(curve, surface, evaluationOptions, false)
    }

    /**
     * Reports whether one B-spline edge should use the endpoint-line pcurve.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {{directTrimmedBsplineUseEndpointLinePcurve?: boolean, linearDeflection?: number}} settings Meshing settings.
     * @param {object|null|undefined} [projectedEvaluation] Projection already computed for this owner operation.
     * @returns {boolean} `true` when the stored pcurve is the direct endpoint line.
     */
    static shouldUseEndpointLinePcurve(edge, curve, surface, settings, projectedEvaluation = undefined) {
        // Only these two supports run the additional endpoint-line gate. A conical
        // pcurve has already gone through line fitting in its own slant coordinates.
        if (
            edge?.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' ||
            curve?.type !== 'bspline_curve' ||
            (surface?.type !== 'cylinder' && surface?.type !== 'bspline_surface')
        ) {
            return false
        }
        const projectionSettings = PcurveEvaluation.#withRepairProjectionPrecision(settings)
        if (surface.type === 'cylinder') {
            const projection =
                projectedEvaluation !== undefined
                    ? projectedEvaluation
                    : PcurveEvaluation.resolveBsplineEvaluation(curve, surface, {
                          ...projectionSettings,
                          trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                      })
            return PcurveEvaluation.#isEndpointLinePcurve(projection?.pcurve)
        }
        return PcurveEvaluation.#shouldUseBsplineEndpointLinePcurve(edge, curve, surface, projectionSettings, projectedEvaluation)
    }

    /**
     * Resolves the trimmed edge-parameter interval the algorithm uses for one stored curve-on-surface branch.
     *
     * The solver stores the face-local pcurve over the edge's retained parameter range, not necessarily
     * the full underlying 3D curve domain. Reusing that trimmed interval keeps reconstructed stored
     * pcurves aligned with seam-edge endpoints.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, stepEdgeParameterCache?: Map<string, number>}|null} [settings=null] STEP transfer settings.
     * @returns {number[]|null} Ascending trimmed edge parameter domain or `null`.
     * @internal
     */
    static resolveEdgeTrimmedDomain(edge, curve, settings = null) {
        if (!edge || curve?.type !== 'bspline_curve') {
            return null
        }

        const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
            return null
        }

        return [Math.min(startParameter, endParameter), Math.max(startParameter, endParameter)]
    }

    /**
     * Copies edge samples while preserving parameter-distinct coincident vertices.
     * Edge discretization adds both parameter endpoints even when topology repair has
     * merged their physical vertices; their pcurve locations may remain different.
     *
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object}[]} samples Ordered sampled edge samples.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object}[]} Independently owned sampled edge data.
     * @internal
     */
    static copyEdgeSamples(samples) {
        const copies = []

        for (const sample of samples ?? []) {
            const copy = {
                position: WorkingPoint.copy(sample.position, sample.position.slice()),
                uv: WorkingUv.clone(sample.uv)
            }
            // Optional fields are appended in the order the conditional spreads added them,
            // as ordinary data properties, without a temporary object per field.
            if (Number.isFinite(sample.parameter)) {
                copy.parameter = sample.parameter
            }
            if (sample.pcurve) {
                copy.pcurve = sample.pcurve
            }
            copies.push(copy)
        }

        return copies
    }

    /**
     * Resolves one ordered curve-on-surface evaluator for a supported B-spline edge.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, forceProjectedCurveOnSurface?: boolean}} [options={}] Evaluation options.
     * @param {boolean} [ownerProjection=false] Whether settings come from the current mesh owner's projection pass.
     * @returns {{evaluatePoint: (parameter: number) => number[], evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, evaluateUv: (parameter: number) => number[], resolveContinuityIntervals?: (startParameter: number, endParameter: number) => number[]}|null} Face-local curve-on-surface evaluation helpers.
     * @internal
     */
    static resolveBsplineEvaluation(curve, surface, options = {}, ownerProjection = false) {
        const projectionOptions = PcurveEvaluation.#withRepairProjectionPrecision(options)
        if (!ProjectedCurveOnSurface.shouldUseEvaluation(surface, projectionOptions)) {
            return null
        }

        return ProjectedCurveOnSurface.buildEvaluation(curve, surface, projectionOptions, ownerProjection)
    }

    /**
     * Resolves an ordered curve-on-surface evaluator from an options record the caller gives up.
     *
     * Equivalent to {@link PcurveEvaluation.resolveBsplineEvaluation}, except that the
     * topology-repair projection precision is written into `options` instead of into a second copy.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {object} options Newly created evaluation options that no other code references; mutated and
     * possibly retained by the returned evaluator.
     * @param {boolean} ownerProjection Whether settings come from the current mesh owner's projection pass.
     * @returns {object|null} Face-local curve-on-surface evaluation helpers, or `null` when the support uses the raw curve.
     * @private
     */
    static #resolveBsplineEvaluationFromOwnedOptions(curve, surface, options, ownerProjection) {
        const projectionOptions = PcurveEvaluation.#withRepairProjectionPrecision(options, true)
        if (!ProjectedCurveOnSurface.shouldUseEvaluation(surface, projectionOptions)) {
            return null
        }

        return ProjectedCurveOnSurface.buildEvaluation(curve, surface, projectionOptions, ownerProjection)
    }

    /**
     * Selects the precision observed by the generated-pcurve topology-repair pass.
     *
     * @param {{repairPrecision?: number, modelPrecision?: number}|null|undefined} settings Meshing or projection settings.
     * @returns {number} Positive topology-repair projection precision.
     * @internal
     */
    static resolveRepairProjectionPrecision(settings) {
        const repairPrecision = Number(settings?.repairPrecision)
        if (Number.isFinite(repairPrecision) && repairPrecision > 0) {
            return repairPrecision
        }

        const modelPrecision = Number(settings?.modelPrecision)
        return Number.isFinite(modelPrecision) && modelPrecision > 0 ? modelPrecision : 1e-7
    }

    /**
     * Reports whether the generic donor-edge sampler should use the face-local curve-on-surface evaluator.
     *
     * The tessellator refines edges with aligned parameters against each non-planar stored
     * pcurve after the shared 3D base chain is built. Keeping cylinders, B-spline faces, and the other
     * supported non-planar carriers on the face-local evaluator preserves those per-face retained
     * points instead of reusing the raw topological edge polyline unchanged.
     *
     * @param {object|null} surface Hosting surface descriptor.
     * @returns {boolean} `true` when the generic donor-edge sampler should evaluate the face-local curve.
     * @internal
     */
    static shouldUseGenericBsplineEvaluation(surface) {
        return ProjectedCurveOnSurface.shouldUseEvaluation(surface)
    }

    /**
     * Resolves the curve parameter nearest one topological edge endpoint and snaps true curve-endpoint hits to the domain boundary.
     *
     * Initialize the edge curve adaptor with the retained STEP projection
     * interval. Projection already applies the linear tolerance in working units and
     * an additional source-unit endpoint snap would discard valid trim parameters.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Topological edge endpoint.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, stepEdgeParameterCache?: Map<string, number>}|null} [settings=null] STEP transfer settings.
     * @returns {number} Ordered endpoint curve parameter.
     */
    static resolveCurveEndpointParameter(curve, point, settings = null) {
        const transferredParameter = settings ? StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings) : null
        // The tessellator keeps the transfer interval. Projection
        // already applies linear tolerance in working units; a second document-unit
        // endpoint snap would discard a valid parameter and move every walk sample.
        return Number.isFinite(transferredParameter) ? transferredParameter : findClosestBsplineParameter(curve, point)
    }

    /**
     * Checks whether this owner's fresh cubic fit already rejected exactly the chord tested by line fitting.
     * @param {object} edge Oriented edge with an optional transferred range in increasing curve order.
     * @param {object} curve Original B-spline before the projection adaptor trimmed its interval.
     * @param {object} surface B-spline support whose own STEP working scale was used for the chord.
     * @param {{modelPrecision?: number, repairPrecision?: number, lengthUnitScale?: number, surfaceProjectionResult?: object,
     *     debugNewton?: boolean, onNewtonTrace?: Function, onProjectionResult?: Function}} settings Projection settings and observers.
     * @param {object} pcurve Newly projected owner pcurve.
     * @returns {boolean} Whether repeating the endpoint-line gate would necessarily reject the same chord.
     */
    static #hasRejectedEndpointChord(edge, curve, surface, settings, pcurve) {
        if (
            !StepMeshingScope.getUnobservedGeometryState(curve) ||
            !StepMeshingScope.getUnobservedGeometryState(surface) ||
            surface.uPeriodic ||
            surface.vPeriodic ||
            curve.periodic ||
            curve.parameterPeriodic ||
            pcurve?.degree !== 3 ||
            !pcurve.endpointLineProjectionState?.probes ||
            settings.surfaceProjectionResult ||
            settings.debugNewton ||
            settings.onNewtonTrace ||
            settings.onProjectionResult ||
            (settings.repairPrecision != null && !(Number.isFinite(settings.repairPrecision) && settings.repairPrecision > 0))
        ) {
            return false
        }
        // The fit carries line fitting's rejected probes. Without period correction the
        // owner gate tests those exact UVs at the same positive repair precision.
        // The original 3D samples come from the unclamped basis curve.
        // With identical limits its trim only changes traversal, which the chord
        // check reverses back to increasing curve order. Reproject missing ranges
        // with the owner's repair precision before comparing both limits exactly.
        const ownerSettings = PcurveEvaluation.#withRepairProjectionPrecision(settings)
        const range = PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, ownerSettings)
        return range !== null && Object.is(range[0], pcurve.domain[0]) && Object.is(range[1], pcurve.domain[1])
    }

    /**
     * Identifies the two stored representations produced by pcurve construction's successful line fitting.
     *
     * @param {object|null|undefined} pcurve Projected pcurve descriptor.
     * @returns {boolean} Whether the projector stored a line or its non-unit-speed B-spline representation.
     * @private
     */
    static #isEndpointLinePcurve(pcurve) {
        return pcurve?.type === 'line' || (pcurve?.type === 'bspline_curve' && pcurve.degree === 1)
    }

    /**
     * Reports whether one B-spline edge should use the endpoint-line pcurve.
     *
     * Curve projection onto a surface tests the projected endpoint chord on every B-spline
     * surface, including partial trims. Its geometric projection check selects a straight pcurve;
     * neither the STEP entity representation nor meshing deflection changes that decision.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object|null} surface Hosting surface descriptor.
     * @param {{directTrimmedBsplineUseEndpointLinePcurve?: boolean, linearDeflection?: number}} settings Meshing settings.
     * @param {object|null|undefined} retainedProjection Projection already computed for this owner operation.
     * @returns {boolean} `true` when the stored pcurve is the direct endpoint line.
     * @private
     */
    static #shouldUseBsplineEndpointLinePcurve(edge, curve, surface, settings, retainedProjection) {
        const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        const projectedEvaluation =
            retainedProjection !== undefined
                ? retainedProjection
                : PcurveEvaluation.resolveBsplineEvaluation(curve, surface, {
                      ...settings,
                      trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                  })
        const projectedStartUv = projectedEvaluation?.evaluateUv?.(startParameter) ?? AnalyticGeometry.projectToSurface(surface, edge.start)
        const projectedEndUv = projectedEvaluation?.evaluateUv?.(endParameter) ?? AnalyticGeometry.projectToSurface(surface, edge.end)
        const [startUv, endUv] = PcurveEvaluation.#resolveEndpointLineProjectionUvs(
            projectedEvaluation,
            surface,
            startParameter,
            endParameter,
            projectedStartUv,
            projectedEndUv
        )
        if (startUv.some((value) => !Number.isFinite(value)) || endUv.some((value) => !Number.isFinite(value))) {
            return false
        }

        const lineCheck = PcurveEvaluation.#evaluateEndpointLinePcurveCheck(edge, curve, surface, startUv, endUv, settings)
        const projectionTolerance = Math.max(PcurveEvaluation.resolveRepairProjectionPrecision(settings), 1e-12)
        const parameterSpan = Math.abs(endParameter - startParameter)
        const uvChordLength = Math.hypot(endUv[0] - startUv[0], endUv[1] - startUv[1])
        const parameterResolution = 1e-9
        if (typeof process !== 'undefined' && process?.env?.DEBUG_ENDPOINT_LINE_PCURVE === '1') {
            console.log(
                '[endpoint-line-pcurve-debug]',
                JSON.stringify({
                    edgeId: edge?.id ?? null,
                    startUv,
                    endUv,
                    isRegular: lineCheck.isRegular,
                    maximumDeviation: lineCheck.maximumPointDeviation,
                    maximumNormalLineDistance: lineCheck.maximumNormalLineDistance,
                    projectionTolerance,
                    parameterSpan,
                    uvChordLength,
                    pcurveKind: Math.abs(uvChordLength - parameterSpan) <= parameterResolution ? 'line' : 'bspline_curve',
                    modelPrecision: Number(settings?.modelPrecision) || null,
                    edgeTolerance: Number(settings?.edgeToleranceById?.get?.(edge?.id)) || null,
                    ownerTypes: [...(settings?.edgeOwnerSurfaceTypes?.get?.(edge?.id) ?? [])],
                    surfaceRows: surface?.controlPoints?.length ?? null,
                    surfaceColumns: surface?.controlPoints?.[0]?.length ?? null
                })
            )
        }
        // A successful line fitting check always stores the projected endpoint chord. The solver chooses a
        // normalized 2D line only for matching parameter lengths; otherwise it stores those same
        // endpoint projections in a degree-one 2D B-spline curve.
        return lineCheck.accepted
    }

    /**
     * Checks a projected endpoint chord using curve endpoint parameters.
     *
     * Sample the 3D curve uniformly and evaluate the surface at linearly
     * interpolated UV coordinates. On a C1 surface, each sample must lie on
     * the surface normal within the projection tolerance. The fit then
     * returns a 2D line only when the UV chord length also matches the source parameter span within
     * parameter tolerance; callers replay that separate representation check. Normal separation is
     * deliberately ignored here because the subsequent same-parameter repair accounts for that offset.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Hosting direct B-spline surface descriptor.
     * @param {number[]} startUv Projected edge-start UV.
     * @param {number[]} endUv Projected edge-end UV.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}|null} [settings=null] STEP transfer settings.
     * @returns {{accepted: boolean, isRegular: boolean, maximumNormalLineDistance: number, maximumPointDeviation: number}} Chord check.
     * @private
     */
    static #evaluateEndpointLinePcurveCheck(edge, curve, surface, startUv, endUv, settings = null) {
        const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        return checkProjectedEndpointLine(
            curve,
            surface,
            startUv,
            endUv,
            startParameter,
            endParameter,
            PcurveEvaluation.#withRepairProjectionPrecision(settings)
        )
    }

    /**
     * Builds an evaluator for the straight endpoint pcurve stored on direct B-spline classifier edges.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Hosting direct B-spline surface descriptor.
     * @param {object} settings Pcurve projection settings.
     * @param {object|null|undefined} retainedProjection Projection already computed for this owner operation.
     * @returns {{pcurve: object, evaluatePoint: (parameter: number) => number[], evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, evaluateUv: (parameter: number) => number[], resolveContinuityIntervals: (startParameter: number, endParameter: number) => number[]}|null} Endpoint-line evaluator.
     * @private
     */
    static #buildEndpointLineCurveOnSurfaceEvaluation(edge, curve, surface, settings, retainedProjection) {
        // Store the endpoint chord over the transferred edge interval.
        // Use the same transfer projector as the edge tessellator: a fresh closest-point
        // solve can move the chord's knot interval while keeping its endpoint poles fixed.
        const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        const projectedEvaluation =
            retainedProjection !== undefined
                ? retainedProjection
                : PcurveEvaluation.resolveBsplineEvaluation(curve, surface, {
                      ...settings,
                      trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
                  })
        if (PcurveEvaluation.#isEndpointLinePcurve(projectedEvaluation?.pcurve)) {
            // A line fit with non-unit parameter speed yields a degree-one spline.
            // It is already the stored representation: rebuilding its poles
            // from public UVs discards the exact working-unit coefficients.
            return projectedEvaluation
        }
        const projectedStartUv = projectedEvaluation?.evaluateUv?.(startParameter) ?? AnalyticGeometry.projectToSurface(surface, edge.start)
        const projectedEndUv = projectedEvaluation?.evaluateUv?.(endParameter) ?? AnalyticGeometry.projectToSurface(surface, edge.end)
        const [startUv, endUv] = PcurveEvaluation.#resolveEndpointLineProjectionUvs(
            projectedEvaluation,
            surface,
            startParameter,
            endParameter,
            projectedStartUv,
            projectedEndUv
        )
        const firstParameter = Math.min(startParameter, endParameter)
        const lastParameter = Math.max(startParameter, endParameter)
        const firstUv = startParameter <= endParameter ? startUv : endUv
        const lastUv = startParameter <= endParameter ? endUv : startUv
        if (
            !Number.isFinite(startParameter) ||
            !Number.isFinite(endParameter) ||
            Math.abs(endParameter - startParameter) <= 1e-12 ||
            startUv.some((value) => !Number.isFinite(value)) ||
            endUv.some((value) => !Number.isFinite(value))
        ) {
            return null
        }

        const pcurve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [firstUv, lastUv].map((uv) => [uv[0], uv[1], 0]),
            knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
            weights: null,
            domain: [firstParameter, lastParameter]
        }
        // Store a straight B-spline in increasing parameter order, independently of edge
        // orientation. Interpolating backwards from the topological start changes
        // its endpoint residual and therefore the subsequent wire gap repair bend.
        const { evaluateUv } = buildRetainedPcurveEvaluation(pcurve)
        const endpointLineState = projectedEvaluation?.pcurve?.endpointLineProjectionState
        if (endpointLineState) {
            // Whether the stored pcurve is a normalized line or a straight spline, update
            // the inter-edge projection cache from the raw line fit probes.
            Object.defineProperty(pcurve, 'endpointLineProjectionState', {
                configurable: true,
                value: endpointLineState
            })
        }

        return {
            pcurve,
            /**
             * Evaluates point.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return AnalyticGeometry.evaluateSurface(surface, evaluateUv(parameter)).position
            },
            /**
             * Evaluates derivative state.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
             */
            evaluateDerivativeState(parameter) {
                const step = Math.max(Math.abs(endParameter - startParameter) * 1e-5, 1e-9)
                const lowerParameter = Math.max(Math.min(startParameter, endParameter), parameter - step)
                const upperParameter = Math.min(Math.max(startParameter, endParameter), parameter + step)
                const lowerPoint = AnalyticGeometry.evaluateSurface(surface, evaluateUv(lowerParameter)).position
                const point = AnalyticGeometry.evaluateSurface(surface, evaluateUv(parameter)).position
                const upperPoint = AnalyticGeometry.evaluateSurface(surface, evaluateUv(upperParameter)).position
                const parameterSpan = Math.max(upperParameter - lowerParameter, 1e-12)
                return {
                    point,
                    tangent: [
                        (upperPoint[0] - lowerPoint[0]) / parameterSpan,
                        (upperPoint[1] - lowerPoint[1]) / parameterSpan,
                        (upperPoint[2] - lowerPoint[2]) / parameterSpan
                    ],
                    secondDerivative: [0, 0, 0]
                }
            },
            evaluateUv,
            /**
             * Resolves continuity intervals.
             * @param {number} firstParameter First parameter used by the operation.
             * @param {number} lastParameter Last parameter used by the operation.
             * @returns {number[]} Continuity intervals.
             */
            resolveContinuityIntervals(firstParameter, lastParameter) {
                return [Math.min(firstParameter, lastParameter), Math.max(firstParameter, lastParameter)]
            }
        }
    }

    /**
     * Resolves endpoint-line UVs after the four-probe periodic correction.
     *
     * @param {object|null} projectedEvaluation Projected curve-on-surface evaluation.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number} startParameter Edge-start curve parameter.
     * @param {number} endParameter Edge-end curve parameter.
     * @param {number[]} projectedStartUv Uncorrected edge-start UV.
     * @param {number[]} projectedEndUv Uncorrected edge-end UV.
     * @returns {number[][]} Corrected UVs in edge-start/end order.
     * @private
     */
    static #resolveEndpointLineProjectionUvs(
        projectedEvaluation,
        surface,
        startParameter,
        endParameter,
        projectedStartUv,
        projectedEndUv
    ) {
        const corrected = BsplinePcurveWalk.resolveProjectedBsplineSurfaceEndpointLineUvs(projectedEvaluation?.pcurve, surface)
        if (!corrected) {
            return [projectedStartUv, projectedEndUv]
        }
        return startParameter <= endParameter ? corrected : [corrected[1], corrected[0]]
    }

    /**
     * Copies the owner's meshing settings and the tolerances used to snap
     * projected pcurve endpoints. Each tolerance is the largest vertex tolerance
     * known for that curve endpoint in working units, floored at linear tolerance.
     *
     * @param {object} edge Rail edge descriptor with vertex ids and optional per-endpoint tolerances.
     * @param {{lengthUnitScale?: number, vertexToleranceById?: Map<*, number>}} settings Owner meshing settings; not mutated.
     * @param {object|null} [projectionFields=null] Per-edge fields merged after `settings` and before the tolerances;
     * they must not contain `lengthUnitScale` or `vertexToleranceById`.
     * @returns {object} New settings object with `computedProjectionEndpointTolerances` in curve order.
     * @private
     */
    static #withProjectionEndpointTolerances(edge, settings, projectionFields = null) {
        if (projectionFields === null) {
            return {
                ...settings,
                computedProjectionEndpointTolerances: PcurveEvaluation.#projectionEndpointTolerances(edge, settings)
            }
        }
        return {
            ...settings,
            ...projectionFields,
            computedProjectionEndpointTolerances: PcurveEvaluation.#projectionEndpointTolerances(edge, settings)
        }
    }

    /**
     * Resolves the snapping tolerance of each projected pcurve endpoint.
     * Use the largest known vertex tolerance for that endpoint in working
     * units, floored at linear tolerance.
     *
     * @param {object} edge Rail edge descriptor with vertex ids and optional per-endpoint tolerances.
     * @param {{lengthUnitScale?: number, vertexToleranceById?: Map<*, number>}} settings Owner meshing settings; not mutated.
     * @returns {number[]} New two-entry tolerance array in curve order.
     * @private
     */
    static #projectionEndpointTolerances(edge, settings) {
        const scale = Number(settings.lengthUnitScale) || 1
        const vertexIds =
            edge.curveMatchesEdgeOrientation === false ? [edge.endVertexId, edge.startVertexId] : [edge.startVertexId, edge.endVertexId]
        return vertexIds.map((id, endpoint) => {
            const sourceEndpoint = edge.curveMatchesEdgeOrientation === false ? 1 - endpoint : endpoint
            return Math.max(
                1e-7,
                Math.max(
                    settings.vertexToleranceById?.get(id) ?? 0,
                    edge.vertexTolerances?.[sourceEndpoint] ?? 0,
                    edge.transferredVertexTolerances?.[sourceEndpoint] ?? 0
                ) * scale
            )
        })
    }

    /**
     * Substitutes shape-process precision for generated pcurve projection without changing transfer precision.
     *
     * @param {object|null|undefined} settings Meshing or projection settings.
     * @param {boolean} [owned=false] Whether `settings` is a newly created record that no other code references.
     * An owned record receives the precision keys in place; a new key is appended and an existing key keeps its
     * position, exactly as in the copy made for a shared record.
     * @returns {object} Projection settings carrying the topology-repair precision as `modelPrecision`: `settings` itself
     * when it already carries them or is owned, otherwise a new copy.
     * @private
     */
    static #withRepairProjectionPrecision(settings, owned = false) {
        const projectionPrecision = PcurveEvaluation.resolveRepairProjectionPrecision(settings)
        const workingScale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        // Shape processing serializes this value in transferred coordinates. Keep that stored scalar:
        // dividing it into document units and multiplying back can move an extremum seed by one ULP.
        const workingModelPrecision = Number.isFinite(Number(settings?.repairPrecision))
            ? Number(settings?.workingRepairPrecision) || Number((projectionPrecision * workingScale).toPrecision(6))
            : null
        if (settings?.modelPrecision === projectionPrecision && workingModelPrecision === null) {
            return settings ?? { modelPrecision: projectionPrecision }
        }
        if (owned && settings) {
            settings.modelPrecision = projectionPrecision
            if (workingModelPrecision !== null) {
                settings.workingModelPrecision = workingModelPrecision
            }
            return settings
        }

        return {
            ...(settings ?? {}),
            modelPrecision: projectionPrecision,
            ...(workingModelPrecision !== null ? { workingModelPrecision } : {})
        }
    }
}
