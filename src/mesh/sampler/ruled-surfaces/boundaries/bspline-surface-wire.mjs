import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { cloneCurvePolygonPoint, EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { PcurveWireHealing } from '../../pcurves/wire-healing.mjs'
import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { SharedBsplineWireHealing, BsplineNodeRegistry } from '../../bspline/shared-wire-healing.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { sampleNonperiodicConicEdgeSamples } from '../../sampling/projected-line-samples.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { registerOwnedPcurveSampler } from '../../pcurves/wire-pcurves.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/owner-pcurves.mjs'
import { orientClosedAnalyticPolygon } from '../../periodic/wire-domain.mjs'
import { haveCommonEdgeVertex } from '../../../../brep/topology/wires/edge-curves.mjs'
import { allocateBsplineSurfaceWireReplay } from '../../bspline/wires/tolerances.mjs'
import { resolveStoredPcurveEndpointUvs } from '../../bspline/rails/rail-pcurves.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../../wires/degenerated-surface-wire-edges.mjs'
import { NumericOrder, LongLists } from '../../../../runtime/data-utils.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AffineTransform } from '../../../../brep/placement/transforms.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { resolveCurveOrderedFrontierEdges } from '../../triangulation/frontier.mjs'
import { ConeRange } from '../../bands/conical/cone-range.mjs'

/**
 * Splits a straight 3D edge through its retained B-spline-surface pcurve.
 *
 * Curve tessellation starts 3D line with two parameters. Segment refinement evaluates
 * the stored pcurve at those parameters and averages its UV endpoints; it never
 * independently reprojects the 3D vertices or constructs a chord across branches.
 * @param {object} edge Topological line edge.
 * @param {object|null} curve Source-unit line descriptor.
 * @param {object} surface B-spline support in source units.
 * @param {object} settings Transfer precision and meshing settings.
 * @param {{pcurve?: object}} [options={}] Retained wire-scoped pcurve, when available.
 * @returns {number[][]} Shared line polygon in topological orientation.
 */
export function sampleLineCurveOnSurfaceEdgePoints(edge, curve, surface, settings, options = {}) {
    if (curve?.type !== 'line') {
        return []
    }
    const pcurve =
        options.pcurve ??
        AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end])[0]?.pcurve
    // A file can supply one curve for a whole border whose edges use parts of it.
    const domain = pcurve?.edgeDomain ?? pcurve?.domain
    if (!domain?.every(Number.isFinite)) {
        return [edge.start, edge.end]
    }
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(domain, curve, surface, edgeSettings, {
        evaluation: {
            pcurve,
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv: (parameter) =>
                pcurve.type === 'line'
                    ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                    : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        }
    })
    if (edge.curveMatchesEdgeOrientation === false) {
        parameters.reverse()
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const direction = resolveTransferredLineDirection(curve, scale)
    const origin = curve.origin.map((value) => value * scale)
    return parameters.map((parameter, index) => {
        const workingPoint = origin.map((value, axis) => value + parameter * direction[axis])
        const point =
            index === 0
                ? edge.start
                : index === parameters.length - 1
                  ? edge.end
                  : WorkingPoint.retain(
                        workingPoint.map((value) => value / scale),
                        workingPoint,
                        scale
                    )
        // Keep curve tessellation's parameter through later pcurve consumers.
        // Reprojecting even an exact line polygon rounds its midpoint again.
        return BsplineSampleParameters.retainParameter(point, edge.curve, parameter)
    })
}

/** Samples a B-spline support wire and its raw pcurve chains. */
export class BsplineSurfaceWire {
    /**
     * Samples one B-spline surface boundary from retained pcurve chains.
     *
     * The mesher orders generated pcurves in face-local UV space, heals their shared endpoints, and then
     * appends every oriented edge point except its terminal point. Keeping that wire avoids projecting
     * the retained 3D polygon back onto a slightly different surface parameter.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object|null} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {{closePcurveGaps?: boolean, preserveQuadraticIsoProjectionResiduals?: boolean, faceSameSense?: boolean, isOuterWire?: boolean, deferAllocation?: boolean, computedOrientationReversed?: boolean, computedComposeRebuiltReversed?: boolean, preComposeReversed?: boolean, computedOriginalReversed?: boolean, healedPcurveEndpointsOnly?: boolean}} [options={}] Optional STEP wire-fix replay controls.
     * `healedPcurveEndpointsOnly` asks for a shared topology repair wire whose chains carry only each healed 2D curve and its interval endpoints; the
     * caller must read nothing but the pcurves, edges and wire order, and must also set `deferAllocation`.
     * @returns {{classifierLoop: {position: number[], uv: number[]}[], meshBoundaryLoop: {position: number[], uv: number[]}[], constraintEdges: number[][], boundaryConstraintEdges: number[][], lackingPcurveJunctionCount: number}|null} Ordered classifier and mesh-node wire replay.
     * @internal
     */
    static sampleWireReplay(bound, surface, settings, options = {}) {
        const sourceEdges = bound?.edges ?? []
        if (
            surface?.type !== 'bspline_surface' ||
            settings?.directTrimmedBsplineBoundarySampling === true ||
            sourceEdges.length === 0 ||
            sourceEdges.some((edge) => !['B_SPLINE_CURVE_WITH_KNOTS', 'LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA'].includes(edge?.curveType))
        ) {
            return null
        }

        // Meshing orders retained edge polygons, not a minimum number of EDGE_CURVEs.
        // A single periodic edge already supplies a complete closed frontier.
        // Wire ordering orders the wire from 2D curve endpoints, so an endpoint-only request keeps the same order.
        const preparedWire = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
            sourceEdges,
            settings,
            BsplineSurfaceWire.sampleRawPcurveChains,
            { endpointsOnly: options.healedPcurveEndpointsOnly === true && options.deferAllocation === true }
        )
        const sourceEdgeSampleChains = preparedWire ? [] : BsplineSurfaceWire.sampleRawPcurveChains(sourceEdges, surface, settings, options)
        const wireOwner =
            BsplineSurfaceWire.#resolveBsplineSurfaceWireOwner(sourceEdges, surface, settings) ??
            (typeof options?.faceSameSense === 'boolean' ? { faceSameSense: options.faceSameSense } : null)
        const wireReversed = wireOwner ? (wireOwner.faceSameSense !== false) !== (bound?.sameSense !== false) : false
        const shiftedEdgeSampleChains = preparedWire
            ? []
            : BsplineWireShifts.fix(sourceEdges, sourceEdgeSampleChains, surface, settings, wireReversed)
        // Topology repair inserts a degenerate pcurve edge at a surface singularity before
        // Wire gap repair considers bending either of the two incident pcurve endpoints.
        const degeneratedFix =
            preparedWire ?? insertDegeneratedSurfaceWireEdges(sourceEdges, shiftedEdgeSampleChains, surface, settings, wireReversed)
        let edges = degeneratedFix.edges
        const rawEdgeSampleChains = degeneratedFix.chains
        const lackingFix = preparedWire
            ? { ...preparedWire, fixedJunctionCount: preparedWire.fixedJunctionCount ?? 0 }
            : options?.closePcurveGaps === true
              ? PcurveWireHealing.fixOrderedLackingPcurveJunctions(rawEdgeSampleChains, edges, surface, settings)
              : { chains: rawEdgeSampleChains, fixedJunctionCount: 0 }
        edges = lackingFix.edges ?? edges
        const lackingFixedEdgeSampleChains = lackingFix.chains
        const orderedEdgeSampleChains =
            options.preComposeReversed !== undefined
                ? BsplineSurfaceWire.#resolveComposedInnerWireOrder(lackingFixedEdgeSampleChains, options)
                : BsplineSurfaceWire.#resolveBsplineSurfaceWireOrder(
                      edges,
                      lackingFixedEdgeSampleChains,
                      surface,
                      settings,
                      bound?.sameSense,
                      wireOwner,
                      options.computedOrientationReversed ?? preparedWire?.computedOrientationReversed === true,
                      options.computedComposeRebuiltReversed === true
                  )
        if (orderedEdgeSampleChains.length !== edges.length) {
            return null
        }

        const displacement = [0, 1].map((axis) =>
            orderedEdgeSampleChains.reduce((sum, { samples }) => sum + samples.at(-1).uv[axis] - samples[0].uv[axis], 0)
        )
        // The healing joins the closest ends of neighboring pcurves. A wire around a closed surface ends one period beside its start, so
        // its last pcurve has no neighbor there. The first one would get the parameters of another vertex.
        const isRing = [surface.uDomain, surface.vDomain].some(([first, last], axis) => Math.abs(displacement[axis]) > 0.5 * (last - first))
        const healedEdgeSampleChains = EdgeSampleChainUtils.healOrderedWire(
            orderedEdgeSampleChains.map((chain, index) => ({
                ...chain,
                topologyConnected:
                    !(isRing && (index === 0 || index === orderedEdgeSampleChains.length - 1)) &&
                    [
                        orderedEdgeSampleChains[(index + orderedEdgeSampleChains.length - 1) % orderedEdgeSampleChains.length],
                        orderedEdgeSampleChains[(index + 1) % orderedEdgeSampleChains.length]
                    ].every((neighbor) => haveCommonEdgeVertex(edges[chain.sourceIndex], edges[neighbor.sourceIndex], settings))
            }))
        )
        const classifierLoop = []
        for (const chain of healedEdgeSampleChains) {
            for (let sampleIndex = 0; sampleIndex < chain.samples.length - 1; sampleIndex += 1) {
                const sample = chain.samples[sampleIndex]
                classifierLoop.push({
                    ...sample,
                    position: cloneCurvePolygonPoint(sample.position),
                    uv: WorkingUv.clone(sample.uv)
                })
            }
        }

        const wire = {
            computedNaturalBoundaryRequired: preparedWire?.computedNaturalBoundaryRequired === true,
            classifierLoop,
            displacement,
            edges,
            ...(globalThis.process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID ? { rawEdgeSampleChains, orderedEdgeSampleChains } : {}),
            healedEdgeSampleChains,
            isOuterWire: options.isOuterWire !== false,
            isRing,
            lackingPcurveJunctionCount: lackingFix.fixedJunctionCount
        }
        if (options.deferAllocation) {
            return wire
        }
        const registry = BsplineNodeRegistry.createNodeRegistry(
            surface,
            classifierLoop.map((sample) => sample.uv),
            settings
        )
        return registry ? allocateBsplineSurfaceWireReplay(wire, { samples: [], registry }) : null
    }

    /**
     * Builds stored pcurves before wire shifts, singularity repair and shared intersections.
     *
     * @param {object[]} sourceEdges Source edge occurrences in the original wire order.
     * @param {object} surface B-spline support surface.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} [options={}] Optional curve projection controls. Topology repair requests endpoints of supported continuous pcurves.
     *     `polygons` holds the samples of edges that have been divided together with the other faces, in the direction of the edge.
     * @returns {object[][]} Parameterized pcurve sample chains.
     */
    static sampleRawPcurveChains(sourceEdges, surface, settings, options = {}) {
        return sourceEdges.map((edge) => {
            const retainedPcurve = options.retainedPcurves?.get(edge)
            const retainedSamples = options.polygons?.get(edge)
            if (edge?.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, {
                    repairOnly: options.repairOnly === true,
                    preserveQuadraticIsoProjectionResiduals: options?.preserveQuadraticIsoProjectionResiduals === true,
                    ...(retainedPcurve
                        ? {
                              disableExactIsoUvResolver: true,
                              retainedEvaluation: buildRetainedPcurveEvaluation(retainedPcurve)
                          }
                        : {}),
                    ...(retainedSamples ? { retainedSamples, retainedPolygonComplete: true } : {})
                })
            }

            const projectionOptions = {
                retainedPcurve,
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
            }
            if (edge.curveType === 'PARABOLA' || edge.curveType === 'HYPERBOLA') {
                const samples = BsplineSurfaceWire.#sampleNonperiodicConicOnBsplineSurface(edge, surface, settings, projectionOptions, options.repairOnly)
                if (samples.length >= 2) {
                    BsplineSurfaceWire.#registerAnalyticPcurveEndpoints(edge, surface, settings, samples, retainedPcurve)
                }
                return samples
            }
            // Transfer/healing stores a line's pcurve before curve tessellation considers
            // any surface splits. Reuse that same curve throughout this wire traversal.
            const endpointSamples =
                edge.curveType === 'LINE' || options.repairOnly
                    ? AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
                          edge,
                          surface,
                          settings,
                          [edge.start, edge.end],
                          projectionOptions
                      )
                    : null
            if (options.repairOnly && endpointSamples?.length === 2 && endpointSamples[0].pcurve) {
                BsplineSurfaceWire.#registerAnalyticPcurveEndpoints(edge, surface, settings, endpointSamples, retainedPcurve)
                return endpointSamples
            }
            const linePcurve = edge.curveType === 'LINE' ? endpointSamples?.[0]?.pcurve : null
            const amplification = edge.curveType === 'LINE' ? PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings) : null
            const amplified = amplification?.positions
            let positions = amplified
                ? (edge.curveMatchesEdgeOrientation === false ? amplified.toReversed() : amplified).map((point, index) =>
                      index === 0 ? edge.start : index === amplified.length - 1 ? edge.end : point
                  )
                : (linePcurve
                      ? sampleLineCurveOnSurfaceEdgePoints(edge, AnalyticGeometry.describeCurve(edge.curve), surface, settings, { pcurve: linePcurve })
                      : (retainedSamples?.map(({ position }) => position) ??
                        RuledEdgeSampling.sampleEdgePoints(edge, surface, settings, null, retainedPcurve ?? null))
                  ).slice()
            // Edge discretization retains both endpoint parameters of a closed analytic edge.
            // The ordinary loop sampler omits the closing point; restore it before
            // evaluating the stored pcurve so its last interior parameter is not lost.
            if (
                ['CIRCLE', 'ELLIPSE'].includes(edge.curveType) &&
                PlanarGeometry.pointsEqual(edge.start, edge.end) &&
                positions.length > 1 &&
                !PlanarGeometry.pointsEqual(positions.at(-1), edge.end)
            ) {
                positions.push(edge.end)
            }
            positions = orientClosedAnalyticPolygon(edge, positions)
            // Pcurve construction's endpoint cache spans analytic and B-spline edges in the same wire.
            // Its local projection from the previous UV continuation is observable even when a fresh global projection
            // would differ by only a few ulps, because those endpoints bound the NURBS surface seeds.
            const analyticSamples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, positions, {
                ...projectionOptions,
                retainedPcurve: linePcurve ?? retainedPcurve
            })
            if (analyticSamples.length >= 2 && analyticSamples.length === positions.length) {
                BsplineSurfaceWire.#registerAnalyticPcurveEndpoints(edge, surface, settings, analyticSamples, retainedPcurve)
                return analyticSamples
            }
            return positions.map((position) => ({ position, uv: AnalyticGeometry.projectToSurface(surface, position) }))
        })
    }

    /**
     * Evaluates a nonperiodic conic's stored or generated 2D curve at its original edge discretization parameters.
     * A parabola uses transferred length parameters, while a hyperbola retains its dimensionless
     * parameter. Topology repair only needs the oriented endpoints before the full meshing tessellation.
     * @param {object} edge Oriented transferred edge.
     * @param {object} surface B-spline support.
     * @param {object} settings topology repair or meshing settings.
     * @param {object} options Independent pcurve, endpoint seeds and projection direction.
     * @param {boolean} endpointsOnly Whether the shape repair stage only needs the two ends.
     * @returns {object[]} Curve-on-surface samples in oriented edge order.
     */
    static #sampleNonperiodicConicOnBsplineSurface(edge, surface, settings, options, endpointsOnly) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const scale = Number(settings.lengthUnitScale) || 1
        const range = resolveStepNonperiodicConicWorkingRange(edge, curve, scale)
        if (!range.every(Number.isFinite)) {
            return []
        }
        const stored = options.retainedPcurve
            ? buildRetainedPcurveEvaluation(options.retainedPcurve)
            : buildStoredPcurveEvaluation(edge, surface, settings)
        const pcurve =
            stored?.pcurve ??
            RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface) ??
            AnalyticPcurveProjection.buildCurvePcurve(curve, surface, NumericOrder.ascending(range), settings, options)
        const evaluation = stored ?? buildRetainedPcurveEvaluation(pcurve)
        if (!evaluation) {
            return []
        }
        const samples = endpointsOnly
            ? [{ position: edge.start, workingParameter: range[0] }, { position: edge.end, workingParameter: range[1] }]
            : sampleNonperiodicConicEdgeSamples(edge, curve, settings)
        return samples.map(({ position, workingParameter }) => ({
            position,
            parameter: workingParameter,
            pcurve,
            uv: evaluation.evaluateUv(workingParameter)
        }))
    }

    /**
     * Publishes the projected analytic 2D curve endpoints in physical curve order for the next pcurve construction edge.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curveMatchesEdgeOrientation`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {{ position: number[], uv: number[], parameter: number, pcurve: object }[]} samples Samples used by the operation.
     * @param {unknown} retainedPcurve Retained pcurve used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static #registerAnalyticPcurveEndpoints(edge, surface, settings, samples, retainedPcurve) {
        if (retainedPcurve) {
            return
        }
        const endpoints = [samples[0].uv, samples.at(-1).uv]
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
            edge,
            settings,
            resolveStoredPcurveEndpointUvs(samples[0].pcurve) ?? (edge.curveMatchesEdgeOrientation === false ? endpoints.reverse() : endpoints),
            surface
        )
    }

    /**
     * Reconstructs the face-oriented wire traversal for B-spline surface pcurves.
     *
     * Combine the STEP face's same_sense with the bound's orientation. Face traversal then passes a
     * FORWARD face to shape traversal. It constructs ordered wire data from that topological shape
     * wire, then applies wire ordering. A reversed wire reverses both the source edge order
     * and every edge occurrence before the pcurve-order pass. This visit order is observable because
     * mesh boundary repair copies neighboring endpoint UVs onto the current pcurve in place.
     *
     * @param {object[]} edges Source `EDGE_LOOP` edge descriptors.
     * @param {{position: number[], uv: number[], parameter?: number, pcurve?: object|null}[][]} rawEdgeSampleChains Source-order pcurve chains.
     * @param {object} surface Hosting B-spline surface.
     * @param {{edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @param {boolean} boundSameSense STEP face-bound orientation flag.
     * @param {object|null} resolvedOwner Pre-resolved face owner record.
     * @param {boolean} [reverseOrientation=false] Retained face repair relative-wire reversal.
     * @param {boolean} [composeRebuiltReversed=false] Whether to compose rebuilt reversed.
     * @returns {{samples: object[], reversed: boolean, sourceIndex: number}[]} Face-oriented cloned chains.
     * @private
     */
    static #resolveBsplineSurfaceWireOrder(
        edges,
        rawEdgeSampleChains,
        surface,
        settings,
        boundSameSense,
        resolvedOwner = null,
        reverseOrientation = false,
        composeRebuiltReversed = false
    ) {
        const owner = resolvedOwner ?? BsplineSurfaceWire.#resolveBsplineSurfaceWireOwner(edges, surface, settings)
        if (!owner) {
            return EdgeSampleChainUtils.orderConnectedWire(rawEdgeSampleChains)
        }

        const wireReversed = ((owner.faceSameSense !== false) !== (boundSameSense !== false)) !== reverseOrientation
        const faceOrientedChains = rawEdgeSampleChains.map((samples, sourceIndex) => ({ samples, sourceIndex, reversed: false }))
        if (composeRebuiltReversed) {
            // Ordered wire data prepends reversed occurrences; the subsequent
            // Topology replacement reapplies the original parent orientation.
            faceOrientedChains.reverse()
        } else if (wireReversed) {
            faceOrientedChains.reverse()
            for (const chain of faceOrientedChains) {
                chain.samples = chain.samples.slice().reverse()
                chain.reversed = true
            }
        }

        const orderedFaceChains = EdgeSampleChainUtils.orderConnectedWire(faceOrientedChains.map((chain) => chain.samples))
        return orderedFaceChains.map((orderedChain) => {
            const faceChain = faceOrientedChains[orderedChain.sourceIndex]
            return {
                samples: orderedChain.samples,
                reversed: faceChain.reversed !== orderedChain.reversed,
                sourceIndex: faceChain.sourceIndex
            }
        })
    }

    /**
     * Finds the face-owner record for one exact B-spline surface boundary.
     *
     * @param {object[]} edges Boundary edge occurrences.
     * @param {object} surface Hosting B-spline surface.
     * @param {{edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {object|null} Matching face owner.
     * @private
     */
    static #resolveBsplineSurfaceWireOwner(edges, surface, settings) {
        const edgeIds = edges.map((edge) => edge?.id)
        for (const owner of settings?.edgeOwnerSamplingInputs?.get(edgeIds[0]) ?? []) {
            if (owner?.surface?.type !== surface?.type) {
                continue
            }
            const matchingBound = (owner?.faceBoundEdges ?? []).find(
                (boundEdges) => boundEdges?.length === edges.length && boundEdges.every((edge, index) => edge?.id === edgeIds[index])
            )
            if (matchingBound) {
                return owner
            }
        }
        return null
    }

    /**
     * Applies missing seam repair's pre-composition orientation and boundary wire loading reordering.
     * @param {object[][]} chains Transferred pcurve samples in source edge order.
     * @param {object} options Wire-rebuilding and orientation decisions.
     * @returns {object[]} Oriented chains in wire visitation order.
     */
    static #resolveComposedInnerWireOrder(chains, options) {
        const input = chains.map((samples, sourceIndex) => ({ samples, sourceIndex, reversed: false }))
        const originalReversed = options.computedOriginalReversed === true
        // Missing pcurve construction can rebuild a reversed occurrence with its stored edges in
        // reverse order. Boundary wire loading otherwise keeps the original stored order even
        // when the enclosing wire is reversed before composition.
        if (originalReversed && options.computedComposeRebuiltReversed === true) {
            input.reverse()
        }
        if (originalReversed !== (options.preComposeReversed === true)) {
            for (const chain of input) {
                chain.samples = chain.samples.slice().reverse()
                chain.reversed = true
            }
        }
        /**
         * Preserves source indices while replaying wire reordering.
         * @param {object[]} values Values used by the operation.
         * @returns {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], sourceIndex: unknown, reversed: boolean }[]} Value, or null when unavailable.
         */
        const reorder = (values) =>
            EdgeSampleChainUtils.orderConnectedWire(values.map((entry) => entry.samples)).map((chain) => ({
                samples: chain.samples,
                sourceIndex: values[chain.sourceIndex].sourceIndex,
                reversed: values[chain.sourceIndex].reversed !== chain.reversed
            }))
        let result = reorder(input)
        if (options.computedOrientationReversed === true) {
            result = reorder(
                result.toReversed().map((chain) => ({ ...chain, samples: chain.samples.slice().reverse(), reversed: !chain.reversed }))
            )
        }
        return result
    }
}

registerOwnedPcurveSampler(BsplineSurfaceWire.sampleRawPcurveChains)

/** Triangulates the constrained frontier of a cylindrical classifier face. */
export class CylinderClassifierFace {
    /**
     * Triangulates retained cylinder classifier loops with ordered constrained insertion.
     *
     * Curved B-spline rails on cylinders are not constant-V rows, so the simple row zipper is not
     * applicable. The mesher keeps the same boundary samples but triangulates them as a constrained
     * UV polygon instead of a fan-like planar ear clipping pass.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} orientedLoop Positively oriented loop samples.
     * @param {object|null} [settings=null] Meshing settings used by the cylinder range splitter.
     * @param {null} [options=null] Optional overrides for this operation.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered classifier sample or an empty sample.
     */
    static sampleConstrainedCylinderClassifierFace(face, surface, orientedLoop, settings = null, options = null) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (
            surface?.type !== 'cylinder' ||
            edges.some(
                (edge) =>
                    edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' &&
                    edge.curveType !== 'LINE' &&
                    edge.curveType !== 'CIRCLE' &&
                    edge.curveType !== 'ELLIPSE'
            ) ||
            (orientedLoop?.length ?? 0) < 3
        ) {
            return PlanarGeometry.createEmptySample()
        }

        const classifierLoop =
            options?.preserveClassifierUvs === true ? orientedLoop.map(CylinderClassifierFace.#cloneClassifierSample) : CylinderClassifierFace.#unwrapCylinderClassifierLoop(orientedLoop)
        const boundaryUvs = classifierLoop.map((sample) => sample.uv)
        const geometryScale = settings ? CylinderClassifierFace.buildCylinderRangeScale(boundaryUvs, surface, settings) : null
        const constraintEdges = options?.constraintEdges ?? resolveCurveOrderedFrontierEdges(edges, classifierLoop)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, [], {
            constraintMode: 'replay',
            retainReplayState: false,
            boundaryInsertionOrder: 'sum',
            ...(options?.boundaryBaseMode ? { boundaryBaseMode: options.boundaryBaseMode } : {}),
            ...(options?.boundaryBaseUvs ? { boundaryBaseUvs: options.boundaryBaseUvs } : {}),
            ...(constraintEdges ? { constraintEdges } : {}),
            ...(options?.boundaryConstraintEdges ? { constraintBoundaryEdges: options.boundaryConstraintEdges } : {}),
            ...(geometryScale ? { geometryScale } : {})
        })
        // The mesher commits the accepted Delaunay domain. Reprojecting pcurves or choosing
        // another graph to satisfy an n - 2 count discards endpoint and trim semantics.
        if (globalThis.process?.env?.TRACE_CAD_CONSTRAINED_CYLINDER === '1') {
            console.error(
                'TRACE_CONSTRAINED_CYLINDER',
                JSON.stringify({
                    faceId: face?.id ?? null,
                    boundaryCount: boundaryUvs.length,
                    boundaryUvs,
                    classifierUvs: options?.boundaryBaseUvs ?? boundaryUvs,
                    classifierWorkingUvs: (options?.boundaryBaseUvs ?? boundaryUvs).map(
                        (uv) =>
                            WorkingUv.read(uv, [1, geometryScale?.sourceScaleV ?? 1]) ?? [
                                uv[0],
                                uv[1] * (geometryScale?.sourceScaleV ?? 1)
                            ]
                    ),
                    surface,
                    meshingBudget: {
                        linearDeflection: settings?.linearDeflection,
                        faceChordTolerance: settings?.faceChordTolerance,
                        workingLinearDeflection: settings?.workingLinearDeflection,
                        workingDeflectionSource: settings?.workingDeflectionSource,
                        angularDeflection: settings?.angularDeflection,
                        minimumCurveLength: settings?.minimumCurveLength,
                        lengthUnitScale: settings?.lengthUnitScale
                    },
                    workingSurfaceTransform: settings?.workingSurfaceTransform ?? null,
                    geometryScale,
                    constraintEdges,
                    boundaryConstraintEdges: options?.boundaryConstraintEdges ?? null,
                    edgePolygons: options?.edgePolygons ?? null,
                    indices: triangulation.indices
                })
            )
        }
        if (triangulation.positions.length !== orientedLoop.length || triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        return DelaunayTriangles.buildTrimmedSurfacePolygonSample(
            surface,
            face.sameSense,
            classifierLoop,
            triangulation,
            null,
            options?.preserveClassifierUvs === true ? { triangleOrientation: 'parametric-winding' } : null
        )
    }

    /**
     * Builds the face-basis scaling used by the cylinder range splitter.
     *
     * cylindrical parameter subdivision keeps `V` in model units and scales angular `U` by
     * the angular step divided by `max(lengthV, rangeV)`.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {{radius: number}} surface Cylindrical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, lengthUnitScale?: number}} settings Meshing settings.
     * @param {{rangeU: number[], rangeV: number[]}|null} [computedSurfaceBounds=null] Geometric trimmed-surface bounds in working units.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleV: number}} Ordered range scale.
     */
    static buildCylinderRangeScale(boundaryUvs, surface, settings, computedSurfaceBounds = null) {
        const uValues = boundaryUvs.map((uv) => uv[0])
        const vValues = boundaryUvs.map((uv) => uv[1])
        const rangeU = [LongLists.minimum(uValues), LongLists.maximum(uValues)]
        const rangeV = [LongLists.minimum(vValues), LongLists.maximum(vValues)]
        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)), 1e-12)
        const resolvedSamplingSettings = {
            // Radius and both length budgets below are already transferred. Arc angle increment
            // compares them directly with linear tolerance in those same units.
            angularDeflection: settings.angularDeflection,
            // Reset receives the transferred face budget directly. Converting it back
            // through document units can change arc angle increment across an acos rounding tie.
            linearDeflection:
                Number.isFinite(Number(settings?.workingLinearDeflection)) &&
                Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
                    ? Number(settings.workingLinearDeflection)
                    : Math.max(Number(settings?.linearDeflection) || 0, 0) * workingUnitScale,
            minimumCurveLength:
                Number.isFinite(Number(settings?.workingMinimumCurveLength)) &&
                Number(settings?.workingMinimumCurveLengthSource) === Number(settings?.minimumCurveLength)
                    ? Number(settings.workingMinimumCurveLength)
                    : Math.max(Number(settings?.minimumCurveLength) || 0, 0) * workingUnitScale
        }
        // Cylindrical range initialization uses face deflection after
        // Mesh deflection raises it to twice maximum face tolerance. Edge tessellation
        // and the requested minimum mesh size retain their independent, original budgets.
        const faceLinearDeflection = Number(settings?.faceChordTolerance)
        // An unchanged source-unit threshold must retain its original working scalar:
        // dividing and multiplying by the unit factor can increase it by one ULP.
        if (Number.isFinite(faceLinearDeflection) && faceLinearDeflection > Number(settings?.linearDeflection)) {
            resolvedSamplingSettings.linearDeflection = Math.max(resolvedSamplingSettings.linearDeflection, faceLinearDeflection * workingUnitScale)
        }
        if (Number.isFinite(settings?.workingFaceLinearDeflection)) {
            resolvedSamplingSettings.linearDeflection = settings.workingFaceLinearDeflection
        }
        const angularStep = Math.max(CircularRailSampling.resolveArcAngularStep(surface.radius * workingUnitScale, resolvedSamplingSettings), 1e-12)
        const workingUvs = boundaryUvs.map((uv) => WorkingUv.read(uv, [1, workingUnitScale]) ?? [uv[0], uv[1] * workingUnitScale])
        const domainBoundsU = [LongLists.minimum(workingUvs.map((uv) => uv[0])), LongLists.maximum(workingUvs.map((uv) => uv[0]))]
        const domainBoundsV = [LongLists.minimum(workingUvs.map((uv) => uv[1])), LongLists.maximum(workingUvs.map((uv) => uv[1]))]
        if (computedSurfaceBounds) {
            CylinderClassifierFace.#updateCylinderDiscreteRange(domainBoundsU, computedSurfaceBounds.rangeU, true)
            CylinderClassifierFace.#updateCylinderDiscreteRange(domainBoundsV, computedSurfaceBounds.rangeV, false)
            rangeU[0] = domainBoundsU[0]
            rangeU[1] = domainBoundsU[1]
            rangeV[0] = domainBoundsV[0] / workingUnitScale
            rangeV[1] = domainBoundsV[1] / workingUnitScale
        }
        const computedVRange = domainBoundsV[1] - domainBoundsV[0]
        const gridLengthV = CylinderClassifierFace.#computeCylinderAxisLengthV(surface, rangeU, workingUnitScale, settings, domainBoundsV)

        return {
            rangeU,
            rangeV,
            domainBoundsU,
            domainBoundsV,
            deltaU: angularStep / Math.max(gridLengthV, computedVRange),
            deltaV: 1,
            sourceScaleV: workingUnitScale,
            angularStep,
            gridLengthV,
            computedVRange
        }
    }

    /**
     * Clones one classifier sample without changing its selected periodic branch.
     *
     * @private
     * @param {{position: number[], uv: number[]}} sample Classifier sample.
     * @returns {{position: number[], uv: number[]}} Cloned sample.
     */
    static #cloneClassifierSample(sample) {
        return {
            ...sample,
            position: WorkingPoint.copy(sample.position, sample.position.slice()),
            uv: WorkingUv.clone(sample.uv)
        }
    }

    /**
     * Restores the continuous periodic branch retained by the ordered cylinder pcurves.
     *
     * wire point collection feeds the ordered pcurve coordinates
     * directly to both the classifier and range splitter. It does not re-center them onto the
     * minimum-span circular interval. Replaying the ordered wire one point at a time therefore keeps a
     * seam-crossing terminal chain on the adjacent `2*pi` branch selected by its preceding point.
     *
     * @param {{position: number[], uv: number[]}[]} loopSamples Ordered cylinder classifier samples.
     * @returns {{position: number[], uv: number[]}[]} Cloned samples on one continuous U branch.
     * @private
     */
    static #unwrapCylinderClassifierLoop(loopSamples) {
        const period = Math.PI * 2
        const halfPeriodTolerance = 1e-12
        const unwrapped = []
        for (const sample of loopSamples) {
            const clonedSample = {
                ...sample,
                position: WorkingPoint.copy(sample.position, sample.position.slice()),
                uv: WorkingUv.clone(sample.uv)
            }
            clonedSample.uv[0] = CylinderClassifierFace.#snapPeriodicCoordinateToSeam(clonedSample.uv[0], period)
            const previousU = unwrapped.at(-1)?.uv?.[0]
            if (Number.isFinite(previousU)) {
                while (clonedSample.uv[0] - previousU > Math.PI - halfPeriodTolerance) {
                    clonedSample.uv[0] -= period
                }
                while (clonedSample.uv[0] - previousU < -Math.PI + halfPeriodTolerance) {
                    clonedSample.uv[0] += period
                }
            }
            unwrapped.push(clonedSample)
        }
        return unwrapped
    }

    /**
     * Snaps floating-point projections of the periodic seam back to an exact period multiple.
     *
     * Cylinder pcurves retain exact seam parameters such as zero. A 3D reprojection can instead
     * produce a value a few ulps to either side of that seam, which changes cocircular Delaunay choices.
     *
     * @param {number} value Periodic coordinate.
     * @param {number} period Surface period.
     * @returns {number} Seam-stable periodic coordinate.
     * @private
     */
    static #snapPeriodicCoordinateToSeam(value, period) {
        const seam = Math.round(value / period) * period
        return Math.abs(value - seam) <= Math.max(Math.abs(period) * 1e-12, 1e-12) ? seam : value
    }

    /**
     * Applies parameter range update against a repaired surface's bounds.
     * A periodic interval retains its first parameter and caps its length; a nonperiodic
     * interval intersects the geometric domain when the two intervals overlap.
     * @param {number[]} discrete Mutable sampled parameter range.
     * @param {number[]} geometric Geometric surface parameter range.
     * @param {boolean} periodic Whether the surface is periodic along this axis.
     * @returns {void}
     * @private
     */
    static #updateCylinderDiscreteRange(discrete, geometric, periodic) {
        if (discrete[0] >= geometric[0] && discrete[1] <= geometric[1]) {
            return
        }
        if (periodic) {
            if (discrete[1] - discrete[0] > geometric[1] - geometric[0]) {
                discrete[1] = discrete[0] + (geometric[1] - geometric[0])
            }
        } else if (discrete[0] < geometric[1] && discrete[1] > geometric[0]) {
            if (geometric[0] > discrete[0]) {
                discrete[0] = geometric[0]
            }
            if (geometric[1] < discrete[1]) {
                discrete[1] = geometric[1]
            }
        }
    }

    /**
     * Estimates the V length from 20 segments in transferred working coordinates.
     *
     * The accumulated length is intentionally evaluated after the unit conversion and occurrence
     * transform. Translation cancellation changes the final few bits, and those bits participate in
     * the cylinder range-splitter Delaunay predicates.
     *
     * @param {{origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number}} surface Cylinder descriptor.
     * @param {number[]} rangeU Local angular parameter range.
     * @param {number} workingUnitScale Source-to-length scale.
     * @param {{workingSurfaceTransform?: number[][]}} settings Meshing placement settings.
     * @param {number[]} domainBoundsV Exact transferred axial range.
     * @returns {number} Accumulated V-axis length.
     * @private
     */
    static #computeCylinderAxisLengthV(surface, rangeU, workingUnitScale, settings, domainBoundsV) {
        const deltaV = 0.05 * (domainBoundsV[1] - domainBoundsV[0])
        const uParameters = [rangeU[0], 0.5 * (rangeU[0] + rangeU[1]), rangeU[1]]
        const origin = surface.origin.map((value) => value * workingUnitScale)
        const radius = surface.radius * workingUnitScale
        const radialVectors = uParameters.map((u) => {
            const [sine, cosine] = Trigonometry.sinCos(u)
            const radialX = radius * cosine
            const radialY = radius * sine
            return surface.xAxis.map((x, index) => x * radialX + surface.yAxis[index] * radialY)
        })
        const { workingSurfaceTransform: placement = AffineTransform.identity() } = settings ?? {}
        /**
         * Evaluates the three cylinder generators in cylinder point evaluation order before applying the occurrence placement.
         * @param {number} v V coordinate in the surface parameter space.
         * @returns {number[][]} Value.
         */
        function pointsAtV(v) {
            return radialVectors.map((radial) => {
                const point = radial.map((value, axis) => value + surface.zAxis[axis] * v + origin[axis])
                return AffineTransform.point(point, placement)
            })
        }
        let previousPoints = pointsAtV(domainBoundsV[0])
        let currentV = domainBoundsV[0] + deltaV
        let accumulatedLength = 0
        for (let slabIndex = 0; slabIndex < 20; slabIndex += 1, currentV += deltaV) {
            const currentPoints = pointsAtV(currentV)
            const firstDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[0], currentPoints[0])
            const secondDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[1], currentPoints[1])
            const thirdDistance = CylinderClassifierFace.#pointDistance3D(previousPoints[2], currentPoints[2])
            accumulatedLength += firstDistance + secondDistance + thirdDistance
            previousPoints = currentPoints
        }
        return accumulatedLength / 3
    }

    /**
     * Measures the Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Point distance.
     * @private
     */
    static #pointDistance3D(first, second) {
        // 3D distance takes sqrt(squared distance), without hypot's rescaling.
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
}

/**
 * Preserves the rectangular trimmed surface created before shell assembly.
 * @param {object[]} wires Wires in face traversal order with `flatMap`.
 * @param {unknown[]} classifier Classifier used by the operation.
 * @param {number} seam Seam used by the operation.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
 * @param {number[]} compositionRangeU Composition range u used by the operation.
 * @returns {{ rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleV: number }} Composed cylinder range scale.
 */
export function buildComposedCylinderRangeScale(wires, classifier, seam, surface, settings, compositionRangeU) {
    const rawWorkingUvs = wires.flatMap((w) =>
        w.chains.flatMap((c) => [
            ...c.samples.map(
                (s) =>
                    WorkingUv.read(s.uv, [1, LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)]) ?? [
                        s.uv[0],
                        s.uv[1] * LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
                    ]
            ),
            ...(c.samples[0].pcurve.controlPoints ?? []).map((point) => [
                point[0],
                point[1] * LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
            ])
        ])
    )
    const lowV = LongLists.minimum(rawWorkingUvs.map((v) => v[1])),
        highV = LongLists.maximum(rawWorkingUvs.map((v) => v[1]))
    const geometryScale = CylinderClassifierFace.buildCylinderRangeScale(
        classifier.map((s) => s.uv),
        surface,
        settings,
        { rangeU: compositionRangeU, rangeV: [lowV, lowV + (highV - lowV)] }
    )
    return geometryScale
}

/**
 * Measures slant-distance cone pcurves before registration.
 * Surface parameter subdivision evaluates the working-unit surface through its occurrence transform.
 * Conical subdivision supplies the surface lattice after the seam amplification pass.
 * @param {object[]} wires Original projected wires before composition.
 * @param {object[]} classifier Oriented classifier samples.
 * @param {object} surface Cone support in document coordinates.
 * @param {object} settings Transfer and meshing settings.
 * @param {number} seam Seam used by the operation.
 * @param {number[]} compositionRangeU Composition range u used by the operation.
 * @returns {object|null} Geometry scale and surface split steps.
 */
export function buildComposedConeRangeScale(wires, classifier, surface, settings, seam, compositionRangeU) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const sourceScaleV = scale / Trigonometry.cos(surface.semiAngle)
    const uvs = classifier.map((sample) => WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV])
    const rangeU = [LongLists.minimum(uvs.map(([u]) => u)), LongLists.maximum(uvs.map(([u]) => u))]
    // Parameter range update retains the sampled lower bound and
    // caps a periodic span against the repaired rectangular surface. Even a
    // few excess ULPs change the subsequent twenty-chord metric.
    const geometricUpper = compositionRangeU[1]
    const geometricSpan = geometricUpper - seam
    if ((rangeU[0] < seam || rangeU[1] > geometricUpper) && rangeU[1] - rangeU[0] > geometricSpan) {
        rangeU[1] = rangeU[0] + geometricSpan
    }
    const rangeV = [LongLists.minimum(uvs.map(([, v]) => v)), LongLists.maximum(uvs.map(([, v]) => v))]
    // Missing seam repair bounds the fictive rectangular support
    // with vf + (SVL - SVF). Parameter range update then clips
    // nonperiodic V against that support, preserving the subtraction/addition.
    const originalVs = wires.flatMap((wire) => wire.chains.flatMap((chain) => chain.samples.map((sample) =>
        (WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV])[1]
    )))
    // UV bounds includes the stored B-spline's pole hull, whose
    // extremum can exceed every tessellation sample before shell assembly.
    for (const wire of wires) {
        for (const chain of wire.chains) {
        const pcurve = chain.samples[0].pcurve
        const workingPcurve = pcurve.workingUnitPcurve
        for (const pole of (workingPcurve ?? pcurve).controlPoints ?? []) {
            originalVs.push(workingPcurve ? pole[1] : pole[1] * sourceScaleV)
        }
    }
    }
    const supportFirst = LongLists.minimum(originalVs)
    const supportLast = supportFirst + (LongLists.maximum(originalVs) - supportFirst)
    if (rangeV[0] < supportLast && rangeV[1] > supportFirst) {
        rangeV[0] = Math.max(rangeV[0], supportFirst)
        rangeV[1] = Math.min(rangeV[1], supportLast)
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingSettings = {
        ...settings,
        // Conical subdivision and seam refinement consume the face budget after
        // Mesh deflection raises it to twice maximum face tolerance, not the edge budget.
        linearDeflection:
            settings.workingFaceLinearDeflection ?? (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
        lengthUnitScale: 1,
        minimumCurveLength: settings.minimumCurveLength * scale,
        supportTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    }
    const steps = ConeRange.splitSteps(workingSurface, workingSettings, rangeU, rangeV)
    if (!steps) {
        return null
    }
    return {
        ...ConeRange.geometryScale(workingSurface, rangeU, rangeV, workingSettings),
        rangeV: rangeV.map((value) => value / sourceScaleV),
        domainBoundsU: rangeU,
        domainBoundsV: rangeV,
        splitSteps: steps,
        sourceScaleV
    }
}
