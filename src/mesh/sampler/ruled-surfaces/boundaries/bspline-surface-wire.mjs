import { cloneCurvePolygonPoint } from '../../sampling/curve-polygon-point.mjs'
import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { PcurveWireHealing } from '../../pcurves/wire-healing.mjs'
import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { SharedBsplineWireHealing } from '../../bspline/shared-wire-healing.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { BsplineNodeRegistry } from '../../bspline/node-registry.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../../../brep/transfer/nonperiodic-conic-range.mjs'
import { sampleNonperiodicConicEdgeSamples } from '../../sampling/nonperiodic-conic-edge.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { registerOwnedPcurveSampler } from '../../pcurves/sampler-ownership.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/retained-pcurve-evaluation.mjs'
import { orientClosedAnalyticPolygon } from '../../periodic/closed-analytic-polygon-order.mjs'
import { haveCommonEdgeVertex } from '../../../../brep/topology/wires/edge-common-vertex.mjs'
import { allocateBsplineSurfaceWireReplay } from '../../bspline/wires/allocation.mjs'
import { sampleLineCurveOnSurfaceEdgePoints } from './curve-on-surface-edge-sampling.mjs'
import {
    resolveStoredPcurveEndpointUvs
} from '../../bspline/rails/index.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../../wires/degenerated-surface-wire-edges.mjs'
import { NumericOrder } from '../../../../runtime/numeric-order.mjs'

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

        const healedEdgeSampleChains = EdgeSampleChainUtils.healOrderedWire(
            orderedEdgeSampleChains.map((chain, index) => ({
                ...chain,
                topologyConnected: [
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
            edges,
            ...(globalThis.process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID ? { rawEdgeSampleChains, orderedEdgeSampleChains } : {}),
            healedEdgeSampleChains,
            isOuterWire: options.isOuterWire !== false,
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
     * @returns {object[][]} Parameterized pcurve sample chains.
     */
    static sampleRawPcurveChains(sourceEdges, surface, settings, options = {}) {
        return sourceEdges.map((edge) => {
            const retainedPcurve = options.retainedPcurves?.get(edge)
            if (edge?.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, {
                    repairOnly: options.repairOnly === true,
                    preserveQuadraticIsoProjectionResiduals: options?.preserveQuadraticIsoProjectionResiduals === true,
                    ...(retainedPcurve
                        ? {
                              disableExactIsoUvResolver: true,
                              retainedEvaluation: buildRetainedPcurveEvaluation(retainedPcurve)
                          }
                        : {})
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
                      : RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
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
