import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { TorusBsplineOwners } from '../../torus/trimmed-faces/periodic-latitude-band.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { BsplineSampleParameters } from '../sample-parameters.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfaceProjection } from '../../../../brep/surfaces/bspline/projection/surface-projection.mjs'
import { WorkingTangentialCurve } from './working-tangential-curve.mjs'
import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { RailCurveDerivatives } from './curve-derivative-state.mjs'
import { TangentialDeflection } from './tangential-deflection.mjs'
import { PcurveEvaluation } from './curve-on-surface-evaluation.mjs'
import { projectBsplineEdgePcurve } from './rail-pcurves.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../sampling/edge-settings.mjs'
import { resolveFaceRepairSettings, orderMeshingPcurveOwners } from '../../wires/shape-tolerances.mjs'

/**
 * Retains the stored pcurve evaluator for B-spline edge polygons.
 *
 * Evaluate the pcurve adaptor at the shared
 * polygon parameter. A nearly isoparametric pcurve must keep its own endpoint
 * projections and parameter domain; inferring another line from independently
 * inverted 3D endpoints changes both the classifier range and interior grid.
 * Projection and line fitting representation selection happen before sampling.
 *
 * @param {object} edge Rail edge descriptor.
 * @param {object} curve B-spline curve descriptor.
 * @param {object} surface Hosting surface descriptor.
 * @param {number[]} parameters Retained polygon parameters.
 * @param {{pcurve?: object, evaluateUv?: Function}|null} [evaluation=null] Stored pcurve evaluator.
 * @returns {(((parameter: number) => number[]) & {preservesProjectionResiduals?: boolean})|null} Retained evaluator or null when unavailable.
 */
export function resolveBsplineSurfaceIsoEdgeUvResolver(edge, curve, surface, parameters, evaluation = null) {
    if (surface?.type !== 'bspline_surface' || !evaluation?.pcurve || typeof evaluation.evaluateUv !== 'function') {
        return null
    }
    /**
     * Computes resolver for curve on surface iso projection.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    const resolver = (parameter) => evaluation.evaluateUv(parameter)
    resolver.preservesProjectionResiduals = true
    return resolver
}

/** Discretizes lifted curves in their retained traversal and parameter order. */
export class PcurveRailSampling {
    static #discretizations = new WeakMap()

    /**
     * Starts a fresh curve tessellation pass after topology repair has published the healed pcurves.
     * Each revision owns its evaluations and ends any reuse of the previous polygon.
     * @param {WeakMap<object, object>} evaluations Retained pcurve evaluators keyed by edge occurrence.
     * @param {object|null} surface Surface of the private wire producer, or null to invalidate its pass.
     * @returns {void}
     */
    static beginOwnerSampling(evaluations, surface) {
        const input = surface && StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (input && StepMeshingScope.hasUnobservedMeshingInput()) {
            PcurveRailSampling.#discretizations.set(evaluations, { input, polygons: new WeakMap() })
        } else {
            PcurveRailSampling.#discretizations.delete(evaluations)
        }
    }

    /**
     * Looks up the edge's previous owner pass, or records the exact inputs of a new pass.
     * Curve tessellation setup visits the pcurves of one shared mesh edge in order.
     * Only the private topology repair revision has immutable raw curves and no user evaluators.
     * A single owner has no second occurrence with which to share the result. The
     * parameter order is canonical here because subdivision proceeds in increasing parameter order.
     * @param {WeakMap<object, object>|undefined} evaluations Healed 2D curve evaluators, if available.
     * @param {object} curve Transferred 3D basis of the edge.
     * @param {{surface: object, evaluation: object|null, retained?: boolean}[]} owners Ordered pcurve inputs.
     * @param {number[]} parameters Full polygon in increasing order, including any previous splits.
     * @param {number} count Frozen 3D node count that limits each owner's pass.
     * @param {{linearDeflection: number, minimumCurveLength?: number, lengthUnitScale?: number, workingLengthScale?: number,
     *     workingLinearDeflection?: number, workingDeflectionSource?: number, workingMinimumCurveLength?: number,
     *     workingMinimumCurveLengthSource?: number}} budget All inputs to curve tessellation's two squared thresholds.
     * @returns {{result: number[]|null}|null} Private record to complete, a previous result to copy, or null for an independent walk.
     */
    static #ownerPolygon(evaluations, curve, owners, parameters, count, budget) {
        const pass = PcurveRailSampling.#discretizations.get(evaluations)
        if (!pass || !StepMeshingScope.isPrivateStepGeometryInputActive(pass.input, true) || owners.length < 2) {
            return null
        }
        for (const owner of owners) {
            if (!owner.retained || owner.surface.type !== 'bspline_surface' || !StepMeshingScope.hasPrivateStepGeometryInput(owner.surface)) {
                return null
            }
        }
        const previous = pass.polygons.get(curve)
        if (
            previous?.result &&
            previous.count === count &&
            previous.owners.length === owners.length &&
            previous.parameters.length === parameters.length &&
            previous.linear === budget.linearDeflection &&
            previous.minimum === budget.minimumCurveLength &&
            previous.scale === budget.lengthUnitScale &&
            previous.workingScale === budget.workingLengthScale &&
            previous.workingLinear === budget.workingLinearDeflection &&
            previous.workingMinimum === budget.workingMinimumCurveLength &&
            previous.linearSource === budget.workingDeflectionSource &&
            previous.minimumSource === budget.workingMinimumCurveLengthSource &&
            owners.every((owner, i) => owner.surface === previous.owners[i].surface && owner.evaluation === previous.owners[i].evaluation) &&
            parameters.every((value, i) => Object.is(value, previous.parameters[i]))
        ) {
            return previous
        }
        const record = {
            count,
            owners,
            parameters: parameters.slice(),
            linear: budget.linearDeflection,
            minimum: budget.minimumCurveLength,
            scale: budget.lengthUnitScale,
            workingScale: budget.workingLengthScale,
            workingLinear: budget.workingLinearDeflection,
            workingMinimum: budget.workingMinimumCurveLength,
            linearSource: budget.workingDeflectionSource,
            minimumSource: budget.workingMinimumCurveLengthSource,
            result: null
        }
        pass.polygons.set(curve, record)
        return record
    }


    /**
     * Samples a B-spline owner pcurve and retains each sampled 3D curve parameter.
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve Source B-spline descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {object} settings Shared edge meshing settings.
     * @param {object|null} [evaluation=null] Retained owner pcurve evaluation.
     * @param {object} [options={}] Sampling-order and projection options.
     * @returns {number[][]} Parameter-bearing retained 3D points.
     */
    static sampleBsplineEdgePointsFromEvaluation(edge, curve, surface, settings, evaluation = null, options = {}) {
        return PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings, evaluation, options).map(
            (sample) => BsplineSampleParameters.retainParameter(sample.position, edge.curve, sample.parameter)
        )
    }

    /**
     * Samples one B-spline edge from the resolved curve-on-surface evaluation path while preserving UVs.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{evaluatePoint?: (parameter: number) => number[], evaluateUv?: (parameter: number) => number[], evaluateDerivativeState?: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, resolveContinuityIntervals?: (startParameter: number, endParameter: number) => number[]}|null} [evaluation] Optional face-local curve-on-surface evaluation helpers.
     * @param {{parameterOrder?: 'edge'|'curve', disableExactIsoUvResolver?: boolean, endpointProjectionSeeds?: (number[]|null)[], ownerSamplingSettings?: object, repairOnly?: boolean}} [options] Sampling order, shared-polygon owner context and premesh pcurve inspection.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object}[]} Retained edge samples in edge orientation.
     * @internal
     */
    static sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings, evaluation = null, options = {}) {
        const [edgeStartParameter, edgeEndParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings),
            PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
        ]
        const useCurveParameterOrder = options?.parameterOrder === 'curve'
        const firstParameter = useCurveParameterOrder ? Math.min(edgeStartParameter, edgeEndParameter) : edgeStartParameter
        const lastParameter = useCurveParameterOrder ? Math.max(edgeStartParameter, edgeEndParameter) : edgeEndParameter
        const debugEdgeId = typeof process !== 'undefined' ? process?.env?.DEBUG_RANGE_EDGE_ID : null
        const shouldDebugEdge =
            typeof process !== 'undefined' &&
            process?.env?.DEBUG_RANGE_FACE_ID &&
            (!debugEdgeId || debugEdgeId === String(edge?.id ?? ''))
        const debugWalkSteps = []
        const debugStepEstimates = []
        const debugRefinementSteps = []
        let tangentialParameters
        let parameters
        if (options.repairOnly && evaluation?.pcurve && !shouldDebugEdge) {
            // Topology repair reads the same trimmed 2D adaptor, including local position evaluation at a split
            // interval's endpoints. Its checks precede curve sampling and shared polygon refinement.
            parameters = [firstParameter, lastParameter]
        } else {
            settings = resolveEdgeEndpointDeflectionSettings(edge, curve, settings, [edgeStartParameter, edgeEndParameter])
            // The solver builds the shared chain on the edge's 3D curve. Each owning pcurve only inserts
            // its own 2D split parameters afterwards, so no face-local evaluation drives this walk.
            tangentialParameters = TangentialDeflection.resolveBsplineParameters(curve, firstParameter, lastParameter, settings, {
                minimumPointCount: Number(options?.minimumPointCount) || 0,
                ...(shouldDebugEdge
                    ? {
                          /**
                           * Computes on walk STEP for curve on surface sampling.
                           * @param {unknown} step STEP used by the operation.
                           * @returns {number} Value.
                           */
                          onWalkStep: (step) => debugWalkSteps.push(step),
                          /**
                           * Computes on STEP estimate for curve on surface sampling.
                           * @param {unknown} step STEP used by the operation.
                           * @returns {number} Value.
                           */
                          onStepEstimate: (step) => debugStepEstimates.push(step),
                          /**
                           * Computes on refinement STEP for curve on surface sampling.
                           * @param {unknown} step STEP used by the operation.
                           * @returns {number} Value.
                           */
                          onRefinementStep: (step) => debugRefinementSteps.push(step)
                      }
                    : {})
            })
            parameters = PcurveRailSampling.resolveOwnerSplitParameters(
                edge,
                curve,
                surface,
                options.ownerSamplingSettings ?? settings,
                tangentialParameters,
                evaluation,
                tangentialParameters.length,
                settings
            )
        }
        if (shouldDebugEdge) {
            console.error(
                '[curve-on-surface-edge-sampling-debug]',
                JSON.stringify({
                    edgeId: edge?.id ?? null,
                    surfaceType: surface?.type ?? null,
                    surfaceRows: surface?.controlPoints?.length ?? null,
                    surfaceColumns: surface?.controlPoints?.[0]?.length ?? null,
                    pcurveType: evaluation?.pcurve?.type ?? null,
                    pcurveDegree: evaluation?.pcurve?.degree ?? null,
                    pcurveControlPoints: evaluation?.pcurve?.controlPoints ?? null,
                    pcurveKnotVector: evaluation?.pcurve?.knotVector ?? null,
                    pcurveWeights: evaluation?.pcurve?.weights ?? null,
                    curveControlPoints: curve?.controlPoints ?? null,
                    curveWeights: curve?.weights ?? null,
                    supportTransform: settings?.supportTransform ?? null,
                    lengthUnitScale: settings?.lengthUnitScale ?? null,
                    linearDeflection: settings?.linearDeflection ?? null,
                    workingLinearDeflection: settings?.workingLinearDeflection ?? null,
                    workingDeflectionSource: settings?.workingDeflectionSource ?? null,
                    occurrenceLinearDeflection: settings?.occurrenceLinearDeflection ?? null,
                    topologyLinearDeflection: settings?.topologyLinearDeflection ?? null,
                    documentLinearDeflection: settings?.documentLinearDeflection ?? null,
                    shapeLinearDeflection: settings?.shapeLinearDeflection ?? null,
                    shapeMinimumCurveLength: settings?.shapeMinimumCurveLength ?? null,
                    shapeAverageBoundingBoxSize: settings?.shapeAverageBoundingBoxSize ?? null,
                    tangentialParameters,
                    parameters,
                    stepEstimates: debugStepEstimates,
                    walkSteps: debugWalkSteps,
                    refinementSteps: debugRefinementSteps
                })
            )
        }
        const exactIsoUvResolver =
            options?.disableExactIsoUvResolver === true
                ? null
                : resolveBsplineSurfaceIsoEdgeUvResolver(edge, curve, surface, parameters, evaluation)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCurve = tangentialParameters ? WorkingTangentialCurve.buildOrderedCurve(curve, scale) : null
        const adaptorBounds = [Math.min(edgeStartParameter, edgeEndParameter), Math.max(edgeStartParameter, edgeEndParameter)]

        return PcurveEvaluation.copyEdgeSamples(
            parameters.map((parameter, index) => {
                const workingPoint =
                    index > 0 && index < parameters.length - 1
                        ? BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, adaptorBounds)
                        : null
                const position =
                    index === 0 || index === parameters.length - 1
                        ? PcurveRailSampling.#resolveBoundaryPointForParameter(edge, parameter, edgeStartParameter, edgeEndParameter)
                        : WorkingPoint.retain(
                              workingPoint.map((value) => value / scale),
                              workingPoint,
                              scale
                          )
                const baseUv = PcurveRailSampling.resolveBaseUv(
                    surface,
                    curve,
                    parameter,
                    position,
                    index === 0 || index === parameters.length - 1,
                    evaluation,
                    exactIsoUvResolver,
                    options?.preserveQuadraticIsoProjectionResiduals === true,
                    adaptorBounds
                )

                if (tangentialParameters) {
                    BsplineSampleParameters.retainParameter(position, edge.curve, parameter, tangentialParameters.length)
                }
                return {
                    position,
                    uv: PcurveRailSampling.resolveSampleUv(surface, curve, parameter, baseUv, evaluation, exactIsoUvResolver),
                    parameter,
                    ...(evaluation?.pcurve ? { pcurve: evaluation.pcurve } : {})
                }
            })
        )
    }

    /**
     * Resolves the ordered source UV for one curve-on-surface sample.
     *
     * Edge tessellation evaluates the retained pcurve, including its endpoint residuals. A
     * generated representation carrying its surface projection state is authoritative. The fallback
     * projector still canonicalizes domain endpoint hits when no such stored representation exists.
     *
     * @param {object|null} surface Hosting surface descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Retained source-curve parameter.
     * @param {number[]} position Retained 3D sample position.
     * @param {boolean} isEndpoint `true` when this sample represents a topological edge endpoint.
     * @param {{evaluateUv?: (parameter: number) => number[]}|null} [evaluation=null] Optional face-local evaluation helpers.
     * @param {((parameter: number) => number[])|null} [exactIsoUvResolver=null] Optional exact iso resolver.
     * @param {boolean} [preserveProjectionResiduals=false] Whether generated pcurve endpoint residuals remain part of the stored pcurve.
     * @param {number[]|null} [adaptorBounds=null] Physical edge interval retained by 2D curve evaluator.
     * @returns {number[]} Ordered face-local UV sample.
     */
    static resolveBaseUv(
        surface,
        curve,
        parameter,
        position,
        isEndpoint,
        evaluation = null,
        exactIsoUvResolver = null,
        preserveProjectionResiduals = false,
        adaptorBounds = null
    ) {
        // 2D curve point evaluation uses local position evaluation at its trimmed endpoints, even
        // when those bounds differ slightly from the pcurve's natural knot domain.
        let localEndpoint = null
        if (isEndpoint && evaluation?.pcurve?.type === 'bspline_curve' && adaptorBounds) {
            const stored = evaluation.pcurve
            const working = BsplineCurve.evaluateAdaptorPoint(stored.workingUnitPcurve ?? stored, parameter, adaptorBounds).slice(0, 2)
            localEndpoint =
                stored.workingUnitPcurve && stored.parameterScaleFactor
                    ? WorkingUv.retain(
                          working.map((value, axis) => value / stored.parameterScaleFactor[axis]),
                          working,
                          stored.parameterScaleFactor
                      )
                    : working
        }
        const baseUv =
            exactIsoUvResolver?.(parameter) ??
            localEndpoint ??
            evaluation?.evaluateUv?.(parameter) ??
            AnalyticGeometry.projectToSurface(surface, position)
        // Curve tessellator evaluates every retained owner pcurve directly,
        // including representations copied by wire healing. Reprojecting an endpoint
        // onto the support domain would discard its stored residual.
        const hasStoredEndpoint = surface?.type === 'bspline_surface' && Boolean(evaluation?.pcurve)
        if (
            !isEndpoint ||
            hasStoredEndpoint ||
            preserveProjectionResiduals ||
            exactIsoUvResolver?.preservesProjectionResiduals === true
        ) {
            return baseUv
        }

        return PcurveRailSampling.#snapCurveOnSurfaceEndpointUv(surface, position, baseUv)
    }

    /**
     * Resolves the final face-local UV used for one retained B-spline edge sample.
     *
     * Tessellation samples the stored pcurve directly once that face-local representation has
     * already been built. The fixed-parameter projector is part of generating the stored pcurve, not a
     * second refinement pass during 2D sampling. Reusing the reconstructed stored pcurve verbatim
     * on B-spline faces avoids pushing midpoint-sensitive shoulder seams back off the boundary
     * chain after the interpolation stage has already matched it.
     *
     * @param {object|null} surface Hosting surface descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Retained source-curve parameter.
     * @param {number[]} baseUv Stored-pcurve or exact-iso UV sample.
     * @param {{evaluateUv?: (parameter: number) => number[]}|null} [evaluation=null] Optional face-local evaluation helpers.
     * @param {((parameter: number) => number[])|null} [exactIsoUvResolver=null] Optional exact iso resolver.
     * @returns {number[]} Final face-local UV sample.
     * @internal
     */
    static resolveSampleUv(surface, curve, parameter, baseUv, evaluation = null, exactIsoUvResolver = null) {
        if (exactIsoUvResolver || surface?.type !== 'bspline_surface') {
            return baseUv
        }

        if (typeof evaluation?.evaluateUv === 'function') {
            return baseUv
        }

        return BsplineSurfaceProjection.projectCurveParameterToSurface(surface, curve, parameter, baseUv)
    }

    /**
     * Chooses the correct boundary point for one retained curve parameter.
     *
     * Curve-on-surface tessellation stores retained points in raw curve-parameter order. When
     * the topological edge is oriented opposite to that order, the first retained point is the edge
     * end rather than the edge start.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {number} parameter Retained curve parameter.
     * @param {number} edgeStartParameter Parameter nearest the topological edge start.
     * @param {number} edgeEndParameter Parameter nearest the topological edge end.
     * @returns {number[]} Matching edge endpoint.
     * @private
     */
    static #resolveBoundaryPointForParameter(edge, parameter, edgeStartParameter, edgeEndParameter) {
        return Math.abs(parameter - edgeStartParameter) <= Math.abs(parameter - edgeEndParameter) ? edge.start : edge.end
    }

    /**
     * Orders one `(parameter, sample)` entry list in the requested retained-parameter direction.
     *
     * @param {{parameter: number}[]} entries Entries to order.
     * @param {{parameterOrder?: 'edge'|'curve'}} [options] Sampling-order options.
     * @returns {{parameter: number}[]} Ordered entries.
     * @internal
     */
    static resolveOrderedEntries(entries, options = {}) {
        if (options?.parameterOrder !== 'curve') {
            return entries
        }

        return entries.slice().sort((left, right) => left.parameter - right.parameter)
    }

    /**
     * Resolves the union of face-local 2D split inserts for one shared topological edge.
     *
     * The geometry kernel builds the 3D retained chain once, then applies the pcurve midpoint split test on
     * each owning face. Shared B-spline frontier edges therefore need the union of those owner-local
     * split inserts, not just the current face's pcurve refinement.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Current hosting surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>,
     *     retainedPcurveEvaluations?: WeakMap<object, object>}} settings Meshing settings.
     * @param {number[]} tangentialParameters Shared retained 3D parameter chain.
     * @param {{evaluatePoint?: (parameter: number) => number[], evaluateUv?: (parameter: number) => number[], evaluateDerivativeState?: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, resolveContinuityIntervals?: (startParameter: number, endParameter: number) => number[]}|null} currentEvaluation Optional current face-local evaluation helpers.
     * @param {number} [initialNodeCount=tangentialParameters.length] Original frozen 3D discretization count.
     * @param {object|null} [edgeSettings=null] Physical edge deflection already computed for the initial polygon.
     * @returns {number[]} Parameter chain with owner-local split inserts.
     * @internal
     */
    static resolveOwnerSplitParameters(
        edge,
        curve,
        surface,
        settings,
        tangentialParameters,
        currentEvaluation = null,
        initialNodeCount = tangentialParameters.length,
        edgeSettings = null
    ) {
        const descending = tangentialParameters[0] > tangentialParameters[tangentialParameters.length - 1]
        const parameters = descending ? tangentialParameters.slice().reverse() : tangentialParameters.slice()

        const owners = PcurveRailSampling.#resolveOwnerSamplingInputs(edge, curve, surface, settings, currentEvaluation)
        // Curve tessellation uses the same mesh edge deflection for curve sampling and all pcurves.
        // A caller supplying a retained polygon still needs the physical endpoint adjustment.
        const ownerSettings =
            edgeSettings ?? (owners.length ? resolveEdgeEndpointDeflectionSettings(edge, curve, settings) : settings)
        const polygon = PcurveRailSampling.#ownerPolygon(
            settings?.retainedPcurveEvaluations,
            curve,
            owners,
            parameters,
            initialNodeCount,
            ownerSettings
        )
        if (polygon?.result) {
            return descending ? polygon.result.toReversed() : polygon.result.slice()
        }
        for (const owner of owners) {
            // Capture the node count before visiting any owner. Each owner
            // snapshots that prefix of the evolving shared polygon and may add nodes.
            const ordered = descending ? parameters.slice().reverse() : parameters
            const ownerParameters = owner.workingToroidalPcurve
                ? TorusBsplineOwners.splitBsplineOwnerParameters(
                      ordered,
                      curve,
                      owner.surface,
                      ownerSettings,
                      owner.evaluation,
                      initialNodeCount
                  )
                : TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(ordered, curve, owner.surface, ownerSettings, {
                      ...(owner.evaluation ? { evaluation: owner.evaluation } : {}),
                      initialNodeCount
                  })
            if (String(globalThis.process?.env?.DEBUG_CURVE_OWNER_SPLITS_EDGE_ID ?? '') === String(edge?.id ?? '')) {
                console.error(
                    '[curve-on-surface-owner-splits-debug]',
                    JSON.stringify({
                        edgeId: edge.id,
                        initialNodeCount,
                        inputNodeCount: tangentialParameters.length,
                        surfaceType: owner.surface?.type ?? null,
                        linearDeflection: ownerSettings?.linearDeflection ?? null,
                        generatedParameters: ownerParameters.filter(
                            (parameter) => !tangentialParameters.some((candidate) => Math.abs(candidate - parameter) <= 1e-9)
                        ),
                        intervalRatios:
                            typeof owner.evaluation?.evaluateUv === 'function'
                                ? tangentialParameters
                                      .slice(0, -1)
                                      .map((firstParameter, index) => {
                                          const lastParameter = tangentialParameters[index + 1]
                                          return {
                                              firstParameter,
                                              lastParameter,
                                              firstUv: owner.evaluation.evaluateUv(firstParameter),
                                              lastUv: owner.evaluation.evaluateUv(lastParameter),
                                              ratio: PcurveRailSampling.#estimateCurveOnSurfaceSplitDeflectionRatio(
                                                  curve,
                                                  owner.surface,
                                                  ownerSettings,
                                                  owner.evaluation,
                                                  firstParameter,
                                                  lastParameter
                                              )
                                          }
                                      })
                                      .filter((entry) => entry.ratio >= 0.5)
                                : []
                    })
                )
            }
            const sortedOwnerParameters = descending ? ownerParameters.slice().reverse() : ownerParameters
            for (const parameter of sortedOwnerParameters) {
                RailCurveDerivatives.insertSortedNumericParameter(parameters, parameter)
            }
        }

        if (polygon) {
            polygon.result = parameters.slice()
        }
        return descending ? parameters.reverse() : parameters
    }

    /**
     * Resolves the owner-local surface/evaluation inputs for one shared edge split pass.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Current hosting surface descriptor.
     * @param {{edgeOwnerSamplingInputs?: Map<number, {faceId: number, edge: object, surface: object}[]>,
     *     retainedPcurveEvaluations?: WeakMap<object, object>}} settings Meshing settings.
     * @param {{evaluatePoint?: (parameter: number) => number[], evaluateUv?: (parameter: number) => number[], evaluateDerivativeState?: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, resolveContinuityIntervals?: (startParameter: number, endParameter: number) => number[]}|null} currentEvaluation Optional current face-local evaluation helpers.
     * @returns {{surface: object, evaluation: object|null, retained?: boolean, workingToroidalPcurve?: boolean}[]} Owner-local split contexts.
     * @private
     */
    static #resolveOwnerSamplingInputs(edge, curve, surface, settings, currentEvaluation = null) {
        const ownerInputs = settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        if (ownerInputs.length === 0) {
            return [
                {
                    surface,
                    evaluation: currentEvaluation ?? PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)
                }
            ]
        }

        const inputs = []
        for (const owner of orderMeshingPcurveOwners(ownerInputs)) {
            const ownerSurface = owner?.surface ?? AnalyticGeometry.describeSurface(owner?.edge?.surface?.entity ?? null)
            if (!ownerSurface || ownerSurface.type === 'plane') {
                continue
            }

            const retained = settings.retainedPcurveEvaluations?.get(owner.edge)
            if (ownerSurface.type === 'torus' && curve.type === 'bspline_curve') {
                const evaluation = retained ?? TorusBsplineOwners.resolveBsplineOwnerEvaluation(owner, settings)
                if (evaluation) {
                    inputs.push({ surface: ownerSurface, evaluation, workingToroidalPcurve: true })
                    continue
                }
            }
            // A swept face keeps one projection of each edge, which continues the preceding edge of its wire.
            const isSwept = owner.edge && ['linear_extrusion', 'surface_of_revolution'].includes(ownerSurface.type)
            inputs.push({
                surface: ownerSurface,
                retained: Boolean(retained),
                evaluation:
                    retained ??
                    (owner?.edge === edge && currentEvaluation
                        ? currentEvaluation
                        : isSwept && curve.type === 'bspline_curve'
                          ? projectBsplineEdgePcurve(owner.edge, curve, ownerSurface, resolveFaceRepairSettings(owner, settings)).evaluation
                          : // The debug id is merged into the settings copies the owner evaluation builds anyway.
                            PcurveEvaluation.resolveOwnerEvaluation(
                                owner?.edge ?? edge,
                                curve,
                                ownerSurface,
                                resolveFaceRepairSettings(owner, settings),
                                undefined,
                                { debugEdgeId: edge?.id ?? null }
                            ))
            })
        }

        return inputs
    }

    /**
     * Snaps a retained B-spline endpoint UV to an exact surface-domain endpoint when projection agrees.
     *
     * @param {object|null} surface Hosting surface descriptor.
     * @param {number[]} position Topological endpoint position.
     * @param {number[]} baseUv Face-local UV from the pcurve evaluator.
     * @returns {number[]} Endpoint UV with domain-limit coordinates restored.
     * @private
     */
    static #snapCurveOnSurfaceEndpointUv(surface, position, baseUv) {
        if (surface?.type !== 'bspline_surface' || !Array.isArray(baseUv) || baseUv.length !== 2) {
            return baseUv
        }

        const projectedUv = AnalyticGeometry.projectToSurface(surface, position)
        if (!Array.isArray(projectedUv) || projectedUv.length !== 2 || projectedUv.some((value) => !Number.isFinite(value))) {
            return baseUv
        }

        const uDomain = surface.uDomain ?? [0, 1]
        const vDomain = surface.vDomain ?? [0, 1]
        return [
            PcurveRailSampling.#snapCurveOnSurfaceEndpointAxisValue(baseUv[0], projectedUv[0], uDomain),
            PcurveRailSampling.#snapCurveOnSurfaceEndpointAxisValue(baseUv[1], projectedUv[1], vDomain)
        ]
    }

    /**
     * Snaps one endpoint UV coordinate to a domain limit when both sources agree within ulp drift.
     *
     * @param {number} value Pcurve-evaluated coordinate.
     * @param {number} projectedValue Coordinate from projecting the topological endpoint.
     * @param {number[]} domain Surface parameter domain.
     * @returns {number} Snapped or original coordinate.
     * @private
     */
    static #snapCurveOnSurfaceEndpointAxisValue(value, projectedValue, domain) {
        if (!Number.isFinite(value) || !Number.isFinite(projectedValue) || !Array.isArray(domain) || domain.length !== 2) {
            return value
        }

        const span = Math.max(Math.abs(domain[1] - domain[0]), 1e-9)
        const tolerance = Math.max(span * 1e-9, 1e-12)
        for (const limit of domain) {
            if (Math.abs(projectedValue - limit) <= tolerance && Math.abs(value - limit) <= tolerance) {
                return limit
            }
        }

        return value
    }

    /**
     * Estimates the 2D split deflection ratio for one pcurve interval.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {{linearDeflection?: number}} settings Meshing settings.
     * @param {{evaluateUv: (parameter: number) => number[]}} evaluation Owner pcurve evaluation helper.
     * @param {number} firstParameter Interval start parameter.
     * @param {number} lastParameter Interval end parameter.
     * @returns {number} Ratio of midpoint surface deflection to precise edge deflection.
     * @private
     */
    static #estimateCurveOnSurfaceSplitDeflectionRatio(curve, surface, settings, evaluation, firstParameter, lastParameter) {
        const [firstUv, lastUv] = PeriodicUv.unwrapLoopUvs(surface, [
            { uv: evaluation.evaluateUv(firstParameter) },
            { uv: evaluation.evaluateUv(lastParameter) }
        ])
        const firstPoint = AnalyticGeometry.evaluateSurface(surface, firstUv).position
        const lastPoint = AnalyticGeometry.evaluateSurface(surface, lastUv).position
        const midpointSurfacePoint = AnalyticGeometry.evaluateSurface(surface, [
            (firstUv[0] + lastUv[0]) * 0.5,
            (firstUv[1] + lastUv[1]) * 0.5
        ]).position
        const firstToMidpoint = [
            midpointSurfacePoint[0] - firstPoint[0],
            midpointSurfacePoint[1] - firstPoint[1],
            midpointSurfacePoint[2] - firstPoint[2]
        ]
        const chord = [lastPoint[0] - firstPoint[0], lastPoint[1] - firstPoint[1], lastPoint[2] - firstPoint[2]]
        const chordLength = CircularRailSampling.vectorLength(chord)
        if (chordLength <= 1e-9) {
            return 0
        }

        const chordDirection = chord.map((value) => value / chordLength)
        const projectedLength =
            firstToMidpoint[0] * chordDirection[0] + firstToMidpoint[1] * chordDirection[1] + firstToMidpoint[2] * chordDirection[2]
        const projected = chordDirection.map((value) => value * projectedLength)
        const distance = [firstToMidpoint[0] - projected[0], firstToMidpoint[1] - projected[1], firstToMidpoint[2] - projected[2]]
        const preciseLinearDeflection = Math.max(Number(settings?.linearDeflection) || 0, 1e-9) * 0.5
        return CircularRailSampling.vectorLength(distance) / preciseLinearDeflection
    }
}
