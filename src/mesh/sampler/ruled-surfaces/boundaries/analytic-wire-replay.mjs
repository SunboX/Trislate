import {
    cloneCurvePolygonPoint,
    EllipseSampleParameters,
    CircleSampleParameters,
    EdgeSampleChainUtils
} from '../../sampling/edge-sample-parameters.mjs'
import { CircularTorusPcurve } from '../../torus/trimmed-faces/pcurves/periodic-pcurve-wire.mjs'
import { CylinderStoredPcurve, sampleGeneratedCylinderEndpointPcurveSamples } from '../../cylinder/edge-pcurves.mjs'
import { EllipseCylinderPcurve } from '../../pcurves/ellipse-pcurves.mjs'
import { AnalyticPhysicalWire, resolveAnalyticWorkingWireOccurrences } from '../../wires/mesh-repair-tolerance-map.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { WorkingUv, WorkingPoint } from '../../geometry/working-point.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { PcurveRailSampling } from '../../bspline/rails/curve-on-surface-sampling.mjs'
import {
    CylinderBoundaryPcurves,
    replayGeneratedCylinderWirePcurves,
    createOrderedCylinderNodeRegistry
} from '../../cylinder/boundary-pcurves.mjs'
import { CircularCurveParameters } from '../../../../brep/curves/curve-projection.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { SharedEdgeSampling, sampleProjectedLineEdge } from '../../sampling/projected-line-samples.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ProjectedCurveOnSurface } from '../../bspline/projected-pcurves/approximation.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PeriodicUv, orientClosedAnalyticPolygon } from '../../periodic/wire-domain.mjs'
import { buildPeriodicCylinderEllipseChains } from '../../cylinder/wire-pcurve-context.mjs'
import { fixConicalWirePcurveJunctions, sampleAnalyticConeEdgeSamples, fixConicalWireShifts } from '../../cone/wire-pcurves.mjs'
import { collectClosedFrontierNodeOrder, orientFrontierMaterialToLeft, MeshingFailure } from '../../triangulation/frontier.mjs'
import { createConicalNodeRegistry, amplifyExplicitConeSeams } from '../../cone/seam-insertion.mjs'
import { createToroidalNodeRegistry } from '../../torus/node-registry.mjs'
import { resolveStoredPcurveEndpointUvs } from '../../bspline/rails/rail-pcurves.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'
import { SplineDivision } from '../../periodic/seam-cuts.mjs'

/** Builds and samples the wire replay on analytic support. */
export class AnalyticWireReplay {
    /**
     * Rebuilds analytic-wire ordering together with its frontier node allocation order.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {boolean} [faceSameSense=true] STEP face surface-orientation flag.
     * @param {object} [options={}] Physical edge replay options.
     * @param {Map<object, object>} [options.physicalCylinderPcurves] Validated pcurves from this STEP face before meshing.
     * @param {Map<object, object>} [options.retainedPcurvesByEdge] Previously retained curves on this support.
     * @param {function(object): void} [options.onPcurveReplay] Observer for individual pcurve replays.
     * @param {boolean} [options.collectDeflectionEdges] Include the physical edges used by the face range splitter.
     * @param {function(number[][], object[]): {register(uv: number[]): number}} [options.createCylinderNodeRegistry] Index the wire's working UV samples before triangulation.
     * @param {boolean} [options.polygonsOnly=false] Whether the caller projects its own parameter curves onto a surface of revolution. The
     *     replay then projects only the ends of the edges, which determine the order of the wire, and returns no UV coordinates.
     * @returns {{classifierLoop: object[], classifierBoundaryUvs: number[][], frontierLoop: object[], constraintEdges: number[][], boundaryConstraintEdges: number[][], edgePolygons: number[][], edgeParameters: number[][], deflectionEdges?: object[]}|import('./types.mjs').WirePolygons|null} Wire replay, its polygons when nothing else was requested, or `null` when ordering fails.
     * @throws {MeshingFailure} A conical face's measured classifier range cannot be meshed.
     */
    static buildWireReplay(bound, surface, settings, faceSameSense = true, options = {}) {
        const storedPcurves = options.retainedPcurvesByEdge

        let edges = bound?.edges ?? []
        if (edges.length === 0 || !['cylinder', 'cone', 'sphere', 'torus', 'surface_of_revolution'].includes(surface?.type)) {
            return null
        }

        if (surface.type === 'cone' && !surface.sourceSurfaceOfRevolution && !storedPcurves) {
            settings = RuledEdgeSampling.shareFacePolygons(settings, {
                ...settings,
                storedPcurveProjectionCache: [],
                storedPcurveProjectionSurface: surface
            })
        }

        const polygonsOnly = options.polygonsOnly === true && surface.type === 'surface_of_revolution'
        const lineEdges = edges.filter((edge) => edge.curveType === 'LINE')
        const splitRanges = new Map()
        // Topology repair generates cone pcurves along the forward face wire. Its shared
        // endpoint cache must see that traversal before source-order allocation.
        const reverseProjection =
            surface.type === 'cone' && !surface.sourceSurfaceOfRevolution && (faceSameSense !== false) !== (bound.sameSense !== false)
        let projectedEdgeSampleChains = (reverseProjection ? edges.toReversed() : edges).map((edge, projectionIndex) => {
            const sourceIndex = reverseProjection ? edges.length - projectionIndex - 1 : projectionIndex
            const stored = storedPcurves?.get(edge)
            const physical = options.physicalCylinderPcurves?.get(edge)
            const published = physical && CylinderStoredPcurve.exposePcurve(physical.pcurve, Number(settings.lengthUnitScale) || 1, physical.domain)
            if (stored && surface.type === 'torus' && edge.curveType === 'LINE') {
                return sampleProjectedLineEdge(edge, surface, settings, stored.pcurve)
            }
            if (stored && edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings).map((sample) => ({
                    ...sample,
                    pcurve: stored.pcurve,
                    uv: stored.evaluateUv(sample.parameter)
                }))
            }

            if (surface.type === 'cone' && !surface.sourceSurfaceOfRevolution && edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
            }
            if (surface.type === 'cylinder' && edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                const physicalEvaluation = published
                    ? {
                          retainedEvaluation: ProjectedCurveOnSurface.buildEvaluationFromPcurve(published, surface),
                          // The edge owns its completed pcurve construction projection; a discrete face read
                          // has no preceding-edge seeds to reconstruct or to publish.
                          endpointProjectionSeeds: [null, null]
                      }
                    : null
                const classifierSamples = SharedEdgeSampling.sampleSharedPlaneCylinderBsplineClassifierEdge(edge, surface, settings)
                const baseSamples =
                    classifierSamples.length >= 2
                        ? classifierSamples
                        : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, physicalEvaluation ?? {})
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const divided = AnalyticWireReplay.#divideSharedSpline(edge, surface, settings, baseSamples, physicalEvaluation)
                if (divided) {
                    splitRanges.set(sourceIndex, divided.ranges)
                    return divided.samples
                }
                const increasing = edge.curveMatchesEdgeOrientation === false ? baseSamples.toReversed() : baseSamples
                const physicalDomain = increasing.length >= 2 ? [increasing[0].parameter, increasing.at(-1).parameter] : null
                const baseSampleByParameter = new Map(baseSamples.map((sample) => [sample.parameter, sample]))
                const scale = Number(settings.lengthUnitScale) || 1
                const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
                // Curve tessellation refines the shared 3D polygon against every owning pcurve before
                // any face consumes it. Keep those parameters, including each owner's added nodes.
                const retainedSamples =
                    baseSamples.length >= 2
                        ? PcurveRailSampling.resolveOwnerSplitParameters(
                              edge,
                              curve,
                              surface,
                              settings,
                              baseSamples.map((sample) => sample.parameter),
                              null,
                              settings.edgePointOverrides?.get(edge.id)?.initialNodeCount ??
                                  BsplineSampleParameters.getRetainedInitialNodeCount(baseSamples[0].position, edge.curve) ??
                                  baseSamples.length
                          ).map((parameter) => {
                              const retained = baseSampleByParameter.get(parameter)
                              if (retained) {
                                  return retained
                              }
                              // Segment refinement evaluates the edge curve adaptor
                              // after inserting a pcurve-driven midpoint. Direct
                              // B-spline curve point evaluation uses different arithmetic.
                              const working = BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, physicalDomain)
                              return {
                                  parameter,
                                  position: WorkingPoint.retain(
                                      working.map((value) => value / scale),
                                      working,
                                      scale
                                  )
                              }
                          })
                        : baseSamples
                return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { ...physicalEvaluation, retainedSamples })
            }
            const sampledPositions = RuledEdgeSampling.sampleEdgePoints(
                edge,
                surface,
                settings,
                false,
                false,
                false,
                edges.length,
                lineEdges.length,
                false,
                false,
                lineEdges,
                edges
            )
            if (sampledPositions.computedSplitSampleRanges) {
                splitRanges.set(sourceIndex, sampledPositions.computedSplitSampleRanges)
            }
            let positions = sampledPositions.slice()
            // Edge polygons include both parameters of a closed analytic edge. The generic
            // ring sampler omits the duplicate XYZ endpoint, which is distinct in pcurve UV.
            if (
                ['CIRCLE', 'ELLIPSE'].includes(edge.curveType) &&
                PlanarGeometry.pointsEqual(edge.start, edge.end) &&
                positions.length > 1 &&
                !PlanarGeometry.pointsEqual(positions.at(-1), edge.end)
            ) {
                positions.push(edge.end.slice())
            }
            positions = orientClosedAnalyticPolygon(edge, positions)
            if (polygonsOnly) {
                return positions.map((position) => ({ position, uv: null }))
            }
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const generatedConeSamples = sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings)
            if (generatedConeSamples) {
                return generatedConeSamples
            }
            const generatedCylinderSamples = sampleGeneratedCylinderEndpointPcurveSamples(edge, curve, surface, positions, settings, published)
            const generatedTorusSamples = AnalyticWireReplay.#sampleGeneratedCircularTorusPcurveSamples(edge, curve, surface, positions, settings, stored)
            const generatedEllipseSamples = AnalyticWireReplay.#sampleGeneratedEllipseCylinderPcurveSamples(
                edge, surface, positions, settings, published, sampledPositions.computedSplitSampleChains
            )
            if (generatedEllipseSamples?.children) {
                splitRanges.set(sourceIndex, generatedEllipseSamples.children)
                return generatedEllipseSamples.children.flatMap((child) => child.samples)
            }
            return positions.map((position, index) => ({
                ...(generatedCylinderSamples?.[index] ?? generatedTorusSamples?.[index] ?? generatedEllipseSamples?.[index]),
                position,
                // Cylinder projection stores a linear pcurve for a circle. Its original parameter is
                // authoritative: reprojecting XYZ through atan2 changes Delaunay ties by a few ULPs.
                uv:
                    generatedCylinderSamples?.[index]?.uv ??
                    generatedTorusSamples?.[index]?.uv ??
                    generatedEllipseSamples?.[index]?.uv ??
                    CylinderBoundaryPcurves.projectLineSampleToCylinder(
                        surface,
                        curve,
                        position,
                        CircleSampleParameters.projectRetainedCircularSampleToCylinder(surface, position, AnalyticGeometry.projectToSurface(surface, position), settings),
                        settings
                    )
            }))
        })
        if (options.physicalCylinderPcurves && splitRanges.size) {
            // A later shell assembly replacement owns new 3D curve intervals and separately shifted
            // pcurves. The private read above does not publish endpoint projections. Replay
            // the physical children with their original occurrence-specific projection walk.
            return AnalyticWireReplay.buildWireReplay(bound, surface, settings, faceSameSense, { ...options, physicalCylinderPcurves: null })
        }
        if (reverseProjection) {
            projectedEdgeSampleChains.reverse()
        }
        // A nontrivial stored pcurve can survive a collapsed 3D curve interval. The solver
        // repairs/replaces that 3D curve before replay. An empty line chain here means
        // that repair is unsupported, rather than a completed empty triangulation.
        if (
            surface.type === 'torus' &&
            edges.some((edge, index) => edge.curveType === 'LINE' && storedPcurves?.has(edge) && projectedEdgeSampleChains[index].length < 2)
        ) {
            return null
        }
        const reverseEdgeAllocation = ((faceSameSense === false) !== bound?.sameSense) === false
        // Wire orientation correction follows degenerate edge repair/wire gap repair and can reverse the
        // repaired wire. Shape traversal consumes that published forward-face wire,
        // while pcurve generation above still uses its earlier transfer order.
        const reversePublishedWire = reverseEdgeAllocation !== (bound.shellWireReversed === true)
        const physical = AnalyticPhysicalWire.expandPhysicalWire(edges, projectedEdgeSampleChains, splitRanges)
        const physicalWorkingOrder = splitRanges.size
            ? AnalyticPhysicalWire.orderPhysicalChildren(edges, physical, reversePublishedWire)
            : reversePublishedWire && bound.physicalWireReplacements
              ? AnalyticPhysicalWire.reversedParentOrder(edges)
              : null
        edges = physical.edges
        projectedEdgeSampleChains = physical.chains
        if (polygonsOnly) {
            // The order of the wire depends only on the ends of its physical edges. The closest point on the meridian is expensive to find.
            for (const sample of projectedEdgeSampleChains.flatMap((chain) => [chain[0], chain.at(-1)])) {
                if (sample) {
                    sample.uv ??= AnalyticGeometry.projectToSurface(surface, sample.position)
                }
            }
        }
        // Wire assignment to surface patches shifts each physical 2D curve before
        // placing the wire on its patch. Shape traversal samples these stored pcurves
        // directly. Repeating periodic wire shift correction here can move a hole away from its outer wire.
        const hasComposedPcurves =
            surface.type === 'cylinder' &&
            edges[0]?.composedCylinderPcurve &&
            edges.every((edge, index) => {
                const placement = edge.composedCylinderPcurve
                const chain = projectedEdgeSampleChains[index]
                return placement && chain.length > 0 && chain.every((sample) => sample.pcurve?.composedCylinderPlacement === placement)
            })
        let rawEdgeSampleChains = storedPcurves || hasComposedPcurves || options.physicalCylinderPcurves
            ? projectedEdgeSampleChains
            : surface.type === 'cylinder'
              ? replayGeneratedCylinderWirePcurves(
                    edges,
                    projectedEdgeSampleChains,
                    reverseEdgeAllocation,
                    edges.some((edge) => !edge.pcurve) ? 2 : 1
                )
              : surface.type === 'cone'
                ? surface.sourceSurfaceOfRevolution
                    ? replayGeneratedCylinderWirePcurves(edges, projectedEdgeSampleChains, reverseEdgeAllocation)
                    : fixConicalWireShifts(edges, projectedEdgeSampleChains, surface, settings, reverseEdgeAllocation, reverseProjection)
                : surface.type === 'torus' && edges.every((edge) => edge.curveType === 'CIRCLE')
                  ? CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(projectedEdgeSampleChains, [0, 1])
                  : projectedEdgeSampleChains
        options.onPcurveReplay?.({ edges, projectedEdgeSampleChains, shiftedEdgeSampleChains: rawEdgeSampleChains })
        const workingScale = Number(settings.lengthUnitScale) || 1
        const coordinateScale = [
            1,
            surface.type === 'cone' ? workingScale / Trigonometry.cos(surface.semiAngle) : surface.type === 'cylinder' ? workingScale : 1
        ]
        if (surface.type === 'cone' && !surface.sourceSurfaceOfRevolution) {
            const fixed = fixConicalWirePcurveJunctions(
                rawEdgeSampleChains,
                edges,
                surface,
                {
                    ...settings,
                    ...(bound.lackingTolerances
                        ? {
                              edgeToleranceById: new Map(bound.lackingTolerances.edgeToleranceById),
                              vertexToleranceById: new Map(bound.lackingTolerances.vertexToleranceById)
                          }
                        : {})
                },
                reverseEdgeAllocation
            )
            edges = fixed.edges
            rawEdgeSampleChains = fixed.chains
        }
        if (
            globalThis.process?.env?.TRACE_CAD_PHYSICAL_WIRE_EDGE &&
            edges.some((edge) => String(edge.id) === globalThis.process.env.TRACE_CAD_PHYSICAL_WIRE_EDGE)
        ) {
            console.error(
                'TRACE_PHYSICAL_WIRE',
                JSON.stringify({
                    edges: edges.map((e) => ({ id: e.id, start: e.start, end: e.end, matches: e.curveMatchesEdgeOrientation })),
                    chains: rawEdgeSampleChains.map((c) => ({ length: c.length, first: c[0], last: c.at(-1) }))
                })
            )
        }
        // Wire registration applies wire order check on every support type.
        // Its cyclic start edge controls mesh repair's sequential endpoint ownership,
        // which also changes the interior conical lattice at small pcurve gaps.
        const occurrences = resolveAnalyticWorkingWireOccurrences(
            rawEdgeSampleChains,
            reversePublishedWire,
            coordinateScale,
            physicalWorkingOrder
        )
        if (!occurrences) {
            return null
        }
        const sourceIndexes = occurrences.map(({ sourceIndex }) => sourceIndex)
        const reversedBySource = new Array(edges.length)
        for (const { sourceIndex, reversed } of occurrences) {
            reversedBySource[sourceIndex] = reversed
        }
        // Shape traversal orders the forward working wire before mesh repair sequentially
        // joins endpoints. Mesh generation later allocates edge polygons in that same order.
        const healedAllocatedChains = EdgeSampleChainUtils.healOwnedEndpointCopies(
            sourceIndexes.map((sourceIndex, wireIndex) => {
                const edge = edges[sourceIndex]
                const vertices = [edge.startVertexId, edge.endVertexId]
                const neighbors = [
                    sourceIndexes[(wireIndex + sourceIndexes.length - 1) % sourceIndexes.length],
                    sourceIndexes[(wireIndex + 1) % sourceIndexes.length]
                ]
                // Shared vertex lookup compares topology, including its
                // special case for repeated occurrences of one nonclosed edge.
                const connected = neighbors.every((index) => {
                    const other = edges[index]
                    // Shell assembly can replace a source edge with distinct physical
                    // children that share a new vertex. The mesher tests topology record identity,
                    // not the common source STEP entity, before the closed-edge case.
                    if ((other.physicalEdgeIdentity ?? other.id) === (edge.physicalEdgeIdentity ?? edge.id)) {
                        return vertices[0] != null && vertices[0] === vertices[1]
                    }
                    return vertices.some((id) => id != null && [other.startVertexId, other.endVertexId].includes(id))
                })
                // Mesh repair writes only the two endpoint UVs. Keep both sample objects
                // private even for a closed curve whose ends share an input sample.
                const samples = rawEdgeSampleChains[sourceIndex].slice()
                samples[0] = { ...samples[0] }
                samples[samples.length - 1] = { ...samples.at(-1) }
                return { sourceIndex, samples, topologyConnected: connected }
            })
        )
        const healedSamplesBySource = new Map(healedAllocatedChains.map((chain) => [chain.sourceIndex, chain.samples]))
        amplifyExplicitConeSeams(edges, sourceIndexes, healedSamplesBySource, surface, settings, reversePublishedWire)
        // Wire point collection visits the discretized wire in shape traversal order,
        // omitting the terminal point of each oriented pcurve. Reordering the original STEP loop here
        // can reverse the classifier or connect samples that belong to different physical segments.
        const classifierLoop = (polygonsOnly ? [] : occurrences).flatMap(({ sourceIndex, reversed }) => {
            const samples = healedSamplesBySource.get(sourceIndex)
            const points = reversed ? samples.slice(1).reverse() : samples.slice(0, -1)
            return points.map((sample) => ({
                position: cloneCurvePolygonPoint(sample.position),
                uv: WorkingUv.clone(sample.uv)
            }))
        })
        // Topology repair has already shifted complete cylinder pcurves before sampling. The solver
        // registers these coordinates directly; another canonical-period conversion loses
        // low bits and can put the classifier and allocated frontier on different branches.
        const hasHealedPcurves =
            surface.type === 'cylinder' || storedPcurves || (surface.type === 'cone' && !surface.sourceSurfaceOfRevolution)
        const normalizedClassifierUvs = hasHealedPcurves
            ? classifierLoop.map((sample) => WorkingUv.clone(sample.uv))
            : AnalyticWireReplay.#normalizeAnalyticClassifierUvs(surface, classifierLoop)
        const classifierUMin = LongLists.minimum(normalizedClassifierUvs.map((uv) => uv[0]))
        const classifierUMax = LongLists.maximum(normalizedClassifierUvs.map((uv) => uv[0]))
        const frontierLoop = []
        const constraintEdges = []
        const boundaryConstraintEdges = []
        const edgePolygons = []
        const edgeParameters = []
        const vertexNodeIndexes = new Map()
        // Mesh repair averages physical edges in published order before face discretization.
        // Topology replacement children own their 3D curve intervals. An unsplit edge retains its topological shape range.
        const deflectionEdges = options.collectDeflectionEdges
            ? sourceIndexes.map((index) => ({
                  edge: edges[index],
                  curve: AnalyticGeometry.describeCurve(edges[index].curve),
                  samples: splitRanges.get(physical.sourceIndexes[index])?.length > 1 ? rawEdgeSampleChains[index] : null
              }))
            : null
        const cylinderNodeRegistry =
            surface.type === 'cylinder'
                ? options.createCylinderNodeRegistry
                    ? options.createCylinderNodeRegistry(normalizedClassifierUvs, deflectionEdges)
                    : createOrderedCylinderNodeRegistry(surface, normalizedClassifierUvs, settings)
                : surface.type === 'cone'
                  ? createConicalNodeRegistry(surface, normalizedClassifierUvs, settings)
                  : surface.type === 'torus'
                    ? createToroidalNodeRegistry(surface, normalizedClassifierUvs, settings)
                    : null
        if (surface.type === 'cone' && !cylinderNodeRegistry) {
            // Node insertion setup stops a conical face on an invalid
            // conical parameter range. A planar triangulation of its 3D arc would cap
            // the chord outside the sampled trim. Revolutions use their own range splitter.
            if (!surface.sourceSurfaceOfRevolution) {
                throw new MeshingFailure('Degenerate conical parameter range')
            }
            return null
        }
        // Mesh initialization visits pcurve lookup(face) for each geometric edge.
        // Both occurrences of a seam therefore allocate before the following wire edge.
        const indexesByEdge = new Map()
        for (const sourceIndex of sourceIndexes) {
            const edge = edges[sourceIndex]
            const edgeId = edge.physicalEdgeIdentity ?? edge.id ?? edge
            // A malformed numeric identity cannot match an occurrence by strict equality.
            if (Number.isNaN(edgeId)) {
                continue
            }
            const indexes = indexesByEdge.get(edgeId)
            if (indexes) {
                indexes.push(sourceIndex)
            } else {
                indexesByEdge.set(edgeId, [sourceIndex])
            }
        }
        const allocationIndexes = indexesByEdge.size === sourceIndexes.length ? sourceIndexes : [...indexesByEdge.values()].flat()
        const hasRepeatedEdges = indexesByEdge.size !== sourceIndexes.length
        let seamPcurves = null
        for (const sourceIndex of allocationIndexes) {
            const edge = edges[sourceIndex]
            const topologicalSamples = healedSamplesBySource.get(sourceIndex) ?? []
            const curveOrderedSamples = edge?.curveMatchesEdgeOrientation === false ? topologicalSamples.slice().reverse() : topologicalSamples
            const curveOrderedVertexIds =
                edge?.curveMatchesEdgeOrientation === false ? [edge.endVertexId, edge.startVertexId] : [edge.startVertexId, edge.endVertexId]
            const edgeNodeIndexes = []
            for (let sampleIndex = 0; sampleIndex < curveOrderedSamples.length; sampleIndex += 1) {
                const sample = curveOrderedSamples[sampleIndex]
                const endpointSlot = sampleIndex === 0 ? 0 : sampleIndex === curveOrderedSamples.length - 1 ? 1 : -1
                const vertexId = endpointSlot >= 0 ? curveOrderedVertexIds[endpointSlot] : null
                let nodeIndex =
                    !cylinderNodeRegistry && vertexId !== null && vertexId !== undefined ? vertexNodeIndexes.get(vertexId) : undefined
                if (nodeIndex === undefined) {
                    // Mesh repair's stored pcurve coordinates are authoritative on every
                    // analytic support, including circular torus wires. Rounding a healed
                    // endpoint onto a quadrant changes Delaunay decisions.
                    const normalizedUv = polygonsOnly ? null : WorkingUv.clone(sample.uv)
                    if (surface.type !== 'cylinder' && !sample.pcurve && ['cone', 'sphere', 'torus'].includes(surface?.type)) {
                        // Nearest periodic offset selects the representative nearest
                        // the retained interval center. Requiring every vertex to lie inside
                        // a narrower trim jumps a slightly outlying endpoint by a whole period.
                        const difference = normalizedUv[0] - (classifierUMin + classifierUMax) * 0.5
                        const period = Math.PI * 2
                        if (Math.abs(difference) > period * 0.5) {
                            normalizedUv[0] += (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
                        }
                    }
                    nodeIndex = cylinderNodeRegistry ? cylinderNodeRegistry.register(normalizedUv) : frontierLoop.length
                    if (nodeIndex === frontierLoop.length) {
                        frontierLoop.push({
                            position: cloneCurvePolygonPoint(sample.position),
                            uv: normalizedUv
                        })
                    }
                    if (!cylinderNodeRegistry && vertexId !== null && vertexId !== undefined) {
                        vertexNodeIndexes.set(vertexId, nodeIndex)
                    }
                }
                edgeNodeIndexes.push(nodeIndex)
            }
            for (let nodeOffset = 0; nodeOffset + 1 < edgeNodeIndexes.length; nodeOffset += 1) {
                constraintEdges.push([edgeNodeIndexes[nodeOffset], edgeNodeIndexes[nodeOffset + 1]])
            }
            edgePolygons.push(edgeNodeIndexes)
            if ((options.collectSeamPcurves && hasRepeatedEdges) || options.sharedSeamIdentities) {
                const identity = edge.physicalEdgeIdentity ?? edge.id ?? edge
                if (curveOrderedSamples.length && (indexesByEdge.get(identity)?.length > 1 || options.sharedSeamIdentities?.has(identity))) {
                    seamPcurves ??= []
                    seamPcurves.push({ identity, polygon: edgeNodeIndexes, endpoints: [curveOrderedSamples[0].uv, curveOrderedSamples.at(-1).uv] })
                }
            }
            // Keep one parameter series per stored edge polygon. Shared vertex-node reuse must
            // not replace one curve's endpoint parameter with a neighboring curve's provenance.
            edgeParameters.push(
                curveOrderedSamples.map(
                    (sample) =>
                        sample.parameter ??
                        BsplineSampleParameters.getRetainedParameter(sample.position, edge.curve) ??
                        CircleSampleParameters.getRetainedParameter(sample.position, AnalyticGeometry.describeCurve(edge.curve))
                )
            )
            // Mesh link insertion uses the occurrence orientation in the
            // published forward-face wire. A reversed wire reverses open links too;
            // an area-based orientation pass cannot infer that for a broken cycle.
            const topologicalNodeIndexes =
                (edge?.curveMatchesEdgeOrientation === false) !== reversedBySource[sourceIndex] ? edgeNodeIndexes.slice().reverse() : edgeNodeIndexes
            for (let nodeOffset = 0; nodeOffset + 1 < topologicalNodeIndexes.length; nodeOffset += 1) {
                boundaryConstraintEdges.push([topologicalNodeIndexes[nodeOffset], topologicalNodeIndexes[nodeOffset + 1]])
            }
        }
        const edgeSourceIndexes = allocationIndexes.map((index) => physical.sourceIndexes[index])
        if (polygonsOnly) {
            return { frontierLoop, edgePolygons, edgeSourceIndexes, edgeParameters }
        }
        if (!hasHealedPcurves) {
            AnalyticWireReplay.#unwrapAnalyticFrontierUvs(surface, frontierLoop, boundaryConstraintEdges)
        }
        orientFrontierMaterialToLeft(frontierLoop, boundaryConstraintEdges)
        const classifierBoundaryUvs = collectClosedFrontierNodeOrder(frontierLoop.length, boundaryConstraintEdges).map((nodeIndex) =>
            WorkingUv.clone(frontierLoop[nodeIndex].uv)
        )

        if (
            globalThis.process?.env?.TRACE_CAD_PHYSICAL_WIRE_EDGE &&
            edges.some((edge) => String(edge.id) === globalThis.process.env.TRACE_CAD_PHYSICAL_WIRE_EDGE)
        ) {
            console.error(
                'TRACE_PHYSICAL_WIRE_ALLOCATION',
                JSON.stringify({
                    physicalWorkingOrder,
                    sourceIndexes,
                    frontierLoop,
                    boundaryConstraintEdges,
                    constraintEdges,
                    edgePolygons,
                    edgeParameters
                })
            )
        }
        return {
            classifierLoop,
            classifierBoundaryUvs,
            ...(deflectionEdges ? { deflectionEdges } : {}),
            frontierLoop,
            constraintEdges,
            boundaryConstraintEdges,
            edgePolygons,
            seamPcurves,
            edgeSourceIndexes,
            edgeParameters
        }
    }

    /**
     * Divides a spline edge where the seams of other faces cut it. Shell assembly can split a shared spline on another periodic owner.
     * Every consuming face tessellates those physical intervals separately, retaining this owner's stored pcurve rather than sampling
     * the old edge.
     * @param {object} edge Spline edge on the border of a cylinder.
     * @param {object} surface Cylinder of the face.
     * @param {object} settings Shared owner map and discretization budget.
     * @param {{position: number[], parameter: number}[]} baseSamples Samples of the undivided edge in edge order.
     * @param {object|null} physicalEvaluation Completed pcurve of the edge as sampling options, or null to project the edge.
     * @returns {{samples: object[], ranges: number[][]}|null} Samples of all parts in edge order with the first and last index of each part
     *     along the curve, or null when nothing cuts the edge.
     */
    static #divideSharedSpline(edge, surface, settings, baseSamples, physicalEvaluation) {
        const isReversed = edge.curveMatchesEdgeOrientation === false
        const increasing = isReversed ? baseSamples.toReversed() : baseSamples
        const domain = increasing.length >= 2 ? [increasing[0].parameter, increasing.at(-1).parameter] : null
        const cuts = domain ? SplineDivision.listCuts(edge, domain, settings) : []
        const isTraced = globalThis.process?.env?.TRACE_CAD_PERIODIC_SPLINE_CUT_EDGE === String(edge.id)
        if (isTraced) {
            console.error('TRACE_SHARED_SPLINE_PIECES', JSON.stringify({ edgeId: edge.id, physicalDomain: domain, sharedCuts: cuts }))
        }
        if (!cuts.length) {
            return null
        }
        // The parts share the pcurve of the whole edge. The projection of one part ends at its cut.
        const projected = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(
            edge,
            surface,
            { ...settings, bsplineMissingSeamCompositionActive: true },
            { ...physicalEvaluation, retainedSamples: baseSamples, retainedPolygonComplete: true }
        )
        const pieces = CylinderSplineCuts.splitPeriodicCylinderSplineChain(
            {
                edge,
                curve: AnalyticGeometry.describeCurve(edge.curve),
                samples: isReversed ? projected.toReversed() : projected,
                domain,
                reversed: false
            },
            null,
            surface,
            settings
        )
        if (isTraced) {
            console.error(
                'TRACE_SHARED_SPLINE_PIECE_PARAMETERS',
                JSON.stringify(pieces?.map(({ domain, samples }) => ({ domain, parameters: samples.map(({ parameter }) => parameter) })))
            )
        }
        if (!(pieces?.length > 1)) {
            return null
        }
        let offset = 0
        const ranges = pieces.map((piece) => {
            const range = [offset, offset + piece.samples.length - 1]
            offset += piece.samples.length
            return range
        })
        const samples = pieces.flatMap((piece) => piece.samples)
        return { samples: isReversed ? samples.toReversed() : samples, ranges }
    }

    /**
     * Selects the continuous periodic branch for one allocated analytic frontier.
     *
     * Edge nodes are allocated in curve-storage order, which is not necessarily a continuous wire
     * walk. Subsequently heals the wire in topological order and shifts whole periods so adjacent
     * nodes use the nearest branch. The resulting interval is centered in the cylinder's canonical
     * zero-to-period parameter window, while either end may extend outside it.
     *
     * @private
     * @param {object} surface Analytic support surface.
     * @param {{uv: number[]}[]} frontierLoop Frontier nodes in allocation order.
     * @param {number[][]} boundaryConstraintEdges Directed topological frontier links.
     * @returns {void}
     */
    static #unwrapAnalyticFrontierUvs(surface, frontierLoop, boundaryConstraintEdges) {
        if (!['cylinder', 'cone', 'sphere', 'torus'].includes(surface?.type)) {
            return
        }
        const orderedNodeIndexes = collectClosedFrontierNodeOrder(frontierLoop.length, boundaryConstraintEdges)
        if (orderedNodeIndexes.length !== frontierLoop.length) {
            return
        }

        const period = Math.PI * 2
        for (let index = 1; index < orderedNodeIndexes.length; index += 1) {
            const previousUv = frontierLoop[orderedNodeIndexes[index - 1]].uv
            const currentUv = frontierLoop[orderedNodeIndexes[index]].uv
            while (currentUv[0] - previousUv[0] > Math.PI) {
                currentUv[0] -= period
            }
            while (currentUv[0] - previousUv[0] < -Math.PI) {
                currentUv[0] += period
            }
        }

        const uValues = frontierLoop.map((sample) => sample.uv[0])
        let intervalCenter = (LongLists.minimum(uValues) + LongLists.maximum(uValues)) / 2
        while (intervalCenter < 0) {
            for (const sample of frontierLoop) {
                sample.uv[0] += period
            }
            intervalCenter += period
        }
        while (intervalCenter >= period) {
            for (const sample of frontierLoop) {
                sample.uv[0] -= period
            }
            intervalCenter -= period
        }
    }

    /**
     * Normalizes analytic classifier UVs while resolving half-period ties onto one branch.
     *
     * @private
     * @param {object} surface Analytic support surface.
     * @param {object[]} classifierLoop Wire-ordered samples.
     * @returns {number[][]} Continuous classifier UVs.
     */
    static #normalizeAnalyticClassifierUvs(surface, classifierLoop) {
        const uvs = PeriodicUv.unwrapLoopUvs(surface, classifierLoop)
        if (!['cylinder', 'cone', 'sphere', 'torus'].includes(surface?.type)) {
            return uvs
        }

        const period = Math.PI * 2
        const halfPeriodTolerance = 1e-12
        for (let index = 1; index < uvs.length; index += 1) {
            while (uvs[index][0] - uvs[index - 1][0] < -Math.PI + halfPeriodTolerance) {
                uvs[index][0] += period
            }
            while (uvs[index][0] - uvs[index - 1][0] > Math.PI - halfPeriodTolerance) {
                uvs[index][0] -= period
            }
        }
        return uvs
    }

    /**
     * Evaluates a circular torus wire on its retained projected line pcurve.
     *
     * Projected line construction preserves the source-parameter origin,
     * including sub-ULP endpoint residuals that affect the range splitter and cocircular diagonals.
     * @param {object} edge Circular topological edge.
     * @param {object} curve Circular curve descriptor.
     * @param {object} surface Hosting torus.
     * @param {number[][]} positions Retained curve polygon.
     * @param {object} settings Transfer settings.
     * @param {object|null} [stored=null] Retained owner pcurve generated with the wire's endpoint cache.
     * @returns {object[]|null} Parameterized stored-pcurve samples, or null for a nonlinear projection.
     */
    static #sampleGeneratedCircularTorusPcurveSamples(edge, curve, surface, positions, settings, stored = null) {
        if (surface?.type !== 'torus' || curve?.type !== 'circle') {
            return null
        }
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
        const first = Math.min(range.startParameter, range.endParameter)
        const last = Math.max(range.startParameter, range.endParameter)
        // A stored representation has already passed line fitting with the wire's
        // endpoint cache. A fresh independent projection can reject another periodic
        // branch; it must not discard the retained pcurve during tessellation.
        const projected = stored?.pcurve ?? CircularTorusPcurve.describe(surface, curve, first, last, settings)
        if (!projected) {
            return null
        }
        const pcurve =
            stored?.pcurve ??
            (projected.controlPoints ? projected : { type: 'line', origin: [...projected.origin, 0], direction: [...projected.direction, 0] })
        return positions.map((point, index) => {
            let parameter = CircleSampleParameters.getRetainedParameter(point, curve) ?? CircularCurveParameters.projectPointParameter(curve, point)
            if (index === 0) {
                parameter = edge.curveMatchesEdgeOrientation === false ? last : first
            } else if (index === positions.length - 1) {
                parameter = edge.curveMatchesEdgeOrientation === false ? first : last
            } else {
                parameter += Math.PI * 2 * Math.round(((first + last) / 2 - parameter) / (Math.PI * 2))
            }
            // Periodic wire shift correction translates the stored line before meshing evaluates its polygon.
            // Retain both coefficients and the original parameter through U and V placement.
            return {
                position: point,
                parameter,
                pcurve,
                uv: stored ? stored.evaluateUv(parameter) : ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            }
        })
    }

    /**
     * Evaluates the stored pcurve generated when an analytic ellipse is transferred onto a cylinder.
     *
     * Boundary classification and constrained triangulation consume the approximate face-local
     * pcurve rather than exact projections of the retained 3D edge polygon. The parameter walk remains
     * the same one used by the edge tessellator; only its UV evaluation changes here.
     *
     * @param {object} edge Topological ellipse edge.
     * @param {object} surface Cylindrical support surface.
     * @param {number[][]} retainedPositions Retained 3D edge polygon in topological order.
     * @param {object} settings Working-unit settings.
     * @param {object|null} [physicalPcurve=null] Existing pcurve on this support and occurrence.
     * @param {object[][]|null} [polygons=null] 3D curve child polygons with their source intervals.
     * @returns {object[]|{children:object[]}|null} Retained samples or the ordered physical replacements.
     * @private
     */
    static #sampleGeneratedEllipseCylinderPcurveSamples(edge, surface, retainedPositions, settings, physicalPcurve = null, polygons = null) {
        if (edge?.curveType !== 'ELLIPSE' || surface?.type !== 'cylinder') {
            return null
        }

        const ellipse = AnalyticGeometry.describeCurve(edge.curve)
        if (ellipse?.type !== 'ellipse') {
            return null
        }

        if (!physicalPcurve && polygons?.length > 1 && polygons.every((polygon) => polygon.sourceDomain)) {
            // Wire repair projects only the replacements already present when this support is visited.
            const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
            const owner = owners.find((entry) => entry.edge === edge)
            const boundIndex = owner?.faceBoundEdges?.findIndex((wire) => wire.includes(edge)) ?? -1
            if (boundIndex !== -1) {
                const reverseWire = (owner.faceSameSense !== false) !== (owner.faceBoundSameSenses[boundIndex] !== false)
                const reversed = (edge.curveMatchesEdgeOrientation === false) !== reverseWire
                const earlier = buildPeriodicCylinderEllipseChains(edge, surface, settings, owner.faceId, reversed, { onlyReplaced: true })
                if (earlier) {
                    const children = AnalyticPhysicalWire.projectEllipseChildPolygons(edge, polygons, earlier, Number(settings.lengthUnitScale) || 1)
                    if (children) {
                        return { children }
                    }
                }
            }
        }
        const closed = PlanarGeometry.pointsEqual(edge.start, edge.end)
        const curveMatchesEdgeOrientation = edge?.curveMatchesEdgeOrientation !== false
        const pcurve = physicalPcurve ?? EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, ellipse, surface, {
            ...settings,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
        })
        if (!pcurve) {
            return null
        }
        if (!physicalPcurve) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, resolveStoredPcurveEndpointUvs(pcurve), surface)
        }
        const children = polygons && AnalyticPhysicalWire.projectEllipseChildPolygons(
            edge,
            polygons,
            [{ domain: pcurve.domain, sourceDomain: pcurve.domain, pcurve }],
            Number(settings.lengthUnitScale) || 1
        )
        if (children) {
            return { children }
        }
        const curveOrderPositions = curveMatchesEdgeOrientation ? retainedPositions : retainedPositions.slice().reverse()
        const parameters = curveOrderPositions.map(
            (position) => EllipseSampleParameters.getRetainedParameter(position, ellipse) ?? AnalyticGeometry.pointAngleOnEllipse(ellipse, position)
        )
        for (let index = 1; index < parameters.length; index += 1) {
            while (parameters[index] <= parameters[index - 1] + 1e-12) {
                parameters[index] += Math.PI * 2
            }
        }
        if (parameters.length === 0 || (closed && parameters.length < 2)) {
            return null
        }

        const domainCenter = (pcurve.domain[0] + pcurve.domain[1]) / 2
        const parameterCenter = (parameters[0] + parameters.at(-1)) / 2
        const periodOffset = Math.round((domainCenter - parameterCenter) / (Math.PI * 2)) * Math.PI * 2
        const samples = parameters.map((parameter, index) => {
            // The closed polygon's two endpoint occurrences share XYZ. Edge discretization keeps
            // the distinct first and last curve parameters, including a rounded full turn.
            const placed = closed && (index === 0 || index === parameters.length - 1)
                ? pcurve.domain[index === 0 ? 0 : 1]
                : parameter + periodOffset
            return { parameter: placed, pcurve, uv: EllipseCylinderPcurve.evaluateProjectedPcurve(pcurve, placed) }
        })
        // Periodic wire shift correction must translate the stored poles before evaluating these stations.
        // Keeping only UV arrays loses that representation and rounds a later period
        // shift differently from the 2D curve coefficient transformation.
        const ordered = curveMatchesEdgeOrientation ? samples : samples.reverse()
        return ordered.every(({ uv }) => Array.isArray(uv) && uv.length >= 2) ? ordered : null
    }
}
