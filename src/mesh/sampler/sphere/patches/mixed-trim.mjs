import { SphericalEdgeAmplification } from '../edge-amplification.mjs'
import { SphericalWireHealing } from './wire-healing.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { SphericalCircleProjection } from './boundaries/projected-circle-pcurves.mjs'
import { SphericalTriangles } from './triangles.mjs'
import { SphericalSeam } from './boundaries/periodic-seams.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'
import { describeProjectionLine, sampleProjectedLineEdge } from '../../sampling/projected-line-samples.mjs'
import { allocateSurfaceFrontier, buildSurfaceFrontierChains } from '../../triangulation/surface-frontier-allocation.mjs'
import { sampleSphericalNaturalBoundary } from './natural-boundary.mjs'
import { fixSphericalWireShifts } from './wire-shifts.mjs'

/**
 * Applies a mixed circular/B-spline spherical trim using the stored pcurves and range nodes.
 *
 * The same boundary pipeline applies independently of the number of retained edge samples.
 * Node insertion determines the surviving candidates and frontier connectivity.
 * @param {object} face Single-wire spherical face.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing and projection settings.
 * @param {object[]|null} [preparedBoundary=null] Previously healed classifier boundary.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sample or an empty result.
 */
export function sampleMixedSphericalTrim(face, surface, settings, preparedBoundary = null) {
    if (SphericalEdgeAmplification.hasSphericalAmplificationFailure(face, settings)) {
        return PlanarGeometry.createEmptySample()
    }
    const boundary = preparedBoundary ?? buildMixedSphericalTrimBoundary(face, surface, settings)
    if (boundary.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    const naturalBoundary = sampleSphericalNaturalBoundary(face, surface, settings, boundary)
    if (naturalBoundary) {
        return naturalBoundary
    }
    surface = boundary.surfaceDomain ? { ...surface, ...boundary.surfaceDomain } : surface
    const boundaryUvs = boundary.map((sample) => sample.uv)
    const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings)
    if (!interiorUvs) {
        return PlanarGeometry.createEmptySample()
    }
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, boundaryUvs, settings)
    const allocated = allocateSurfaceFrontier(boundary.computedFrontierChains, geometryScale)
    const frontier = allocated?.samples ?? boundary
    const traceMesh = globalThis.process?.env?.TRACE_CAD_SPHERICAL_MIXED_MESH_FACE_ID === String(face.id)
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
        frontier.map((sample) => sample.uv),
        interiorUvs,
        {
            constraintMode: 'replay',
            retainReplayState: traceMesh,
            // Delaunay triangulation heap-sorts the initial frontier by U + V.
            boundaryInsertionOrder: 'sum',
            geometryScale,
            interiorInsertionOrder: 'sum',
            preserveReplayTriangleOrder: true,
            constraintEdges: allocated?.links,
            constraintBoundaryEdges: allocated?.links,
            debugBoundaryReplay: traceMesh,
            collectReplayOutcomes: traceMesh,
            collectReplayDetails: traceMesh
        }
    )
    if (traceMesh) {
        console.error(
            'TRACE_SPHERICAL_MIXED_MESH',
            JSON.stringify({
                faceId: face.id,
                boundary,
                interiorUvs,
                geometryScale,
                surface,
                scale: settings.lengthUnitScale,
                frontier: frontier.map((sample) => ({
                    parameter: sample.parameter,
                    position: sample.position,
                    uv: sample.uv,
                    working: WorkingPoint.read(sample.position, Number(settings.lengthUnitScale) || 1)
                })),
                triangulation,
                chains: boundary.computedFrontierChains?.map((chain) => ({
                    id: chain.edge?.id,
                    reversed: chain.reversed,
                    pcurve: chain.samples[0]?.pcurve ?? chain.evaluateUv?.surfacePcurve,
                    samples: chain.samples.map((sample) => ({ parameter: sample.parameter, uv: sample.uv }))
                }))
            })
        )
    }
    const retained = SphericalTriangles.collectReplayNodes(triangulation, frontier.length)
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingUnitPositions = retained.positions.map((uv, index) =>
        frontier[index]
            ? (WorkingPoint.read(frontier[index].position, scale) ?? frontier[index].position.map((value) => value * scale))
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs?.[index] ?? uv).position
    )
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(
        surface,
        face.sameSense,
        frontier,
        retained,
        null,
        // Mesh generation identifies pole branches by UV, even at coincident XYZ.
        // Keep the allocated nodes and the parametric winding through serialization.
        { triangleOrientation: 'parametric-winding', preserveVertices: true }
    )
    // Mesh generation binds all frontier slots before triangle traversal appends live
    // interiors. A later cavity can leave a registered boundary node unused.
    return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: frontier.length }
}

/**
 * Builds the healed classifier frontier for one mixed spherical wire.
 *
 * Wire repair translates whole stored pcurves across periodic seams. Mesh repair then
 * copies the closest neighboring endpoint UVs in face-oriented wire order. Finally,
 * Wire point collection excludes each oriented chain's final point;
 * this healed frontier also supplies the range splitter's bounds.
 * @param {object} face Single-wire face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing and projection settings.
 * @returns {{position: number[], uv: number[]}[]} Classifier loop.
 */
export function buildMixedSphericalTrimBoundary(face, surface, settings) {
    const edges = face?.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'sphere' ||
        face?.bounds?.length !== 1 ||
        edges.length === 0 ||
        edges.some((edge) => !['LINE', 'CIRCLE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return []
    }

    const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    let chains = []
    const projectionOrder = edges.map((unused, index) => index)
    if ((face.sameSense !== false) !== (face.bounds[0].sameSense !== false)) {
        projectionOrder.reverse()
    }
    for (const edgeIndex of projectionOrder) {
        const edge = edges[edgeIndex]
        if (edge.curveType === 'LINE') {
            const line = describeProjectionLine(edge, projectionSettings)
            const evaluator =
                line && SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(line.sourceCurve, surface, ...line.domain, projectionSettings)
            chains[edgeIndex] = evaluator
                ? sampleProjectedLineEdge(edge, surface, projectionSettings, evaluator.surfacePcurve, { evaluator })
                : []
            continue
        }
        if (edge.curveType === 'CIRCLE') {
            chains[edgeIndex] = SphericalCircleProjection.sampleProjectedCircleEdgeSamples(
                edge,
                AnalyticGeometry.describeCurve(edge.curve),
                surface,
                projectionSettings
            )
            continue
        }
        const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, projectionSettings)
        const pcurve = samples[0]?.pcurve
        if (pcurve) {
            const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
            for (const sample of samples) {
                sample.projectedUvEvaluator = evaluator
            }
        }
        chains[edgeIndex] = samples
    }
    if (chains.some((chain) => chain.length < 2)) {
        return []
    }
    chains = fixSphericalWireShifts(
        edges,
        chains,
        surface,
        settings,
        (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    )

    const wireReversed = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    const orientedChains = wireReversed
        ? chains
              .slice()
              .reverse()
              .map((chain) => chain.slice().reverse())
        : chains
    const sourceEdgeByChain = new Map(orientedChains.map((chain, index) => [chain, edges[wireReversed ? edges.length - 1 - index : index]]))
    const faceChains =
        face.bounds[0].publishedWireSurfaceType === 'plane'
            ? orientedChains
            : SphericalWireHealing.insertDegeneratedEdges(orientedChains, surface, settings)
    // Wire validation sums the raw oriented pcurve deltas before meshing heals
    // shared endpoints. A full period identifies a missing pole seam, not a closed lune.
    const wireUDelta = faceChains.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
    const ordered = EdgeSampleChainUtils.orderConnectedWire(faceChains)
    if (ordered.length !== faceChains.length) {
        return []
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(ordered)
    const boundary = PlanarGeometry.orientLoopSamples(
        healed.flatMap((chain) => chain.samples.slice(0, -1)),
        1
    )
    Object.defineProperty(boundary, 'wireUDelta', { value: wireUDelta })
    Object.defineProperty(boundary, 'projectedChains', { value: chains })
    Object.defineProperty(boundary, 'retainedPhysicalChains', { value: healed.map((chain) => chain.samples) })
    // Mesh generation allocates every physical edge, including topology repair's generated
    // pole bridge. Classifier traversal cannot replace stored pcurve allocation:
    // reversing a circular edge changes its link IDs and later element order.
    const frontierChains = buildSurfaceFrontierChains(faceChains, healed, sourceEdgeByChain)
    Object.defineProperty(boundary, 'computedFrontierChains', { value: frontierChains })
    if (faceChains.length === edges.length) {
        // Wire intersection refinement requires original edge evaluators.
        Object.defineProperty(boundary, 'checkerChains', { value: frontierChains })
    }
    if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_MIXED === '1') {
        console.error(
            'TRACE_SPHERICAL_MIXED',
            JSON.stringify({
                faceId: face.id,
                wireUDelta,
                chains: healed.map((chain) => chain.samples.map((sample) => ({ uv: sample.uv, parameter: sample.parameter })))
            })
        )
    }
    return boundary
}
