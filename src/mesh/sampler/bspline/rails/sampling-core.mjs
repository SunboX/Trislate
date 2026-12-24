import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { RepeatedWire, resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'
import {
    StoredPcurveOwner,
    retainsSuppliedOwnerPcurve,
    projectBsplineEdgePcurve,
    resolveStoredPcurveEndpointUvs,
    resolveStoredPcurveCurveEndpoints
} from './rail-pcurves.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { ConeEndpointPcurve } from '../../cone/wire-pcurves.mjs'
import { EllipsePcurveTransfer, EllipseCylinderPcurve } from '../../pcurves/ellipse-pcurves.mjs'
import { DenseExtrusionStrips } from '../../extrusion/dense-strips.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { SphericalProjectionContext } from '../../sphere/patches/boundaries/projection-context.mjs'
import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingTangentialCurve } from './working-tangential-curve.mjs'
import { BsplineSampleParameters } from '../sample-parameters.mjs'
import { CylinderEndpointPcurve } from '../../cylinder/edge-pcurves.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess, resolveBsplineEdgeParameterOverride } from '../../sampling/overrides/edge-point-access.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { AnalyticPcurveInterpolation } from '../projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PcurveEvaluation } from './curve-on-surface-evaluation.mjs'
import { PcurveRailSampling, resolveBsplineSurfaceIsoEdgeUvResolver } from './curve-on-surface-sampling.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { resolveAmplifiedBsplineEdgeSamples, resolveBsplineSharedSeamCuts } from '../owner-seams.mjs'
import { resolveFaceRepairSettings } from '../../wires/shape-tolerances.mjs'
import { resolveCylinderPcurveDomain } from '../../cylinder/wire-pcurve-context.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'
import { SplineDivision } from '../../periodic/seam-cuts.mjs'

/** Coordinates B-spline rail samples and restores the retained owner and endpoint context. */
export class BsplineRailSampling {
    static #storedPcurveProjectionWalkStatesByOwnerMap = new WeakMap()

    /**
     * Samples a B-spline edge on a surface using tangential deflection.
     *
     * Ruled-strip rails on cylinders and cones are emitted from tangential deflection sampling,
     * not from an uniform edge budget. Replaying that curve stepper keeps the rail trims on the
     * non-uniform edge parameters.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{parameterOrder?: 'edge'|'curve', minimumPointCount?: number}} [options] Sampling-order options.
     * @returns {number[][]} Ordered curve-on-surface rail points.
     * @internal
     */
    static sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings, options = {}) {
        return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, options).map((sample) =>
            BsplineSampleParameters.retainParameter(sample.position, edge.curve, sample.parameter)
        )
    }

    /**
     * Samples one curve-on-surface B-spline edge while preserving its face-local UV chain.
     *
     * The geometry kernel keeps the retained curve-on-surface branch alongside the shared 3D edge points.
     * Returning both lets higher-level trimmed-face polygon builders reuse the ordered UV walk
     * instead of projecting the same 3D points back onto a different surface branch.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {{parameterOrder?: 'edge'|'curve', disableExactIsoUvResolver?: boolean, preserveQuadraticIsoProjectionResiduals?: boolean, ownerSamplingSettings?: object}} [options] Sampling order and independent shared-polygon context.
     * @param {{position: number[], parameter: number}[]} [options.retainedSamples] Shared edge tessellation in edge order, with its original parameters.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object}[]} Ordered curve-on-surface rail samples.
     * @internal
     */
    static sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, options = {}) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (curve?.type !== 'bspline_curve') {
            return []
        }

        const division = options.retainedSamples || options.repairOnly ? null : SplineDivision.resolve(edge, settings)
        if (division) {
            // All faces have the points of the same parts. The pcurve of this face remains the one of the whole edge.
            const points = division.chains.flatMap((chain, index) => (index === 0 ? chain : chain.slice(1)))
            const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(
                edge,
                surface,
                { ...settings, bsplineMissingSeamCompositionActive: true },
                {
                    ...options,
                    retainedSamples: edge.curveMatchesEdgeOrientation === false ? points.toReversed() : points,
                    retainedPolygonComplete: true
                }
            )
            const placed = new Map(samples.map((sample) => [sample.parameter, sample]))
            Object.defineProperty(samples, 'computedSplitSampleChains', {
                value: division.chains.map((chain) => chain.map(({ parameter }) => placed.get(parameter)))
            })
            return samples
        }
        const children = resolveBsplineSharedSeamCuts(edge, settings)
        if (children) {
            const childSettings = { ...settings, bsplineMissingSeamCompositionActive: true }
            const physicalChains = children.map((child) =>
                BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(child.edge, surface, childSettings, {
                    ...options,
                    parameterOrder: 'curve',
                    retainedSamples: child.samples
                })
            )
            let samples = physicalChains.flatMap((values, index) => (index === 0 ? values : values.slice(1)))
            if (options.parameterOrder !== 'curve' && edge.curveMatchesEdgeOrientation === false) {
                samples = samples.toReversed()
            }
            Object.defineProperty(samples, 'computedSplitSampleChains', { value: physicalChains })
            return samples
        }

        const { evaluation, endpointProjectionSeeds: projectionEndpointSeeds } = projectBsplineEdgePcurve(
            edge,
            curve,
            surface,
            settings,
            options
        )
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        // Each pcurve uses the parameters already stored on the shared edge polygon. Retain
        // them directly when available instead of solving an inverse projection of its 3D points.
        const amplifiedSamples = resolveAmplifiedBsplineEdgeSamples(edge, curve, settings)
        const retainedSamples = options.retainedSamples?.length >= 2 ? options.retainedSamples : amplifiedSamples
        // A positions-only donor has no retained parameters and may predate a topology cut. Explicit
        // parameterized polygons can be reused; otherwise discretize this retained interval afresh.
        let edgeOverride = retainedSamples
            ? retainedSamples.map((sample) => sample.position)
            : retainedRange && !PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
              ? null
              : EdgePointAccess.resolveEdgePointOverride(edge, settings)
        const retainedOverrideParameters = edgeOverride ? resolveBsplineEdgeParameterOverride(edge, settings, edgeOverride) : null
        let overrideParameters = retainedSamples
            ? retainedSamples.map((sample) => sample.parameter)
            : edgeOverride
              ? retainedOverrideParameters
              : null
        // A physical edge polygon carries its original parameters. Inverting
        // positions-only donor arrays can select another branch of a closed curve,
        // including a first-parameter hit near the end of the polygon. Re-tessellate
        // the retained boundary representation interval when that provenance is unavailable.
        if (edgeOverride && !overrideParameters?.every(Number.isFinite)) {
            edgeOverride = null
            overrideParameters = null
        }
        // Topology repair constructs this face's 2D curve with its own endpoint-cache walk.
        // Curve tessellation subsequently visits all incident pcurves on the shared 3D curve
        // polygon; these owner inputs must not change the earlier 2D curve construction.
        const ownerSamplingSettings = options.ownerSamplingSettings ?? settings
        const retainedInitialNodeCount =
            ownerSamplingSettings.edgePointOverrides?.get(edge.id)?.initialNodeCount ??
            BsplineSampleParameters.getRetainedInitialNodeCount(edgeOverride?.[0], edge.curve)
        if (
            edgeOverride &&
            (settings.retainedPcurveEvaluations ||
                (options.ownerSamplingSettings && retainedInitialNodeCount === overrideParameters.length)) &&
            !amplifiedSamples &&
            !options.retainedPolygonComplete
        ) {
            // An unrefined polygon still has exactly its frozen initial 3D count.
            // A completed polygon keeps its earlier owner pass instead of repeating it.
            // A retained shared polygon is still refined against each healed pcurve.
            // Curve tessellation performs these tests after topology repair has selected the
            // stored UV branch, independently of which owner supplied its 3D nodes.
            const retainedPoints = new Map(overrideParameters.map((parameter, index) => [parameter, edgeOverride[index]]))
            const initialNodeCount =
                ownerSamplingSettings.edgePointOverrides?.get(edge.id)?.initialNodeCount ??
                BsplineSampleParameters.getRetainedInitialNodeCount(edgeOverride[0], edge.curve) ??
                overrideParameters.length
            overrideParameters = PcurveRailSampling.resolveOwnerSplitParameters(
                edge,
                curve,
                surface,
                ownerSamplingSettings,
                overrideParameters,
                evaluation,
                initialNodeCount
            )
            const scale = Number(settings.lengthUnitScale) || 1
            const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            const domain = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ?? [
                LongLists.minimum(overrideParameters),
                LongLists.maximum(overrideParameters)
            ]
            edgeOverride = overrideParameters.map((parameter) => {
                const retained = retainedPoints.get(parameter)
                if (retained) {
                    return retained
                }
                // Segment subdivision evaluates its transferred 3D
                // adaptor, independently of the pcurve used to accept this split.
                const point = BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, domain)
                return BsplineSampleParameters.retainParameter(
                    WorkingPoint.retain(
                        point.map((value) => value / scale),
                        point,
                        scale
                    ),
                    edge.curve,
                    parameter,
                    initialNodeCount
                )
            })
        }
        const debugEdgeId = typeof process !== 'undefined' ? process?.env?.DEBUG_RANGE_EDGE_ID : null
        if (edgeOverride && debugEdgeId === String(edge?.id ?? '')) {
            console.error(
                'DEBUG_CURVE_ON_SURFACE_OVERRIDE',
                JSON.stringify({
                    edgeId: edge.id,
                    overridePoints: edgeOverride,
                    overrideParameters,
                    supportTransform: settings?.supportTransform ?? null
                })
            )
        }
        const samplingOptions = {
            ...options,
            endpointProjectionSeeds: projectionEndpointSeeds
        }
        const exactIsoUvResolver =
            options?.disableExactIsoUvResolver === true
                ? null
                : resolveBsplineSurfaceIsoEdgeUvResolver(edge, curve, surface, overrideParameters, evaluation)
        if (edgeOverride) {
            const orderedEdgeOverrideEntries = PcurveRailSampling.resolveOrderedEntries(
                edgeOverride.map((position, index) => ({
                    position,
                    parameter: overrideParameters[index]
                })),
                samplingOptions
            )

            const samples = PcurveEvaluation.copyEdgeSamples(
                orderedEdgeOverrideEntries.map(({ position, parameter }) => {
                    const baseUv = PcurveRailSampling.resolveBaseUv(
                        surface,
                        curve,
                        parameter,
                        position,
                        true,
                        evaluation,
                        exactIsoUvResolver,
                        options?.preserveQuadraticIsoProjectionResiduals === true,
                        retainedRange ?? [LongLists.minimum(overrideParameters), LongLists.maximum(overrideParameters)]
                    )

                    return {
                        position: BsplineSampleParameters.copyRetainedParameter(position, position.slice()),
                        uv: PcurveRailSampling.resolveSampleUv(surface, curve, parameter, baseUv, evaluation, exactIsoUvResolver),
                        parameter,
                        ...(evaluation?.pcurve ? { pcurve: evaluation.pcurve } : {})
                    }
                })
            )
            if (debugEdgeId === String(edge?.id ?? '')) {
                console.error('DEBUG_CURVE_ON_SURFACE_OVERRIDE_SAMPLES', JSON.stringify({ edgeId: edge.id, samples }))
            }
            if (!options.retainedEvaluation) {
                BsplineRailSampling.#registerStoredPcurveProjectionSampleEndpointUvs(edge, settings, samples, surface)
            }
            RuledEdgeSampling.keepSplineSamples(edge, surface, settings, options, samples)
            return samples
        }

        const samples = PcurveRailSampling.sampleBsplineEdgeSamplesFromEvaluation(edge, curve, surface, settings, evaluation, {
            ...samplingOptions,
            // Curve tessellation's B-spline threshold is two points. Only an explicit
            // Edge refinement request can raise it; owner types and pole counts cannot.
            minimumPointCount: Math.max(Number(options?.minimumPointCount) || 0, 0)
        })
        if (!options.retainedEvaluation) {
            BsplineRailSampling.#registerStoredPcurveProjectionSampleEndpointUvs(edge, settings, samples, surface)
        }
        RuledEdgeSampling.keepSplineSamples(edge, surface, settings, options, samples)
        return samples
    }

    /**
     * Resolves a face-local projector cache only for the support that owns it.
     * Projection surface selection clears its cache whenever
     * a different surface is installed. Nested other-face tessellation must not
     * write or read the current wire's projector state.
     * @param {object} settings Meshing settings.
     * @param {object|null} surface Current support.
     * @returns {object[]|null} Owned two-point projector cache, if available.
     */
    static resolveExplicitStoredPcurveProjectionCache(settings, surface) {
        const cache = settings?.storedPcurveProjectionCache
        const owner = settings?.storedPcurveProjectionSurface
        return Array.isArray(cache) && (!owner || owner === surface) ? cache : null
    }

    /**
     * Determines whether to project the edge from its last parameter back to its first.
     *
     * Reverse the sampling order if the previous projection on this surface ended
     * within linear tolerance of the new curve's last endpoint. Stored pcurves do not enter this cache, and repeated seam occurrences
     * reuse the direction selected when that topological edge was first projected.
     *
     * @param {object} edge Edge descriptor.
     * @param {{edgeOwnerSamplingInputs?: Map<number, {edge?: object}[]>}} settings Meshing settings.
     * @param {object|null} [surface=null] Face-local surface used to disambiguate shared edge occurrences.
     * @returns {boolean} `true` when the source sample lattice is projected in reverse order.
     * @internal
     */
    static shouldReverseStoredPcurveProjectionWalk(edge, settings, surface = null) {
        const cache = BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface)
        if (Array.isArray(cache)) {
            const endpoints = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!cache[0] || !endpoints) {
                return false
            }
            const lastDistance = CircularRailSampling.pointDistance(cache[0].point, endpoints.last)
            return CircularRailSampling.pointDistance(cache[0].point, endpoints.first) > lastDistance && lastDistance < 1e-7
        }
        return BsplineRailSampling.#resolveStoredPcurveProjectionWalkState(edge, settings, surface)?.reverse ?? false
    }

    /**
     * Resolves endpoint-cache seeds for a generated stored pcurve.
     *
     * Test both endpoints retained from the
     * previously projected curve. A nearby endpoint is continued from that cached UV instead of
     * entering the global extrema projector again.
     *
     * @param {object} edge Edge descriptor.
     * @param {{edgeOwnerSamplingInputs?: Map<number, {edge?: object}[]>}} settings Meshing settings.
     * @param {object|null} [surface=null] Face-local surface used to disambiguate shared edge occurrences.
     * @returns {(number[]|null)[]} Source-start and source-end UV seeds.
     */
    static resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface = null) {
        if (surface?.type === 'sphere' && settings.sphericalProjectionContext) {
            const endpoints = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!endpoints) {
                return [null, null]
            }
            const scale = Number(settings.lengthUnitScale) || 1
            const precision = Math.max(Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7 / scale, 1e-7 / scale)
            return [endpoints.first, endpoints.last].map((point) => {
                const cached = settings.sphericalProjectionContext.endpoints.find(
                    (entry) =>
                        PlanarGeometry.squaredDistance3D(
                            entry.position,
                            point.map((value) => value / scale)
                        ) <
                        precision * precision
                )
                return cached?.uv.slice() ?? null
            })
        }
        const cache = BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface)
        if (cache) {
            const endpoints = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!endpoints) {
                return [null, null]
            }
            const precision =
                Number(settings.workingRepairPrecision) ||
                (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * (Number(settings.lengthUnitScale) || 1)
            return [endpoints.first, endpoints.last].map((point) => {
                const cached = cache.find((entry) => PlanarGeometry.squaredDistance3D(entry.point, point) < precision * precision)
                return cached ? WorkingUv.clone(cached.uv) : null
            })
        }
        const state = BsplineRailSampling.#resolveStoredPcurveProjectionWalkState(edge, settings, surface)
        if (!state) {
            return [null, null]
        }

        return state.endpointSeedSources.map((source) => {
            if (typeof process !== 'undefined' && process?.env?.DEBUG_PREPARED_PCURVE_DEPENDENCY === '1' && source?.state) {
                console.error(
                    'DEBUG_PREPARED_PCURVE_DEPENDENCY',
                    JSON.stringify({
                        edgeId: edge?.id ?? null,
                        sourceEdgeId: source.state.edge?.id ?? null,
                        sourceCurveType: AnalyticGeometry.describeCurve(source.state.edge?.curve ?? null)?.type ?? null,
                        sourceReverse: source.state.reverse === true,
                        sourcePrepared: Array.isArray(source.state.endpointUvs),
                        surfaceDegree: [source.state.surface?.uDegree ?? null, source.state.surface?.vDegree ?? null]
                    })
                )
            }
            BsplineRailSampling.#prepareStoredPcurveProjectionWalkState(source?.state, settings)
            const sourceUvs = source?.state?.endpointUvs
            const uv = sourceUvs?.[source.endpointIndex]
            if (typeof process !== 'undefined' && process?.env?.DEBUG_PREPARED_PCURVE_DEPENDENCY === '1' && source?.state) {
                console.error(
                    'DEBUG_PREPARED_PCURVE_DEPENDENCY_RESULT',
                    JSON.stringify({
                        edgeId: edge?.id ?? null,
                        sourceEdgeId: source.state.edge?.id ?? null,
                        sourceEndpointIndex: source.endpointIndex,
                        sourceUvs,
                        resolvedUv: uv ?? null
                    })
                )
            }
            return Array.isArray(uv) ? WorkingUv.clone(uv) : null
        })
    }

    /**
     * Stores the exact source-order endpoint UVs generated for one projected pcurve.
     *
     * @param {object} edge Edge descriptor.
     * @param {{edgeOwnerSamplingInputs?: Map<number, {edge?: object}[]>}} settings Meshing settings.
     * @param {number[][]} endpointUvs Source-start and source-end UVs.
     * @param {object|null} [surface=null] Face-local surface used to disambiguate shared edge occurrences.
     * @returns {void}
     */
    static registerStoredPcurveProjectionEndpointUvs(edge, settings, endpointUvs, surface = null) {
        if (surface?.type === 'sphere' && settings.sphericalProjectionContext && endpointUvs?.every(Array.isArray)) {
            const endpoints = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!endpoints) {
                return
            }
            const scale = Number(settings.lengthUnitScale) || 1
            SphericalProjectionContext.retainProjectionEndpoints(
                settings.sphericalProjectionContext,
                [endpoints.first, endpoints.last].map((point, index) => ({
                    position: point.map((value) => value / scale),
                    uv: endpointUvs[index]
                })),
                scale
            )
            return
        }
        const explicitCache = BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface)
        if (explicitCache && endpointUvs?.every(Array.isArray)) {
            const endpoints = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!endpoints) {
                return
            }
            const cache = explicitCache
            const reversed =
                cache[0] &&
                CircularRailSampling.pointDistance(cache[0].point, endpoints.last) <
                    CircularRailSampling.pointDistance(cache[0].point, endpoints.first) &&
                CircularRailSampling.pointDistance(cache[0].point, endpoints.last) < 1e-7
            const pair = [
                { point: endpoints.first, uv: WorkingUv.clone(endpointUvs[0]) },
                { point: endpoints.last, uv: WorkingUv.clone(endpointUvs[1]) }
            ]
            cache.splice(0, cache.length, ...(reversed ? pair : pair.toReversed()))
            return
        }
        const state = BsplineRailSampling.#resolveStoredPcurveProjectionWalkState(edge, settings, surface)
        if (!state || !Array.isArray(endpointUvs) || endpointUvs.length < 2) {
            return
        }

        RepeatedWire.writeContinuation(state)
        if (!RepeatedWire.sameEndpoints(state.endpointUvs, endpointUvs)) {
            state.endpointUvs = endpointUvs.map((uv) => (Array.isArray(uv) ? WorkingUv.clone(uv) : null))
        }
    }

    /**
     * Materializes the preceding projector's complete two-point 3D curve/UV cache.
     * line fitting enlarges its matching tolerance after each endpoint projection, so
     * candidates outside the initial precision can still match the second endpoint.
     * @param {object} edge Current source occurrence.
     * @param {object} settings Projection owner context.
     * @param {object|null} [surface=null] Current support.
     * @returns {{point: number[], uv: number[]}[]} Previous endpoint cache in traversal order.
     */
    static resolveStoredPcurveProjectionEndpointCache(edge, settings, surface = null) {
        const explicitCache = BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface)
        if (explicitCache) {
            return explicitCache
        }
        const state = BsplineRailSampling.#resolveStoredPcurveProjectionWalkState(edge, settings, surface)
        return (state?.previousProjectionCache ?? []).flatMap((entry) => {
            BsplineRailSampling.#prepareStoredPcurveProjectionWalkState(entry.state, settings)
            const uv = entry.state.endpointUvs?.[entry.endpointIndex]
            return Array.isArray(uv) ? [{ point: entry.point.slice(), uv: WorkingUv.clone(uv) }] : []
        })
    }

    /**
     * Reads the 2D curve already attached while projecting this occurrence's predecessor dependencies.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @param {(number[]|null)[]} seeds Seeds used by the operation.
     * @returns {unknown} Value produced by the current check wire ellipse.
     */
    static readCheckWireEllipse(edge, curve, surface, settings, seeds) {
        const state = BsplineRailSampling.#storedPcurveProjectionWalkStatesByOwnerMap.get(settings.edgeOwnerSamplingInputs)?.get(edge)
        return state ? EllipsePcurveTransfer.readOriginal(state, edge, curve, surface, settings, seeds) : null
    }

    /**
     * Samples one linear-extrusion rail while preserving the retained face-local curve-on-surface points.
     *
     * The geometry kernel uses the face-aware adaptor to select retained parameters on these rails, but the
     * stored tessellation points still follow the topological edge's 3D curve. Keeping the face-local
     * split path for parameter selection while returning the retained raw curve points avoids feeding
     * synthetic projected-pcurve drift back into the shared edge coordinates.
     *
     * @param {object} edge Rail edge descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[][]} Ordered surface-evaluated rail points.
     * @internal
     */
    static sampleLinearExtrusionSurfaceRailEdgePoints(edge, surface, settings) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (surface?.type !== 'linear_extrusion' || curve?.type !== 'bspline_curve') {
            return []
        }

        const startUv = AnalyticGeometry.projectToSurface(surface, edge.start)
        const endUv = AnalyticGeometry.projectToSurface(surface, edge.end)
        const rowTolerance = Math.max(Number(settings?.modelPrecision) || 0, 1e-6)
        const rowV = Math.abs(startUv[1] - endUv[1]) <= rowTolerance ? (startUv[1] + endUv[1]) * 0.5 : null
        if (!Number.isFinite(startUv[0]) || !Number.isFinite(endUv[0]) || !Number.isFinite(rowV)) {
            return []
        }

        const evaluation = PcurveEvaluation.resolveBsplineEvaluation(curve, surface, {
            ...settings,
            forceProjectedCurveOnSurface: true,
            trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
        })
        if (!evaluation) {
            return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
        }

        return PcurveRailSampling.sampleBsplineEdgePointsFromEvaluation(edge, curve, surface, settings, evaluation)
    }

    /**
     * Replaces provisional approximation-pole endpoints with the exact stored-pcurve endpoint values.
     *
     * Cache the endpoint probes before resolving the exact isoparametric line.
     * The generic projection evaluator runs first, so a successful
     * line fit keeps its raw projected endpoints even when the stored line is
     * normalized afterward. Only curved approximations use their final sampled endpoints.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} settings Meshing settings.
     * @param {{parameter?: number, uv?: number[]}[]} samples Evaluated curve-on-surface samples.
     * @param {object|null} surface Face-local surface.
     * @returns {void}
     * @private
     */
    static #registerStoredPcurveProjectionSampleEndpointUvs(edge, settings, samples, surface) {
        const endpointLinePcurve = (samples ?? []).find((sample) => sample?.pcurve?.endpointLineProjectionState)?.pcurve
        const endpointLineUvs = resolveStoredPcurveEndpointUvs(endpointLinePcurve)
        if (endpointLineUvs) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, endpointLineUvs, surface)
            return
        }

        const parameterizedSamples = (samples ?? []).filter(
            (sample) => Number.isFinite(sample?.parameter) && Array.isArray(sample?.uv) && sample.uv.length >= 2
        )
        if (parameterizedSamples.length < 2) {
            return
        }

        let first = parameterizedSamples[0]
        let last = parameterizedSamples[0]
        for (const sample of parameterizedSamples.slice(1)) {
            if (sample.parameter < first.parameter) {
                first = sample
            }
            if (sample.parameter > last.parameter) {
                last = sample
            }
        }
        const endpoints = [first.uv, last.uv]
        const uvScale = first.pcurve?.parameterScaleFactor
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
            edge,
            settings,
            surface?.type === 'cone' && BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface) !== null
                ? endpoints.map((uv) => (uvScale ? (WorkingUv.read(uv, uvScale) ?? uv) : uv))
                : endpoints,
            surface
        )
    }

    /**
     * Reads the projection continuation of one occurrence without preparing it.
     * @param {object} edge Edge occurrence.
     * @param {Map<number, object[]>} ownerMap Owner map whose projection walk is inspected.
     * @returns {(number[]|null)[]|null|undefined} Projected endpoint UVs, null before they are known, or undefined when the walk never reached the edge.
     */
    static readProjectionContinuation(edge, ownerMap) {
        return BsplineRailSampling.#storedPcurveProjectionWalkStatesByOwnerMap.get(ownerMap)?.get(edge)?.endpointUvs
    }

    /**
     * Resolves the cached traversal state for one generated pcurve occurrence.
     *
     * @param {object} edge Edge descriptor.
     * @param {{edgeOwnerSamplingInputs?: Map<number, {edge?: object}[]>}} settings Meshing settings.
     * @param {object|null} surface Face-local surface used to disambiguate shared edge occurrences.
     * @returns {{reverse: boolean, endpointSeedSources: (object|null)[], endpointUvs: (number[]|null)[]|null}|null} Projection state.
     * @private
     */
    static #resolveStoredPcurveProjectionWalkState(edge, settings, surface = null) {
        const ownerMap = settings?.edgeOwnerSamplingInputs
        if (!(ownerMap instanceof Map)) {
            return null
        }

        let states = BsplineRailSampling.#storedPcurveProjectionWalkStatesByOwnerMap.get(ownerMap)
        if (!states) {
            states = new WeakMap()
            BsplineRailSampling.#storedPcurveProjectionWalkStatesByOwnerMap.set(ownerMap, states)
        }
        if (states.has(edge)) {
            const state = states.get(edge)
            RepeatedWire.visitContinuation(state)
            return state
        }

        const owner = StoredPcurveOwner.findProjectionOwner(edge, ownerMap, surface)
        if (!owner) {
            const state = StoredPcurveOwner.createWalkState(false)
            states.set(edge, state)
            RepeatedWire.visitContinuation(state)
            return state
        }

        const ownerOccurrence = StoredPcurveOwner.findOccurrence(
            owner.facePcurveTransferBoundEdges ?? owner.faceBoundEdges,
            edge,
            (candidate) => candidate === edge || StoredPcurveOwner.orientedEdgeOccurrencesMatch(candidate, edge)
        )
        if (ownerOccurrence && !states.has(ownerOccurrence)) {
            BsplineRailSampling.#populateStoredPcurveProjectionWalkStates(owner, settings, states)
        }
        const state = states.get(ownerOccurrence) ?? null
        if (state) {
            states.set(edge, state)
            RepeatedWire.visitContinuation(state)
        } else {
            // A later wire walk of another owner can still supply this occurrence.
            RepeatedWire.markOpenRead()
        }
        return state
    }

    /**
     * Materializes one predecessor's generated-pcurve endpoints before a dependent edge is sampled.
     *
     * The solver creates missing pcurves during the face-wire healing pass, before meshing asks shared edge
     * owners for split points. JS can encounter an owner through a shared-edge sampling request first,
     * so lazily preparing the predecessor graph here preserves the wire order independently of
     * later face sampling order.
     *
     * Each edge continues only the edge before it, so the unprepared predecessors form a chain. They are projected from the
     * oldest one on: the depth of the calls does not grow with the length of the wire.
     *
     * @param {import('../../periodic/types.mjs').ProjectorContinuation|null|undefined} state Projection state to prepare.
     * @param {object} settings Meshing settings.
     * @returns {void}
     * @private
     */
    static #prepareStoredPcurveProjectionWalkState(state, settings) {
        const open = []
        for (let next = state; BsplineRailSampling.#awaitsProjection(next); next = next.endpointSeedSources?.find(Boolean)?.state) {
            next.preparing = true
            open.push(next)
        }
        if (!open.length) {
            RepeatedWire.readContinuation(state)
            return
        }
        for (const next of open.toReversed()) {
            BsplineRailSampling.#projectWalkState(next, settings)
        }
    }

    /**
     * Tests whether the endpoints of an edge have to be projected before its successor can continue them.
     * @param {import('../../periodic/types.mjs').ProjectorContinuation|null|undefined} state Projection state of the edge.
     * @returns {boolean} Whether the state is neither projected nor in progress and lies on a support with stored projections.
     * @private
     */
    static #awaitsProjection(state) {
        return Boolean(
            state?.edge &&
            !state.endpointUvs &&
            !state.preparing &&
            ['bspline_surface', 'cylinder', 'cone', 'linear_extrusion', 'surface_of_revolution'].includes(state.surface?.type)
        )
    }

    /**
     * Projects the endpoints of one edge, whose predecessor is already projected.
     * @param {import('../../periodic/types.mjs').ProjectorContinuation} state Projection state that receives the endpoint UVs.
     * @param {object} settings Meshing settings.
     * @returns {void}
     * @private
     */
    static #projectWalkState(state, settings) {
        const enclosing = RepeatedWire.beginPreparation(state)
        try {
            const endpointProjectionSeeds = (state.endpointSeedSources ?? [null, null]).map((source) => {
                RepeatedWire.readContinuation(source?.state)
                const sourceUv = source?.state?.endpointUvs?.[source.endpointIndex]
                return Array.isArray(sourceUv) ? WorkingUv.clone(sourceUv) : null
            })
            const curve = AnalyticGeometry.describeCurve(state.edge.curve ?? null)
            // Missing-pcurve healing owns a separate surface adaptor from the later meshing
            // pass. Keep lazy replay from populating the active meshing evaluator's identity caches.
            const projectionSurface = StepGeometryScope.copyForIndependentEvaluation(state.surface)
            if (projectionSurface.type === 'cone' && ['circle', 'line'].includes(curve?.type)) {
                const domain =
                    curve.type === 'circle'
                        ? resolvePeriodicAnalyticEdgeDomain(state.edge, curve, settings)
                        : (TransferredEdgeRange.resolveEdgeParameterRange(state.edge, 'curve') ??
                          [state.edge.start, state.edge.end]
                              .map((point) => CurveGeometry.findClosestParameter(curve, point))
                              .sort((a, b) => a - b))
                const pcurve =
                    domain &&
                    ConeEndpointPcurve.buildOrderedPcurve(curve, projectionSurface, { ...settings, endpointProjectionSeeds }, domain)
                state.endpointUvs = resolveStoredPcurveEndpointUvs(pcurve)
                return
            }
            // The cylinder domain resolver below handles analytic curves. B-splines use the
            // general curve-on-surface path, including pcurve construction's line fitting attempt;
            // returning here would lose the predecessor's UV seed.
            if (projectionSurface.type === 'cylinder' && ['line', 'circle', 'ellipse'].includes(curve?.type)) {
                if (curve?.type === 'ellipse') {
                    const transfer = EllipsePcurveTransfer.prepareOriginal(state.edge, curve)
                    const pcurve = EllipseCylinderPcurve.buildProjectedEdgePcurve(
                        state.edge,
                        curve,
                        projectionSurface,
                        {
                            ...settings,
                            endpointProjectionSeeds,
                            endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(
                                state.edge,
                                settings,
                                state.surface
                            )
                        },
                        transfer
                    )
                    EllipsePcurveTransfer.retainOriginal(
                        state,
                        transfer,
                        state.edge,
                        curve,
                        projectionSurface,
                        settings,
                        endpointProjectionSeeds,
                        pcurve
                    )
                    state.endpointUvs = resolveStoredPcurveEndpointUvs(pcurve)
                    return
                }
                const interval = resolveCylinderPcurveDomain(state.edge, curve, settings)
                if (interval) {
                    const projection = {
                        ...settings,
                        workingCurveDomain: interval.workingCurveDomain,
                        endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(
                            state.edge,
                            settings,
                            state.surface
                        ),
                        endpointProjectionSeeds
                    }
                    const { domain } = interval
                    const pcurve =
                        CylinderEndpointPcurve.buildOrderedPcurve(curve, projectionSurface, domain, projection) ??
                        AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, projectionSurface, projection)
                    state.endpointUvs = resolveStoredPcurveEndpointUvs(pcurve)
                }
                return
            }
            if (projectionSurface.type === 'linear_extrusion' && curve?.type === 'line') {
                const samples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(
                    state.edge,
                    projectionSurface,
                    settings,
                    [state.edge.start, state.edge.end],
                    {
                        reverseProjectionWalk: state.reverse === true,
                        endpointProjectionSeeds:
                            state.edge.curveMatchesEdgeOrientation === false
                                ? endpointProjectionSeeds.slice().reverse()
                                : endpointProjectionSeeds
                    }
                )
                state.endpointUvs = resolveStoredPcurveEndpointUvs(samples[0]?.pcurve)
                return
            }
            if (projectionSurface.type === 'linear_extrusion' && ['circle', 'ellipse'].includes(curve?.type)) {
                const domain = resolvePeriodicAnalyticEdgeDomain(state.edge, curve, settings)
                const pcurve =
                    domain &&
                    AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, projectionSurface, ...domain, {
                        ...settings,
                        endpointProjectionSeeds
                    })
                state.endpointUvs = resolveStoredPcurveEndpointUvs(pcurve)
                return
            }
            if (curve?.type === 'bspline_curve') {
                // Projection fields merged by resolveOwnerEvaluation into its own settings copies.
                const evaluation = PcurveEvaluation.resolveOwnerEvaluation(state.edge, curve, projectionSurface, settings, undefined, {
                    debugEdgeId: state.edge.id ?? null,
                    trimmedDomain: PcurveEvaluation.resolveEdgeTrimmedDomain(state.edge, curve, settings),
                    reverseProjectionWalk: state.reverse === true,
                    endpointProjectionSeeds,
                    endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(
                        state.edge,
                        settings,
                        state.surface
                    )
                })
                const endpointUvs = resolveStoredPcurveEndpointUvs(evaluation?.pcurve)
                if (endpointUvs) {
                    state.endpointUvs = endpointUvs
                }
                if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(state.edge.id ?? '')) {
                    console.error(
                        'DEBUG_PREPARED_BSPLINE_PCURVE_STATE',
                        JSON.stringify({
                            edgeId: state.edge.id ?? null,
                            reverse: state.reverse === true,
                            endpointProjectionSeeds,
                            endpointUvs: state.endpointUvs,
                            pcurveType: evaluation?.pcurve?.type ?? null,
                            pcurveDegree: evaluation?.pcurve?.degree ?? null,
                            pcurveControlPoints: evaluation?.pcurve?.controlPoints ?? null,
                            pcurveDomain: evaluation?.pcurve?.domain ?? null
                        })
                    )
                }
                return
            }

            // The wire context of a revolution projects its lines and circles itself.
            if (!['line', 'circle', 'ellipse'].includes(curve?.type) || projectionSurface.type === 'surface_of_revolution') {
                return
            }

            const analyticSamples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
                state.edge,
                projectionSurface,
                settings,
                [state.edge.start, state.edge.end],
                {
                    endpointProjectionSeeds,
                    reverseProjectionWalk: state.reverse === true
                }
            )
            if (analyticSamples.length !== 2) {
                return
            }

            const storedEndpointUvs = resolveStoredPcurveEndpointUvs(analyticSamples[0]?.pcurve)
            const orientedEndpointUvs = [analyticSamples[0].uv, analyticSamples[1].uv]
            state.endpointUvs =
                storedEndpointUvs ??
                (state.edge.curveMatchesEdgeOrientation === false ? orientedEndpointUvs.slice().reverse() : orientedEndpointUvs)
            if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(state.edge.id ?? '')) {
                console.error(
                    'DEBUG_PREPARED_ANALYTIC_PCURVE_STATE',
                    JSON.stringify({
                        edgeId: state.edge.id ?? null,
                        reverse: state.reverse === true,
                        endpointProjectionSeeds,
                        orientedEndpointUvs,
                        endpointUvs: state.endpointUvs
                    })
                )
            }
        } finally {
            RepeatedWire.endPreparation(state, enclosing)
        }
    }

    /**
     * Applies the endpoint-cache state transitions for all generated pcurves on one face surface.
     *
     * @param {object} owner Face-owner topology record.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @param {WeakMap<object, object>} states Output states by oriented-edge occurrence.
     * @returns {void}
     * @private
     */
    static #populateStoredPcurveProjectionWalkStates(owner, settings, states) {
        settings = resolveFaceRepairSettings(owner, settings)
        const projectedStateByEdgeId = new Map()
        const workingUnitScale = Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1))
        // Line fitting uses the face projector's precision after automatic
        // correction, independently of STEP's original representation uncertainty.
        const surfaceProjectionPrecision =
            Number(settings.workingRepairPrecision) ||
            (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * workingUnitScale
        let cachedEndpoint = null
        let cachedProjectionEndpoints = []
        const transferBounds = owner?.facePcurveTransferBoundEdges ?? owner?.faceBoundEdges ?? []
        for (let boundIndex = 0; boundIndex < transferBounds.length; boundIndex += 1) {
            // STEP face construction composes FACE_SURFACE.same_sense with
            // FACE_BOUND.orientation to orient the topological wire. Opposing senses
            // reverse the child edges during wire repair. The projector must visit
            // each edge in that order because it reuses earlier endpoints.
            // Missing pcurves are projected before wire assignment to surface patches applies topology replacement
            // replacements. Their continuation cache therefore contains the full
            // original curve endpoints, even when meshing later sees split edges.
            const sourceBoundEdges = transferBounds[boundIndex] ?? []
            const faceSameSense = owner?.faceSameSense !== false
            const boundSameSense = owner?.faceBoundSameSenses?.[boundIndex] !== false
            const boundEdges = faceSameSense !== boundSameSense ? sourceBoundEdges.slice().reverse() : sourceBoundEdges
            for (const candidate of boundEdges) {
                RepeatedWire.replaceContinuation(states.get(candidate))
                if (candidate?.pcurve && retainsSuppliedOwnerPcurve(candidate, owner?.surface, settings)) {
                    states.set(candidate, StoredPcurveOwner.createWalkState(false, [null, null], candidate, owner?.surface ?? null))
                    continue
                }

                if (projectedStateByEdgeId.has(candidate?.id)) {
                    states.set(candidate, projectedStateByEdgeId.get(candidate.id))
                    continue
                }

                const endpoints = resolveStoredPcurveCurveEndpoints(candidate, settings, owner?.surface)
                if (!endpoints) {
                    states.set(candidate, StoredPcurveOwner.createWalkState(false, [null, null], candidate, owner?.surface ?? null))
                    continue
                }

                const firstDistance = cachedEndpoint ? CircularRailSampling.pointDistance(cachedEndpoint, endpoints.first) : Infinity
                const lastDistance = cachedEndpoint ? CircularRailSampling.pointDistance(cachedEndpoint, endpoints.last) : Infinity
                const reverse = lastDistance < 1e-7 && firstDistance > lastDistance
                const endpointSeedSources = [endpoints.first, endpoints.last].map((endpoint) => {
                    for (const cached of cachedProjectionEndpoints) {
                        if (
                            PlanarGeometry.squaredDistance3D(cached.point, endpoint) <
                            surfaceProjectionPrecision * surfaceProjectionPrecision
                        ) {
                            return {
                                state: cached.state,
                                endpointIndex: cached.endpointIndex
                            }
                        }
                    }
                    return null
                })
                if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(candidate?.id ?? '')) {
                    console.error(
                        'DEBUG_PROJECTED_PCURVE_CACHE_GRAPH',
                        JSON.stringify({
                            edgeId: candidate?.id ?? null,
                            endpoints,
                            cachedEndpoint,
                            cachedProjectionEndpoints: cachedProjectionEndpoints.map((cached) => ({
                                point: cached.point,
                                endpointIndex: cached.endpointIndex,
                                endpointUvs: cached.state?.endpointUvs ?? null
                            })),
                            endpointSeedSourceIndexes: endpointSeedSources.map((source) => source?.endpointIndex ?? null)
                        })
                    )
                }
                const state = StoredPcurveOwner.createWalkState(reverse, endpointSeedSources, candidate, owner?.surface ?? null)
                state.previousProjectionCache = cachedProjectionEndpoints.slice()
                states.set(candidate, state)
                projectedStateByEdgeId.set(candidate.id, state)
                cachedEndpoint = (reverse ? endpoints.first : endpoints.last).slice()
                // Cache the last point visited first. A reversed walk ends at the curve's first
                // parameter. On a closed curve, the two endpoints coincide in 3D but can
                // occupy distinct positions in the periodic parameter plane.
                cachedProjectionEndpoints = reverse
                    ? [
                          { point: endpoints.first.slice(), state, endpointIndex: 0 },
                          { point: endpoints.last.slice(), state, endpointIndex: 1 }
                      ]
                    : [
                          { point: endpoints.last.slice(), state, endpointIndex: 1 },
                          { point: endpoints.first.slice(), state, endpointIndex: 0 }
                      ]
            }
        }
    }
}
