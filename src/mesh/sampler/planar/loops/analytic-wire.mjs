import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { EdgeSampleChainUtils, EllipseSampleParameters, CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { PlanarAnalyticPcurve, buildPlanarBsplinePcurve } from '../../../../brep/planar/geometry/pcurves.mjs'
import { PlanarEdgeAmplification } from '../edge-amplification.mjs'
import { PlacementTransform, transformDirection } from '../../../../brep/placement/transforms.mjs'
import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-transfer.mjs'
import { CircularOwnerSplits } from '../../pcurves/owner-pcurves.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { SharedEdgeSampling, sampleNonperiodicConicEdgeSamples } from '../../sampling/projected-line-samples.mjs'
import { PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'
import { haveCommonEdgeVertex } from '../../../../brep/topology/wires/edge-curves.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveAnalyticWorkingWireOrder } from '../../wires/mesh-repair-tolerance-map.mjs'

const FULL_PERIOD = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Orders the physical replacement edges retained by topology repair before meshing a planar wire.
 * Replacement pcurves retain their own direction and endpoints; joining them into one sorted
 * parameter array first loses the source arc's periodic traversal and introduces a false closure.
 * @param {object[]} curveChains Source curve-order samples and physical replacement ranges.
 * @param {object[]} edges Source topology edges.
 * @param {boolean} wireReversed Forward-face wire composition.
 * @param {boolean} [preserveReplacementGroups=false] Whether to preserve replacement groups.
 * @param {boolean} [deferHealing=false] Whether to defer healing.
 * @returns {object[]|null} Healed, ordered physical pcurves in increasing parameter order.
 */
export function buildPhysicalPlanarWire(curveChains, edges, wireReversed, preserveReplacementGroups = false, deferHealing = false) {
    let physicalGroups = curveChains.map((chain) => {
        const edge = edges[chain.sourceIndex]
        const ranges = chain.splitSampleRanges ?? [[0, chain.samples.length - 1]]
        const polygons = chain.physicalSampleChains ?? ranges.map(([first, last]) => chain.samples.slice(first, last + 1))
        const pieces = polygons.map((samples) => ({
            sourceIndex: chain.sourceIndex,
            reversed: (edge.curveMatchesEdgeOrientation === false) !== wireReversed,
            samples
        }))
        // Topology replacement flattens the replacement wire in its stored
        // child order. The source edge orientation composes each occurrence's
        // direction; it does not reverse that replacement container's children.
        return pieces
    })
    // Wire initialization prepends children of a reversed wire before
    // Wire ordering sees the forward-face occurrence pcurves.
    if (wireReversed && preserveReplacementGroups) {
        physicalGroups.reverse()
    }
    let physical = physicalGroups.flat()
    if (wireReversed && !preserveReplacementGroups) {
        physical.reverse()
    }
    const ordered = EdgeSampleChainUtils.orderWireIndices(
        physical.map((piece) => (piece.reversed ? piece.samples.slice().reverse() : piece.samples))
    )
    if (ordered.length !== physical.length) {
        return null
    }
    physical = ordered.map((entry) => ({
        ...physical[entry.sourceIndex],
        reversed: physical[entry.sourceIndex].reversed !== entry.reversed
    }))
    for (let index = 0; index < physical.length; index += 1) {
        const current = physical[index]
        const keys = physicalEndpointKeys(current, edges)
        const neighbors = [physical[(index + physical.length - 1) % physical.length], physical[(index + 1) % physical.length]]
        current.topologyConnected = neighbors.every((neighbor) => {
            if (neighbor === current) {
                return keys[0] !== null && keys[0] === keys[1]
            }
            const otherKeys = physicalEndpointKeys(neighbor, edges)
            return keys.some((key) => key !== null && otherKeys.includes(key))
        })
    }
    return deferHealing ? physical : EdgeSampleChainUtils.healOrderedWire(physical)
}

/**
 * Resolves original and replacement vertex identities from retained periodic parameters.
 * @param {object} piece Input piece supplying `samples`, `sourceIndex`.
 * @param {object[]} edges Edges used by the operation.
 * @returns {(string|null)[]} Value, or null when unavailable.
 */
function physicalEndpointKeys(piece, edges) {
    const edge = edges[piece.sourceIndex]
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const reversed = edge.curveMatchesEdgeOrientation === false
    let firstParameter = piece.samples[0].parameter
    let lastParameter = piece.samples.at(-1).parameter
    if (curve?.type === 'circle') {
        const domain = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
        firstParameter = Math.min(domain.startParameter, domain.endParameter)
        lastParameter = Math.max(domain.startParameter, domain.endParameter)
    } else if (curve?.type === 'ellipse') {
        firstParameter = AnalyticGeometry.pointAngleOnEllipse(curve, reversed ? edge.end : edge.start)
        lastParameter = AnalyticGeometry.pointAngleOnEllipse(curve, reversed ? edge.start : edge.end)
    } else if (curve?.type === 'bspline_curve') {
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ?? curve.domain
        firstParameter = range[0]
        lastParameter = range[1]
    }
    const periodic = curve?.type === 'circle' || curve?.type === 'ellipse' || curve?.periodic === true
    const period = curve?.type === 'bspline_curve' ? curve.domain[1] - curve.domain[0] : FULL_PERIOD
    /**
     * Tests endpoint parameters modulo the analytic curve's period.
     * @param {number} a First scalar in the calculation.
     * @param {number} b Second scalar in the calculation.
     * @returns {boolean} Whether the input meets the parameter condition.
     */
    const sharedParameter = (a, b) => {
        const difference = a - b
        return Math.abs(periodic ? difference - Math.round(difference / period) * period : difference) <= PARAMETRIC_COINCIDENCE_TOLERANCE
    }
    return [piece.samples[0], piece.samples.at(-1)].map((sample) => {
        if (sharedParameter(sample.parameter, firstParameter)) {
            const id = reversed ? edge.endVertexId : edge.startVertexId
            return id == null ? null : `vertex:${id}`
        }
        if (sharedParameter(sample.parameter, lastParameter)) {
            const id = reversed ? edge.startVertexId : edge.endVertexId
            return id == null ? null : `vertex:${id}`
        }
        const parameter = periodic ? sample.parameter - Math.round(sample.parameter / period) * period : sample.parameter
        return `split:${edge.id}:${parameter}`
    })
}

/** Samples transferred wires on planar analytic support. */
export class PlanarAnalyticWire {
    /**
     * Retains generated planar pcurves independently of their 3D edge points.
     * The mesher samples the retained curve parameter on the projected pcurve,
     * joins neighboring UV endpoints, then allocates vertices in stored curve order.
     *
     * @param {object} face Single-wire planar face.
     * @param {object} surface Plane descriptor.
     * @param {object} settings Shared edge sampling and occurrence context.
     * @returns {{samples: object[], surface: object, settings: object}|null} Working input, or unavailable pcurve provenance.
     */
    static samplePlanarAnalyticWire(face, surface, settings) {
        if (face.bounds.length !== 1) {
            return null
        }
        const bound = face.bounds[0]
        const edges = bound.edges
        if (
            !edges.length ||
            edges.some((edge) => !['LINE', 'CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
        ) {
            return null
        }
        // Edge loop pcurve validation removes all supplied planar
        // pcurves before pcurve construction projects the authoritative 3D edge. Their
        // presence in STEP must not reject this generated pcurve.
        // Edge discretization tessellates shared 3D curves with the occurrence's meshing
        // parameters, even when an older face dispatch supplies a topology budget.
        settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const scale = Number(settings.lengthUnitScale) || 1
        const surfaceTransform = settings.workingSurfaceTransform ?? BsplineRangeScale.buildWorkingRangeTransform(settings.supportTransform, scale)
        const curveChains = []
        let analyticEdges = []
        for (let sourceIndex = 0; sourceIndex < edges.length; sourceIndex += 1) {
            const edge = edges[sourceIndex]
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            if (circle?.type === 'bspline_curve') {
                const scale = Number(settings.lengthUnitScale) || 1
                const retained = SharedEdgeSampling.sampleAmplifiedBsplineEdgeSamples(edge, surface, settings)
                // A positions-only polygon may come from another meshing budget and
                // cannot supply retained parameters by inverse projection.
                // Reuse explicit edge refinement parameters or discretize the 3D edge.
                const sampled =
                    retained.length >= 2
                        ? retained
                        : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, { ...settings, edgePointOverrides: null })
                const splitChains = sampled.computedSplitSampleChains
                const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ?? circle.domain
                const joined = splitChains && PlanarAnalyticWire.#joinParts(splitChains, circle, range)
                const curveOrder = joined?.samples ?? sampled.toSorted((first, second) => first.parameter - second.parameter)
                if (curveOrder.length < 2 || curveOrder.some((sample) => !Number.isFinite(sample.parameter))) {
                    return null
                }
                const projected = buildPlanarBsplinePcurve(
                    { ...circle, controlPoints: circle.controlPoints.map((point) => point.map((coordinate) => coordinate * scale)) },
                    { ...surface, origin: surface.origin.map((coordinate) => coordinate * scale) },
                    { adaptorBounds: [curveOrder[0].parameter, curveOrder.at(-1).parameter] }
                )
                // Shape traversal checks the stored pcurve, not just its sampled UVs.
                // Keep its coefficients in the same working units as analytic
                // neighboring edges before wire-order and endpoint healing.
                const samples = curveOrder.map((sample) => ({
                    ...sample,
                    uv: projected.evaluateUv(sample.parameter),
                    pcurve: projected.pcurve
                }))
                curveChains.push({
                    sourceIndex,
                    samples,
                    splitSampleRanges: joined?.splitSampleRanges,
                    physicalSampleChains: splitChains?.map((chain) => {
                        // Each replacement edge owns a separate adaptor. Local position evaluation
                        // is selected at its cut vertex, even inside the full curve.
                        const childProjection = buildPlanarBsplinePcurve(
                            { ...circle, controlPoints: circle.controlPoints.map((point) => point.map((coordinate) => coordinate * scale)) },
                            { ...surface, origin: surface.origin.map((coordinate) => coordinate * scale) },
                            { adaptorBounds: [chain[0].parameter, chain.at(-1).parameter] }
                        )
                        return chain.map((sample) => ({
                            ...sample,
                            uv: childProjection.evaluateUv(sample.parameter),
                            pcurve: childProjection.pcurve
                        }))
                    })
                })
                analyticEdges.push({
                    pcurve: { ...projected, type: 'bspline_curve', degree: circle.degree, knotVector: circle.knotVector },
                    first: samples[0].parameter,
                    last: samples.at(-1).parameter,
                    reversed: edge.curveMatchesEdgeOrientation === false
                })
                continue
            }
            const lineRange = circle?.type === 'line' ? transferParametricEdge(edge, settings, circle).range : null
            const pcurve = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(circle, surface, settings, {
                adaptorBounds: lineRange ?? transferParametricEdge(edge, settings, circle).range
            })
            if (!pcurve) {
                return null
            }
            if (circle?.type === 'hyperbola' || circle?.type === 'parabola') {
                const parameterScale = circle.type === 'parabola' ? Number(settings.lengthUnitScale) || 1 : 1
                const samples = sampleNonperiodicConicEdgeSamples(edge, circle, settings)
                    .map((sample) => ({
                        ...sample,
                        parameter: sample.parameter * parameterScale,
                        uv: pcurve.evaluateUv(sample.parameter * parameterScale)
                    }))
                    .sort((first, second) => first.parameter - second.parameter)
                if (samples.length < 2) {
                    return null
                }
                curveChains.push({ sourceIndex, samples })
                analyticEdges.push({
                    pcurve,
                    first: samples[0].parameter,
                    last: samples.at(-1).parameter,
                    reversed: edge.curveMatchesEdgeOrientation === false
                })
                continue
            }
            if (circle?.type === 'line') {
                let samples = [edge.start, edge.end]
                    .map((position, index) => {
                        const parameter = lineRange[edge.curveMatchesEdgeOrientation === false ? 1 - index : index]
                        return { position, parameter, uv: pcurve.evaluateUv(parameter) }
                    })
                    .sort((first, second) => first.parameter - second.parameter)
                const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
                if (amplification?.positions) {
                    const endpoints = [samples[0].position, samples.at(-1).position]
                    samples = amplification.parameters.map((parameter, index) => ({
                        parameter,
                        position:
                            index === 0
                                ? endpoints[0]
                                : index === amplification.parameters.length - 1
                                  ? endpoints[1]
                                  : amplification.positions[index],
                        uv: pcurve.evaluateUv(parameter)
                    }))
                }
                curveChains.push({ sourceIndex, samples, ...(surfaceTransform?.uniformScale !== undefined ? { lineRange, pcurve } : {}) })
                analyticEdges.push({
                    pcurve,
                    first: samples[0].parameter,
                    last: samples.at(-1).parameter,
                    reversed: edge.curveMatchesEdgeOrientation === false
                })
                continue
            }
            if (circle?.type === 'ellipse') {
                const chain = PlanarAnalyticWire.#sampleRetainedPlanarEllipsePcurve(edge, circle, surface, settings, pcurve)
                if (!chain) {
                    return null
                }
                curveChains.push({ sourceIndex, ...chain })
                analyticEdges.push({
                    pcurve,
                    first: chain.samples[0].parameter,
                    last: chain.samples.at(-1).parameter,
                    reversed: edge.curveMatchesEdgeOrientation === false
                })
                continue
            }
            const parameterBounds = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
            const firstParameter = Math.min(parameterBounds.startParameter, parameterBounds.endParameter)
            const lastParameter = Math.max(parameterBounds.startParameter, parameterBounds.endParameter)
            let points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            if (
                !points.computedSplitSampleChains &&
                points.some((position) => {
                    const parameter = CircleSampleParameters.getRetainedParameter(position, circle)
                    return parameter === null || parameter < firstParameter - 1e-9 || parameter > lastParameter + 1e-9
                })
            ) {
                // A geometric-only polygon cannot recover the stored pcurve parameters.
                // Reproduce curve tessellation's range walk and owner refinement.
                const range = parameterBounds
                const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, Math.abs(range.sweep), settings)
                points = CircularOwnerSplits.refineCircularEdgeSamplesByOwnerSurfaces(
                    edge,
                    settings,
                    AnalyticCurveTessellation.sampleCircleWithCount(
                        circle,
                        edge.start,
                        count,
                        false,
                        edge.end,
                        range.sweep,
                        count,
                        range.startParameter,
                        range.endParameter
                    )
                )
            }
            if (points.length < 2) {
                return null
            }
            const splitChains = points.computedSplitSampleChains
            const physicalSampleChains = PlanarAnalyticWire.#projectPhysicalChains(splitChains, pcurve)
            const joined = splitChains && PlanarAnalyticWire.#joinParts(physicalSampleChains, circle, [firstParameter, lastParameter])
            const samples = joined?.samples ?? []
            if (!splitChains) {
                for (const position of points) {
                    const parameter = CircleSampleParameters.getRetainedParameter(position, circle)
                    if (parameter === null) {
                        return null
                    }
                    samples.push({ position, parameter, uv: pcurve.evaluateUv(parameter) })
                }
                samples.sort((first, second) => first.parameter - second.parameter)
            }
            if (!splitChains && edge.startVertexId === edge.endVertexId) {
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
                const lastParameter = Math.max(range.startParameter, range.endParameter)
                if (samples.at(-1).parameter < lastParameter) {
                    samples.push({ position: edge.end, parameter: lastParameter, uv: pcurve.evaluateUv(lastParameter) })
                }
            }
            curveChains.push({
                sourceIndex,
                samples,
                splitSampleRanges: joined?.splitSampleRanges ?? points.computedSplitSampleRanges,
                physicalSampleChains
            })
            analyticEdges.push({
                pcurve,
                first: samples[0].parameter,
                last: samples.at(-1).parameter,
                reversed: edge.curveMatchesEdgeOrientation === false
            })
        }
        // Shape traversal orders the forward face's pcurves before mesh repair and
        // Mesh generation visit them. A cyclic shift changes endpoint UV ownership.
        const wireReversed = PlanarWireReversal.resolveWireReversal(face, bound)
        const faceChains = curveChains.map((chain) => ({
            ...chain,
            reversed: (edges[chain.sourceIndex].curveMatchesEdgeOrientation === false) !== wireReversed,
            samples:
                (edges[chain.sourceIndex].curveMatchesEdgeOrientation === false) !== wireReversed
                    ? chain.samples.slice().reverse()
                    : chain.samples
        }))
        if (wireReversed) {
            faceChains.reverse()
        }
        const ordered = EdgeSampleChainUtils.orderWireIndices(faceChains.map((chain) => chain.samples))
        if (ordered.length !== edges.length) {
            return null
        }
        const wireEdgeOrder = ordered.map((chain) => ({
            sourceIndex: faceChains[chain.sourceIndex].sourceIndex,
            reversed: faceChains[chain.sourceIndex].reversed !== chain.reversed
        }))
        const healed = PlanarAnalyticWire.#healRetainedPhysicalCurveChains(curveChains, wireEdgeOrder, wireReversed, edges, face.id, surface, surfaceTransform, settings)
        let wireOpen = healed.wireOpen
        const chains = []
        for (const chain of healed) {
            chains[chain.sourceIndex] =
                edges[chain.sourceIndex].curveMatchesEdgeOrientation === false ? chain.samples.slice().reverse() : chain.samples
        }
        const healedBySource = new Map(healed.map((chain) => [chain.sourceIndex, chain.samples]))
        let samples = wireEdgeOrder.flatMap(({ sourceIndex, reversed }) => {
            const chain = healedBySource.get(sourceIndex)
            return (reversed ? chain.slice().reverse() : chain).slice(0, -1)
        })
        // Orientation repair precedes physical intersection replacement. Classifying
        // split child midpoints here changes topology repair's relative wire decision.
        const orientationEdges = analyticEdges
        if (curveChains.some((chain) => (chain.splitSampleRanges?.length ?? 0) > 1)) {
            const sourceOwner = (settings.edgeOwnerSamplingInputs?.get(edges[0].id) ?? [])
                .filter((owner) => owner.faceBoundLoopIds?.includes(bound.sourceLoopId))
                .toSorted((a, b) => a.faceTransferOrder - b.faceTransferOrder)[0]
            const sourceBoundIndex = sourceOwner?.faceBoundLoopIds?.indexOf(bound.sourceLoopId) ?? -1
            const sourceEdges = sourceOwner?.faceBoundEdges?.[sourceBoundIndex] ?? []
            const sharedRepairReversed =
                sourceOwner &&
                sourceOwner.faceId !== face.id &&
                (sourceOwner.faceBoundFirstTransferWireShifted?.[sourceBoundIndex] ||
                    sourceEdges.some((edge) => !edge.pcurve && edge.transferredOwnerPcurve)) &&
                (sourceOwner.faceTransferSameSense !== false) !== (sourceOwner.faceBoundTransferSenses[sourceBoundIndex] !== false)
            const orientationRepaired = sharedRepairReversed && bound.shellWireReversed === true
            let physical = buildPhysicalPlanarWire(
                curveChains,
                edges,
                wireReversed !== orientationRepaired,
                sharedRepairReversed,
                orientationRepaired
            )
            if (!physical) {
                return null
            }
            if (orientationRepaired) {
                physical.reverse()
                for (const piece of physical) {
                    piece.reversed = !piece.reversed
                }
                physical = EdgeSampleChainUtils.healOrderedWire(physical)
            }
            wireOpen = physical.some((piece) => piece.topologyConnected === false)
            samples = physical.flatMap((piece) => (piece.reversed ? piece.samples.slice().reverse() : piece.samples).slice(0, -1))
            Object.defineProperty(samples, 'physicalEdgeChains', { value: physical })
            analyticEdges = physical.map((piece) => ({
                pcurve: analyticEdges[piece.sourceIndex].pcurve,
                first: piece.samples[0].parameter,
                last: piece.samples.at(-1).parameter,
                reversed: piece.reversed !== wireReversed
            }))
            if (wireReversed) {
                analyticEdges.reverse()
            }
        }
        Object.defineProperty(samples, 'edgeSampleChains', { value: chains })
        Object.defineProperty(samples, 'wireEdgeOrder', { value: wireEdgeOrder })
        Object.defineProperty(samples, 'edgeSplitSampleRanges', { value: curveChains.map((chain) => chain.splitSampleRanges ?? null) })
        return {
            samples,
            analyticEdges,
            orientationEdges,
            wireOpen,
            surface: { ...surface, origin: surface.origin.map((value) => value * scale) },
            settings: {
                ...settings,
                lengthUnitScale: 1,
                supportTransform: surfaceTransform,
                workingSurfaceTransform: surfaceTransform
            }
        }
    }

    /**
     * Evaluates an ellipse's stored planar pcurve at authoritative edge-discretization parameters.
     * @param {object} edge Source edge with topological closure and optional retained interval.
     * @param {object} ellipse Original analytic ellipse descriptor.
     * @param {object} surface Plane descriptor.
     * @param {object} settings Occurrence and shared-edge settings.
     * @param {object} pcurve Projected analytic pcurve in working coordinates.
     * @returns {{samples:object[], splitSampleRanges:number[][]|undefined}|null} Curve-ordered samples.
     */
    static #sampleRetainedPlanarEllipsePcurve(edge, ellipse, surface, settings, pcurve) {
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
        const physicalSampleChains = PlanarAnalyticWire.#projectPhysicalChains(points.computedSplitSampleChains, pcurve)
        if (physicalSampleChains) {
            const range = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
            return { ...PlanarAnalyticWire.#joinParts(physicalSampleChains, ellipse, range), physicalSampleChains }
        }
        const samples = points
            .map((position) => {
                const parameter = EllipseSampleParameters.getRetainedParameter(position, ellipse)
                return { position, parameter, uv: pcurve.evaluateUv(parameter) }
            })
            .sort((first, second) => first.parameter - second.parameter)
        if (samples.length < 2 || samples.some((sample) => !Number.isFinite(sample.parameter))) {
            return null
        }
        if (edge.startVertexId != null && edge.startVertexId === edge.endVertexId) {
            const [first, last] = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
            // Polygon rings omit coincident terminal XYZ. Edge record retains
            // both endpoints of the increasing curve interval until UV registration.
            // A reversed ring omits the lower endpoint rather than the upper one.
            if (samples[0].parameter > first) {
                samples.unshift({ position: edge.start, parameter: first, uv: pcurve.evaluateUv(first) })
            }
            if (samples.at(-1).parameter < last) {
                samples.push({ position: edge.end, parameter: last, uv: pcurve.evaluateUv(last) })
            }
        }
        return { samples, splitSampleRanges: points.computedSplitSampleRanges }
    }

    /**
     * Joins the polygons of the parts of a divided edge. A part behind the closing point of its curve states its parameters in the natural
     * turn of the curve. The joined polygon continues them from part to part, so that its ends give the range of the whole edge.
     * @template {{parameter: number}} T
     * @param {T[][]} chains Polygon of each part, in the direction of the curve.
     * @param {object} curve Curve of the edge.
     * @param {number[]} range Parameters at both ends of the whole edge.
     * @returns {{samples: T[], splitSampleRanges: number[][]}} Joined polygon, and the first and last node of each part.
     * @private
     */
    static #joinParts(chains, curve, range) {
        const samples = []
        const splitSampleRanges = chains.map((chain) => {
            const turns = PeriodicReplacementRange.measureTurns(curve, (chain[0].parameter + chain.at(-1).parameter) / 2, range)
            let first = samples.length
            for (const sample of chain) {
                const parameter = sample.parameter + turns
                if (parameter === samples.at(-1)?.parameter) {
                    // Both parts contain their common vertex.
                    first = Math.min(first, samples.length - 1)
                } else {
                    samples.push(turns ? { ...sample, parameter } : sample)
                }
            }
            return [first, samples.length - 1]
        })
        return { samples, splitSampleRanges }
    }

    /**
     * Projects independent replacement polygons without merging their endpoint parameters.
     * Edge range copy may represent a shared vertex by different low bits on its two edges.
     * @param {object[][]|undefined} chains Retained per-replacement 3D polygons.
     * @param {object} pcurve Stored planar pcurve evaluator.
     * @returns {object[][]|undefined} Physical polygons in their original replacement order.
     * @private
     */
    static #projectPhysicalChains(chains, pcurve) {
        return chains?.map((chain) =>
            chain.map(({ position, parameter, curveParameterValue }) => ({
                position,
                parameter,
                uv: pcurve.evaluateUv(curveParameterValue ?? parameter)
            }))
        )
    }

    /**
     * Heals each retained replacement edge as a separate pcurve occurrence.
     * Mesh repair has distinct single-edge and two-edge endpoint ownership rules;
     * collapsing a split circle first incorrectly applies its single-edge closure.
     * @param {object[]} curveChains Original curve-ordered samples and physical split ranges.
     * @param {object[]} wireEdgeOrder Stored forward-face edge occurrences.
     * @param {boolean} wireReversed Whether transfer reverses physical replacement order.
     * @param {object[]} edges Original source edges with topological vertex identities.
     * @param {number} faceId Source identity for opt-in diagnostics.
     * @param {object} surface Source-unit plane carrying the stored pcurves.
     * @param {number[][]|null} surfaceTransform Working-space occurrence location.
     * @param {object} settings Meshing and working-unit settings.
     * @returns {object[]} Healed original-edge chains, preserving each physical endpoint's UV owner.
     */
    static #healRetainedPhysicalCurveChains(curveChains, wireEdgeOrder, wireReversed, edges, faceId, surface, surfaceTransform, settings) {
        const physical = wireEdgeOrder.flatMap(({ sourceIndex }) => {
            const chain = curveChains[sourceIndex]
            const ranges = chain.splitSampleRanges ?? [[0, chain.samples.length - 1]]
            const pieces = ranges.map(([first, last]) => ({ sourceIndex, first, samples: chain.samples.slice(first, last + 1) }))
            return wireReversed ? pieces.reverse() : pieces
        })
        // Shape traversal checks the expanded physical wire, independently of the
        // per-curve allocation order retained by the original source-edge metadata.
        const physicalOrder = resolveAnalyticWorkingWireOrder(
            physical.map((piece) =>
                wireEdgeOrder.find((entry) => entry.sourceIndex === piece.sourceIndex).reversed
                    ? piece.samples.slice().reverse()
                    : piece.samples
            ),
            false
        )
        if (physicalOrder) {
            const ordered = physicalOrder.map((index) => physical[index])
            physical.splice(0, physical.length, ...ordered)
        }
        if (globalThis.process?.env?.TRACE_CAD_PLANAR_HEALER_ORDER_FACE === String(faceId)) {
            console.error(
                'TRACE_PLANAR_HEALER_ORDER',
                JSON.stringify({
                    faceId,
                    wireReversed,
                    wireEdgeOrder: wireEdgeOrder.map((entry) => ({ ...entry, edgeId: edges[entry.sourceIndex].id })),
                    physicalOrder,
                    physicalEdges: physical.map((piece) => ({
                        edgeId: edges[piece.sourceIndex].id,
                        endpoints: [piece.samples[0].uv, piece.samples.at(-1).uv]
                    }))
                })
            )
        }
        physical.forEach((piece, index) => {
            const previous = physical[(index + physical.length - 1) % physical.length]
            const next = physical[(index + 1) % physical.length]
            const keys = PlanarAnalyticWire.#physicalEndpointKeys(piece, curveChains, edges)
            const previousKeys = PlanarAnalyticWire.#physicalEndpointKeys(previous, curveChains, edges)
            const nextKeys = PlanarAnalyticWire.#physicalEndpointKeys(next, curveChains, edges)
            if ([...keys, ...previousKeys, ...nextKeys].some((key) => key === null)) {
                return
            }
            /**
             * Computes shares vertex for analytic wire.
             * @param {object} neighbor Input neighbor supplying `sourceIndex`.
             * @returns {boolean} Whether the operation succeeds.
             */
            const sharesVertex = (neighbor) => {
                if (neighbor === piece) {
                    return keys[0] === keys[1]
                }
                const neighborKeys = PlanarAnalyticWire.#physicalEndpointKeys(neighbor, curveChains, edges)
                return (
                    keys.some((key) => key !== null && neighborKeys.includes(key)) ||
                    (piece.sourceIndex !== neighbor.sourceIndex &&
                        haveCommonEdgeVertex(edges[piece.sourceIndex], edges[neighbor.sourceIndex], settings))
                )
            }
            piece.topologyConnected = sharesVertex(previous) && sharesVertex(next)
        })
        // Shape traversal orders the underlying unmodified pcurve ranges. Edge discretization's located
        // polygon parameters enter the wire only after ordering, immediately before mesh repair.
        if (surfaceTransform?.uniformScale !== undefined) {
            for (const chain of curveChains) {
                if (chain.lineRange) {
                    PlanarAnalyticWire.#adjustLocatedLineParameters(chain, surface, surfaceTransform, Number(settings.lengthUnitScale) || 1)
                }
            }
        }
        const healedPhysical = EdgeSampleChainUtils.healOrderedWire(physical)
        const healed = curveChains.map((chain) => ({ ...chain, samples: chain.samples.slice() }))
        for (const piece of healedPhysical) {
            piece.samples.forEach((sample, offset) => {
                healed[piece.sourceIndex].samples[piece.first + offset] = sample
            })
        }
        const result = wireEdgeOrder.map(({ sourceIndex }) => healed[sourceIndex])
        Object.defineProperty(result, 'wireOpen', {
            value: healedPhysical.some((piece) => piece.topologyConnected === false)
        })
        return result
    }

    /**
     * Resolves original vertices and retained split vertices without inferring identity from XYZ.
     * @param {object} piece Input piece supplying `sourceIndex`, `first`, `samples`.
     * @param {unknown[]} curveChains Curve chains used by the operation.
     * @param {object[]} edges Edges used by the operation.
     * @returns {(string|null)[]} Value, or null when unavailable.
     */
    static #physicalEndpointKeys(piece, curveChains, edges) {
        const chain = curveChains[piece.sourceIndex]
        const edge = edges[piece.sourceIndex]
        const reversed = edge.curveMatchesEdgeOrientation === false
        const firstVertex = reversed ? edge.endVertexId : edge.startVertexId
        const lastVertex = reversed ? edge.startVertexId : edge.endVertexId
        return [piece.first, piece.first + piece.samples.length - 1].map((index) => {
            if (index === 0) {
                return firstVertex == null ? null : `vertex:${firstVertex}`
            }
            if (index === chain.samples.length - 1) {
                return lastVertex == null ? null : `vertex:${lastVertex}`
            }
            return `split:${edge.id}:${chain.samples[index].parameter}`
        })
    }

    /**
     * Edge flag validation compares the 3D edge curve
     * transformed interval with the stored plane pcurve. With edge range alignment cleared, each
     * discrete 3D curve point goes through edge parameter evaluator's bounded line projection.
     * @param {object} chain Source-ordered 3D curve samples, working interval and stored line pcurve.
     * @param {object} plane Source-unit plane.
     * @param {number[][]} matrix Located occurrence with its separate signed scale.
     * @param {number} unit Source-to-working unit conversion.
     * @returns {void}
     */
    static #adjustLocatedLineParameters(chain, plane, matrix, unit) {
        const { lineRange: range, pcurve, samples } = chain
        const factor = Math.abs(matrix.uniformScale)
        if (pcurve.type !== 'line' || range.every((parameter) => Math.abs(parameter * factor - parameter) < 1e-9)) {
            return
        }

        // Line extraction from a curve on a surface lifts the 2D curve origin and derivative through the
        // raw plane's first derivative. 3D line normalizes its direction before topological geometry adaptor applies the location.
        const uv = pcurve.evaluateUv(0)
        const localOrigin = plane.origin.map((value, i) => uv[0] * plane.xAxis[i] + uv[1] * plane.yAxis[i] + value * unit)
        const origin = PlacementTransform.transformPlacedPoint(localOrigin, matrix)
        const vector = plane.xAxis.map((x, i) => x * pcurve.direction[0] + plane.yAxis[i] * pcurve.direction[1])
        const magnitude = Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
        const axis = transformDirection(vector.map((value) => value / magnitude), matrix)
        let current = range[0]
        let found = current
        for (const sample of samples) {
            const previous = found
            const parameter = range[0] + (sample.parameter - range[0])
            found += parameter - current
            current = parameter
            const position =
                WorkingPoint.readRegistered(sample.position, unit, matrix) ??
                PlacementTransform.transformPlacedPoint(WorkingPoint.read(sample.position, unit) ?? sample.position.map((value) => value * unit), matrix)
            const residual = position.map((value, i) => value - origin[i])
            const projection = axis[0] * residual[0] + axis[1] * residual[1] + axis[2] * residual[2]
            // Analytic point-to-curve distance extrema admits the line foot within linear tolerance of its
            // interval. Edge parameter evaluator also requires forward progress relative to the previous foot.
            if (
                projection >= range[0] - 1e-7 && projection <= range[1] + 1e-7 &&
                ((previous < found && previous < projection) || (previous > found && previous > projection))
            ) {
                found = projection
            }
            sample.parameter = found
            sample.uv = pcurve.evaluateUv(found)
        }
    }
}
