import {
    SphericalCircleOwnerCuts,
    SphericalSeam,
    resolveSphericalMeridianParameters,
    evaluateSphericalMeridianSample,
    approximateSphericalMeridianCurve,
    SPHERICAL_RANGE_COINCIDENCE_TOLERANCE
} from './boundaries/periodic-seams.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { measureSharedParameterPcurveTolerance } from '../../pcurves/shared-parameters.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { createUvNodeRegistry, allocateSurfaceFrontier } from '../../triangulation/mutable-triangle-edge-index.mjs'
import { resolveNaturalBoundIntervals } from '../../geometry/bounds/natural-bound-intervals.mjs'
import { wireArea } from '../../planar/loops/wire-area.mjs'
import { SphericalWireHealing } from './wire-pcurves.mjs'
import { SphericalCircleProjection } from './boundaries/circle-transfer.mjs'
import { SphericalProjectionContext } from './boundaries/projection-context.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { createMeshClassifier } from '../../triangulation/frontier.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

const PERIOD = 2 * Math.PI
const COINCIDENCE_TOLERANCE = 1e-7
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Checks the stored sphere pcurve and copied 3D curve range of each final topology repair replacement edge.
 * Edge parameter consistency check validates each physical range with the 23-point adaptor walk.
 * @param {object} owner Located sphere owner.
 * @param {Map<number, object[]>} ownerInputs Ordered shape incidence.
 * @param {object} settings Face-local transfer precision and units.
 * @param {Map} transfers Storage local to this shape's tolerance pass.
 * @returns {object|null} Aggregated edge, face and original-vertex contributions when the edge was divided.
 */
export function resolvePhysicalSphericalCircleTolerances(owner, ownerInputs, settings, transfers) {
    const bounds = owner.faceBoundEdges
    if (bounds?.length !== 1 || !bounds[0]?.length || bounds[0].some((edge) => edge.curveType !== 'CIRCLE')) {
        return null
    }
    if (!transfers.has(bounds)) {
        transfers.set(bounds, SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, { ...settings, edgeOwnerSamplingInputs: ownerInputs }))
    }
    const pieces = transfers.get(bounds)?.edges.get(owner.edge.id)?.pieces
    if (!pieces?.length) {
        return null
    }
    const curve = AnalyticGeometry.describeCurve(owner.edge.curve)
    const range = CircularRailSampling.resolveTransferredEdgeRange(owner.edge, curve, settings)
    // A seam may contain repeated occurrences of the same full-range curve.
    // Only actual physical interval replacement changes the edge validation walk.
    if (pieces.every((piece) => Math.abs(piece.domain[1] - piece.domain[0] - Math.abs(range.sweep)) <= PARAMETRIC_COINCIDENCE_TOLERANCE)) {
        return null
    }
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale) || 1
    const workingCurve = AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    const workingSurface = { ...owner.surface, origin: owner.surface.origin.map((value) => value * scale), radius: owner.surface.radius * scale }
    const vertices = new Map()
    let maximum = COINCIDENCE_TOLERANCE
    for (const piece of pieces) {
        const measured = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, piece.pcurve, { domain: piece.domain })
        if (measured === null) {
            return null
        }
        const tolerance = Math.max(COINCIDENCE_TOLERANCE, measured)
        maximum = Math.max(maximum, tolerance)
        // Only children incident to an original vertex raise that vertex's tolerance.
        for (const [id, parameter] of [[owner.edge.startVertexId, range.startParameter], [owner.edge.endVertexId, range.endParameter]]) {
            if (piece.domain.some((end) => Math.abs(end - parameter - PERIOD * Math.round((end - parameter) / PERIOD)) <= PARAMETRIC_COINCIDENCE_TOLERANCE)) {
                vertices.set(id, Math.max(vertices.get(id) ?? 0, tolerance / scale))
            }
        }
    }
    return { edgeTolerance: maximum / scale, shapeTolerance: maximum / scale, vertices }
}

/**
 * Stores spherical mesh nodes in working units.
 * Scale the radius before evaluating the sphere's angular
 * products. Scaling a point after evaluation changes single-precision area-vector
 * accumulation in vertex normal calculation, even at identical UVs.
 * @param {object} surface Source-unit spherical support.
 * @param {object[]} frontier Registered physical edge samples.
 * @param {object} retained Retained UV nodes and their original evaluation UVs.
 * @param {object} settings Transfer scale and meshing settings.
 * @returns {number[][]} Stored working-unit XYZ nodes before face-location conversion.
 */
function resolveSphericalTriangulationPoints(surface, frontier, retained, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        radius: surface.radius * scale
    }
    return retained.positions.map((uv, index) =>
        frontier[index]
            ? (WorkingPoint.read(frontier[index].position, scale) ?? frontier[index].position.map((value) => value * scale))
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs?.[index] ?? uv).position
    )
}

/**
 * Adds the natural spherical outer wire when an isolated closed trim removes a hole.
 *
 * Natural boundary insertion selects a free periodic cut from the stored pcurve hull,
 * creates the full sphere's two meridian occurrences and two degenerate pole edges, and
 * preserves the original negative wire as an inner constraint. Meshing registers those
 * physical frontier identities before it inserts the ordinary sphere range-splitter lattice.
 * @param {object} face Circular spherical face.
 * @param {object} surface Spherical support.
 * @param {object} settings Working unit and mesh tolerances.
 * @param {object[]} boundary Projected circular wire with physical-chain metadata.
 * @returns {object|null} Natural-bound mesh, which is empty when the hole leaves no free meridian, or null when the existing wire is
 *     an outer bound.
 */
export function sampleSphericalNaturalBoundary(face, surface, settings, boundary) {
    const chains = boundary.projectedChains
    if (!chains?.length) {
        return null
    }
    const analyticEdges = chains.map((chain, index) => ({
        pcurve: { ...chain[0].projectedUvEvaluator.surfacePcurve, evaluateUv: chain[0].projectedUvEvaluator },
        first: Math.min(chain[0].parameter, chain.at(-1).parameter),
        last: Math.max(chain[0].parameter, chain.at(-1).parameter),
        reversed: face.bounds[0].edges[index].curveMatchesEdgeOrientation === false
    }))
    const hasDegenerated = boundary.retainedPhysicalChains.length !== chains.length || face.bounds[0].edges.some((edge) => edge.degenerated) ||
        face.bounds[0].publishedWireSurfaceType === 'plane'
    // The parts of a divided edge share its identity. Only a seam occurs twice in the wire.
    const ids = [...new Set(face.bounds[0].edges.map((edge) => edge.parentCircleOccurrence ?? edge))].map((edge) => edge.id)
    const hasSeam = ids.some((id, index) => id && ids.indexOf(id) !== index)
    if (hasDegenerated || hasSeam || wireArea({ face, analyticEdges }) >= 0) {
        return null
    }
    const hull = chains.flatMap((c) =>
        c[0].projectedUvEvaluator.surfacePcurve.type === 'line' ? c.map((s) => s.uv) : c[0].projectedUvEvaluator.surfacePcurve.controlPoints
    )
    const wireBounds = [0, 1].map((axis) => [
        LongLists.minimum(hull.map((point) => point[axis])),
        LongLists.maximum(hull.map((point) => point[axis]))
    ])
    const selection = resolveNaturalBoundIntervals(
        [
            [0, Math.PI * 2],
            [-Math.PI / 2, Math.PI / 2]
        ],
        [wireBounds],
        [true, false]
    )
    if (!selection) {
        return null
    }
    if (selection.isBlocked) {
        // Every meridian would divide the hole. The general mesher cuts the surface from pole to pole along the hole instead.
        return PlanarGeometry.createEmptySample()
    }
    const [[cut, rightU], [vmin, vmax]] = selection.bounds
    const shift = selection.wireShifts[0]
    if (Math.abs(cut) >= 1e-9) {
        // Natural boundary insertion moves the new outer wire with UV wire translation's
        // recompute3d flag. 3D edge curve reconstruction uses at least 1e-5
        // working tolerance; mesh deflection raises the face budget to
        // twice that edge tolerance while retaining the original edge budget.
        const scale = Number(settings.lengthUnitScale) || 1
        settings = {
            ...settings,
            faceChordTolerance: Math.max(settings.faceChordTolerance ?? settings.linearDeflection, 2e-5 / scale)
        }
    }
    // 3D curve reconstruction uses the first stored seam pcurve. Face construction stores
    // its upper-U branch first, and UV wire translation translates both occurrences
    // before the second rebuild. Preserve that rotation when a cut is shifted.
    const supportU = Math.abs(cut) < 1e-9 ? cut : rightU
    const parameters = resolveSphericalMeridianParameters(surface, vmin, vmax, settings, supportU, [cut, rightU])
    if (parameters.length < 2) {
        return null
    }
    const approx = approximateSphericalMeridianCurve(surface, vmin, vmax, settings, supportU)
    const left = parameters.map((v) => evaluateSphericalMeridianSample(surface, [cut, v], approx, vmin, vmax, supportU))
    const right = parameters.map((v) => evaluateSphericalMeridianSample(surface, [rightU, v], approx, vmin, vmax, supportU))
    // Face construction creates the pole vertices with surface point evaluation. When a natural
    // boundary is shifted, UV wire translation recomputes those shared vertices from
    // the translated pcurves, independently of the meridian approximation.
    const unitScale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * unitScale), radius: surface.radius * unitScale }
    const vertexU = Math.abs(cut) < 1e-9 ? 0 : rightU
    for (const [index, v] of [[0, vmin], [left.length - 1, vmax]]) {
        const point = AnalyticGeometry.evaluateSurface(surface, [vertexU, v]).position
        WorkingPoint.retain(point, AnalyticGeometry.evaluateSurface(workingSurface, [vertexU, v]).position, unitScale)
        left[index].position = point
        right[index].position = point
    }
    const outer = [...left, ...right],
        outerCycle = [...left.map((_, i) => left.length - 1 - i), ...right.map((_, i) => left.length + i)]
    const inner = boundary.retainedPhysicalChains.flatMap((chain) =>
        chain.slice(0, -1).map((sample) => ({
            ...sample,
            uv: sample.uv.map((value, axis) => value + shift[axis])
        }))
    )
    const outerUvs = outerCycle.map((index) => outer[index].uv)
    const innerUvs = inner.map((sample) => sample.uv)
    const ranges = outer.map((sample) => sample.uv)
    const interior = SphericalTriangles.resolveSurfaceNodeSourceUvs(outerUvs, surface, settings, ranges, [innerUvs])
    if (!interior) {
        return null
    }
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, ranges, settings)
    if (!geometryScale) {
        return null
    }
    const registry = createSphericalFrontierRegistry(surface, geometryScale, settings)
    const full = []
    /**
     * Registers one physical pcurve node, retaining the first stored XYZ/UV owner.
     * @param {object} sample Input sample supplying `uv`.
     * @returns {unknown} Value produced by the current operation.
     */
    function register(sample) {
        const index = registry.register(
            sample.uv.map(
                (value, axis) =>
                    (value - [geometryScale.rangeU, geometryScale.rangeV][axis][0]) / [geometryScale.deltaU, geometryScale.deltaV][axis]
            )
        )
        if (index === full.length) {
            full.push(sample)
        }
        return index
    }
    const outerIndices = outer.map(register)
    // Mesh generation visits pcurve samples in increasing curve parameter. The edge
    // orientation reverses each link's direction, independently of link allocation order.
    const constraints = []
    for (let index = 1; index < left.length; index++) {
        constraints.push([outerIndices[index], outerIndices[index - 1]])
    }
    for (let index = left.length + 1; index < outer.length; index++) {
        constraints.push([outerIndices[index - 1], outerIndices[index]])
    }
    constraints.push([outerIndices[0], outerIndices[left.length]])
    constraints.push([outerIndices.at(-1), outerIndices[left.length - 1]])
    for (const chain of boundary.retainedPhysicalChains) {
        const reversed = chain[0].parameter > chain.at(-1).parameter
        const samples = (reversed ? chain.slice().reverse() : chain).map((sample) => ({
            ...sample,
            uv: sample.uv.map((value, axis) => value + shift[axis])
        }))
        // Mesh generation registers each increasing 3D curve walk before orienting its links.
        const indices = samples.map(register)
        for (let index = 1; index < indices.length; index++) {
            if (indices[index - 1] !== indices[index]) {
                constraints.push(reversed ? [indices[index], indices[index - 1]] : [indices[index - 1], indices[index]])
            }
        }
    }
    const uvs = full.map((sample) => sample.uv)
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(uvs, interior, {
        constraintMode: 'replay',
        retainReplayState: false,
        geometryScale,
        constraintEdges: constraints,
        constraintBoundaryEdges: constraints,
        boundaryInsertionOrder: 'sum',
        interiorInsertionOrder: 'sum'
    })

    const retained = SphericalTriangles.collectReplayNodes(triangulation, full.length)
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, full, retained, null, {
        triangleOrientation: 'parametric-winding',
        preserveVertices: true
    })
    sample.workingUnitPositions = resolveSphericalTriangulationPoints(surface, full, retained, settings)
    sample.retainedBoundaryVertexCount = full.length
    return sample
}

/**
 * Creates the UV node registry for a spherical patch.
 * @param {object} surface Spherical support.
 * @param {object} geometryScale Range-splitter face basis.
 * @param {object} settings Working unit and face tolerance.
 * @returns {object} Coordinate-based frontier registry.
 */
function createSphericalFrontierRegistry(surface, geometryScale, settings) {
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radius = surface.radius * (Number(settings.lengthUnitScale) || 1)
    const ratio = radius > 1e-7 ? faceTolerance / (2 * radius) : 0
    const resolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
    const ranges = [geometryScale.rangeU, geometryScale.rangeV]
    const deltas = [geometryScale.deltaU, geometryScale.deltaV]
    const tolerances = ranges.map(([first, last]) => Math.max(Math.min(1e-5, 1.1 * resolution), 1e-7 * (last - first)))
    return createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
        cellSizeU: (14 * tolerances[0]) / deltas[0],
        cellSizeV: (14 * tolerances[1]) / deltas[1]
    })
}

/** Allocates and orients triangles on spherical patches. */
export class SphericalTriangles {
    /**
     * Triangulates a circular spherical wire with generated pcurves and range nodes.
     *
     * Each distinct pole UV participates in the constrained frontier. The complete pcurve
     * range includes shared endpoints that the classifier wire itself need not retain.
     * Spherical parameter subdivision generates its staggered lattice from this range and
     * the requested deflection; the ordinary Delaunay replay decides which nodes remain.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Existing edge polygon.
     * @param {object} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Spherical mesh or an empty sample.
     */
    static sampleTriangularPatch(face, surface, boundaryLoop, settings) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (surface?.type !== 'sphere' || face?.bounds?.length !== 1 || edges.length < 2 || edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return PlanarGeometry.createEmptySample()
        }
        const projectedLoop = SphericalTriangles.#sampleProjectedLoop(face, surface, settings)
        const naturalBoundarySample = sampleSphericalNaturalBoundary(face, surface, settings, projectedLoop)
        if (naturalBoundarySample) {
            return naturalBoundarySample
        }
        const effectiveLoop = SphericalTriangles.#isValidProjectedSphericalBoundaryLoop(projectedLoop) ? projectedLoop : boundaryLoop
        if ((effectiveLoop?.length ?? 0) < 3) {
            return PlanarGeometry.createEmptySample()
        }

        // Both pcurve branches at a pole are frontier nodes. Registering their common 3D
        // position does not merge their different UVs (node registration).
        const boundaryUvs = effectiveLoop.map((sample) => sample.uv.slice())
        const rangeUvs = effectiveLoop.computedRangeUvs ?? boundaryUvs
        const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings, rangeUvs)
        if (!interiorUvs) {
            return PlanarGeometry.createEmptySample()
        }
        const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, rangeUvs, settings)
        const allocated = allocateSurfaceFrontier(effectiveLoop.computedFrontierChains, geometryScale)
        const computedBoundary =
            allocated?.samples ??
            effectiveLoop.map((sample, index) => ({
                position: sample.position,
                uv: boundaryUvs[index]
            }))
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            computedBoundary.map((sample) => sample.uv),
            interiorUvs,
            {
                constraintMode: 'replay',
                retainReplayState: false,
                constraintEdges: allocated?.links,
                constraintBoundaryEdges: allocated?.links,
                // Delaunay mesh initialization heap-sorts the registered frontier in metric U+V order.
                boundaryInsertionOrder: 'sum',
                geometryScale,
                interiorInsertionOrder: 'sum',
                preserveReplayTriangleOrder: true,
                debugBoundaryReplay: globalThis.process?.env?.TRACE_CAD_SPHERICAL_TRIANGLE_FACE_ID === String(face.id)
            }
        )
        if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_TRIANGLE_FACE_ID === String(face.id)) {
            console.error(
                'TRACE_SPHERICAL_TRIANGLE',
                JSON.stringify({
                    faceId: face.id,
                    boundaryUvs,
                    frontierChains: effectiveLoop.computedFrontierChains,
                    frontierPcurves: effectiveLoop.computedFrontierChains?.map((chain) => chain.samples[0]?.projectedUvEvaluator?.surfacePcurve),
                    rangeUvs,
                    interiorUvs,
                    geometryScale,
                    settings: {
                        linearDeflection: settings.linearDeflection,
                        faceChordTolerance: settings.faceChordTolerance,
                        angularDeflection: settings.angularDeflection,
                        minimumCurveLength: settings.minimumCurveLength
                    },
                    radius: surface.radius,
                    triangulation: {
                        positions: triangulation.positions,
                        indices: triangulation.indices,
                        triangleOrders: triangulation.triangleOrders,
                        boundaryReplay: triangulation.boundaryReplay
                    }
                })
            )
        }
        // Mesh generation retains the UV-domain triangle orientation even when distinct
        // pole nodes share one XYZ position. Such a triangle has no usable 3D cross
        // product, so a local-normal winding test cannot apply the face orientation.
        const retained = SphericalTriangles.collectReplayNodes(triangulation, computedBoundary.length)
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, computedBoundary, retained, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        return {
            ...sample,
            workingUnitPositions: resolveSphericalTriangulationPoints(surface, computedBoundary, retained, settings),
            retainedBoundaryVertexCount: computedBoundary.length
        }
    }

    /**
     * Samples the projected wire of a face between circles.
     *
     * Every circle gets the points that its curve on the surface requires. Two neighbors that reach a pole on different meridians
     * keep both of their end points, and an edge at the pole joins them.
     * @param {object} face Face with a single wire of circles.
     * @param {object} surface Spherical surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Oriented loop with its projected and physical chains, or an empty loop for a curve
     *     that is no circle.
     */
    static #sampleProjectedLoop(face, surface, settings) {
        const { edges } = face.bounds[0]
        const isReversed = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
        const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        const chains = []
        // STEP transfer generates pcurves in the translated wire's traversal order.
        // Pcurve construction's endpoint cache affects subsequent periodic projections.
        const projectionOrder = edges.map((unused, index) => index)
        if (isReversed) {
            projectionOrder.reverse()
        }
        for (const edgeIndex of projectionOrder) {
            const edge = edges[edgeIndex]
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            if (circle?.type !== 'circle') {
                return []
            }
            chains[edgeIndex] = SphericalCircleProjection.sampleProjectedCircleEdgeSamples(edge, circle, surface, projectionSettings)
        }
        // Topology repair visits the wire on the forward face. Its traversal determines
        // the sequence of whole-pcurve translations; opposite translations still
        // leave observable rounding in the stored B-spline poles.
        const forwardChains = isReversed ? chains.toReversed().map((chain) => chain.toReversed()) : chains
        SphericalProjectionContext.alignSphericalPcurveWire(forwardChains, surface, settings)
        const healedChains = SphericalWireHealing.healWire(chains, face, surface, settings)
        /**
         * Tests whether two neighbors of the loop are one point. Both branches of a pole remain.
         * @param {{position: number[], uv: number[]}} first Sample.
         * @param {{position: number[], uv: number[]}} second Sample behind the first one.
         * @returns {boolean} Whether the loop needs only one of them.
         */
        const isSamePoint = (first, second) =>
            PlanarGeometry.pointsEqual(first.position, second.position) &&
            !SphericalWireHealing.shouldInsertDegeneratedEdge(surface, first, second, settings)
        const samples = []
        for (const sample of healedChains.flat()) {
            if (!samples.length || !isSamePoint(samples.at(-1), sample)) {
                samples.push(sample)
            }
        }
        if (samples.length > 1 && isSamePoint(samples.at(-1), samples[0])) {
            samples.pop()
        }
        const boundary = PlanarGeometry.orientLoopSamples(samples, 1)
        boundary.projectedChains = chains
        boundary.retainedPhysicalChains = healedChains
        boundary.computedFrontierChains = healedChains.computedFrontierChains
        boundary.computedRangeUvs = healedChains.flatMap((chain) => chain.map((sample) => sample.uv.slice()))
        return boundary
    }

    /**
     * Rebuilds the spherical surface-node lattice in generated row order.
     *
     * @param {number[][]} boundaryUvs Ordered outer classifier wire in spherical UV space.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number, lengthUnitScale?: number, faceTolerance?: number}} settings Source-unit sampling budget and working-unit face tolerance.
     * @param {number[][]} [rangeUvs=boundaryUvs] All retained pcurve samples used by the range splitter.
     * @param {number[][][]} [innerWires=[]] Oriented inner pcurve wires registered with the same classifier.
     * @returns {number[][]|null} Generated surface-node UVs, or `null` when the range is invalid.
     * @internal
     */
    static resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings, rangeUvs = boundaryUvs, innerWires = []) {
        if (surface?.type !== 'sphere' || (boundaryUvs?.length ?? 0) < 3) {
            return null
        }

        const uRange = BsplineRangeScale.resolveSurfaceRange(surface, rangeUvs, 0)
        const vRange = BsplineRangeScale.resolveSurfaceRange(surface, rangeUvs, 1)
        const defaultStep = SphericalTriangles.resolveSurfaceNodeDefaultStep(surface.radius, settings)
        const uStep = SphericalTriangles.#resolveRangeStep(uRange, defaultStep)
        const vStep = SphericalTriangles.#resolveRangeStep(vRange, defaultStep)
        if (!uStep || !vStep) {
            return null
        }

        // Node insertion classifies the candidate and its UV tolerance rectangle
        // against the oriented pcurve wires before inserting it into the triangulation.
        const workingRadius = surface.radius * (Number(settings.lengthUnitScale) || 1)
        const tolerance = SphericalSeam.resolveRangeTolerance(workingRadius, settings.faceTolerance, uRange, vRange)
        const classify = createMeshClassifier([boundaryUvs, ...innerWires], tolerance, uRange, vRange)
        const surfaceNodeUvs = []
        const halfUStep = uStep.step * 0.5
        let shiftedRow = false
        for (let v = vRange[0] + vStep.step; v < vStep.limit; v += vStep.step) {
            shiftedRow = !shiftedRow
            const rowOffset = shiftedRow ? halfUStep : 0
            for (let u = uRange[0] + rowOffset; u < uStep.limit; u += uStep.step) {
                const uv = [u, v]
                if (classify(uv) !== 0) {
                    continue
                }

                surfaceNodeUvs.push(uv)
            }
        }

        return surfaceNodeUvs
    }

    /**
     * Resolves the default angular step for spherical surface-node rows.
     *
     * @param {number} radius Sphere radius.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number}} settings Meshing settings.
     * @returns {number} Shifted-grid angular step in radians.
     * @internal
     */
    static resolveSurfaceNodeDefaultStep(radius, settings) {
        const safeRadius = Math.max(Number(radius) || 0, 0)
        const linearDeflection = Math.max(Number(settings?.faceChordTolerance ?? settings?.linearDeflection) || 0, 0)
        const angularDeflection = Math.max(Number(settings?.angularDeflection) || 0, 0)
        const minimumLength = Math.max(Number(settings?.minimumCurveLength) || 0, 0)
        if (safeRadius <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE || angularDeflection <= 0) {
            return 0
        }

        const cosine = Math.max(1 - linearDeflection / safeRadius, 0)
        const deflectionStep = Math.min(2 * Math.acos(cosine), angularDeflection)
        const minimumLengthStep = minimumLength > SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ? Math.min(minimumLength / safeRadius, Math.PI / 2) : 0
        return 0.7 * Math.max(deflectionStep, minimumLengthStep)
    }

    /**
     * Resolves one sphere range-splitter step and upper loop limit.
     *
     * @param {number[]} range Min/max UV range.
     * @param {number} defaultStep Default angular step.
     * @returns {{step: number, limit: number}|null} Range step and upper loop limit.
     * @private
     */
    static #resolveRangeStep(range, defaultStep) {
        const difference = range[1] - range[0]
        if (!Number.isFinite(difference) || difference <= 0 || !Number.isFinite(defaultStep) || defaultStep <= 0) {
            return null
        }

        return {
            step: difference / (Math.trunc(difference / defaultStep) + 1),
            limit: range[1] - SPHERICAL_RANGE_COINCIDENCE_TOLERANCE
        }
    }

    /**
     * Collects the frontier and the interior nodes referenced by surviving triangles.
     *
     * Bind every frontier node during mesh initialization, then
     * bind live interior nodes in triangle traversal order. Allocated
     * range candidates rejected by the replay do not enter the final indexed triangulation.
     *
     * @param {{positions: number[][], indices: number[]}} triangulation Replay allocation.
     * @param {number} boundaryCount Number of registered frontier nodes.
     * @returns {{positions: number[][], indices: number[]}} Output node allocation.
     * @internal
     */
    static collectReplayNodes(triangulation, boundaryCount) {
        const positions = triangulation.positions.slice(0, boundaryCount)
        const nodeEvaluationUvs = positions.map((uv, index) => triangulation.nodeEvaluationUvs?.[index] ?? uv)
        const mapping = new Map(positions.map((unused, index) => [index, index]))
        const indices = triangulation.indices.map((index) => {
            if (!mapping.has(index)) {
                mapping.set(index, positions.length)
                positions.push(triangulation.positions[index])
                nodeEvaluationUvs.push(triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index])
            }
            return mapping.get(index)
        })
        return { positions, indices, nodeEvaluationUvs }
    }

    /**
     * Reports whether a projected spherical boundary preserves distinct edge samples.
     *
     * A failed 3D-circle-to-sphere pcurve projection can collapse a non-singular arc to repeated copies
     * of one UV point. The mesher retains the existing edge polygon when no valid projected pcurve is
     * available, so such a candidate must not replace the topological boundary chain. Distinct UV
     * representatives of a singular sphere pole remain valid because their coordinates do not match.
     *
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Projected spherical boundary candidate.
     * @returns {boolean} Whether the projected candidate can replace the sampled edge loop.
     * @private
     */
    static #isValidProjectedSphericalBoundaryLoop(boundaryLoop) {
        if ((boundaryLoop?.length ?? 0) < 3) {
            return false
        }

        for (let index = 0; index < boundaryLoop.length; index += 1) {
            const current = boundaryLoop[index]
            const next = boundaryLoop[(index + 1) % boundaryLoop.length]
            if (Math.hypot(current.uv[0] - next.uv[0], current.uv[1] - next.uv[1]) <= 1e-12) {
                return false
            }
        }

        return true
    }
}

/**
 * Meshes the natural boundary created for a vertex-loop-only spherical face.
 * Natural boundary insertion delegates to face construction: its
 * Constant-U isoline circle is one physical meridian with two pcurve occurrences, joined by
 * degenerate pole edges. Mesh generation registers those occurrences before the
 * Sphere domain subdivision lattice and Delaun's metric U+V insertion passes.
 * @param {object} face Source face and orientation.
 * @param {object} surface Spherical supporting geometry.
 * @param {object} settings Edge, face and working-unit settings.
 * @returns {object} Frontier mesh, or an empty unsupported sample.
 */
export function sampleFullSphericalVertexLoopFace(face, surface, settings) {
    const bounds = face?.bounds ?? []
    if (
        surface?.type !== 'sphere' ||
        (face.computedNaturalBoundary !== true &&
            (!bounds.length || !bounds.every((bound) => bound.loopType === 'vertex' && !bound.edges?.length)))
    ) {
        return PlanarGeometry.createEmptySample()
    }

    const first = -Math.PI / 2
    const last = Math.PI / 2
    const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(surface.radius, last - first, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
    const step = (last - first) / count
    const parameters = [first]
    let parameter = first
    for (let index = 1; index < count; index += 1) {
        parameter += step
        parameters.push(parameter)
    }
    parameters.push(last)
    // The meridian at U = 0 is an exact circle. A C1
    // approximation is needed only when topology repair adds a missing trim meridian.
    const meridian = { type: 'circle', origin: surface.origin, radius: surface.radius, xAxis: surface.xAxis, yAxis: surface.zAxis }
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingMeridian = { ...meridian, origin: workingSurface.origin, radius: workingSurface.radius }
    const left = parameters.map((v) => ({
        position: WorkingPoint.retain(AnalyticGeometry.evaluateCirclePoint(meridian, v), AnalyticGeometry.evaluateCirclePoint(workingMeridian, v), scale),
        uv: [0, v]
    }))
    const right = parameters.map((v, index) => ({
        position: WorkingPoint.copy(left[index].position, left[index].position.slice()),
        uv: [Math.PI * 2, v]
    }))
    // Both pole pcurve representatives survive even though their XYZs coincide.
    for (const index of [0, parameters.length - 1]) {
        const position = WorkingPoint.retain(
            AnalyticGeometry.evaluateSurface(surface, left[index].uv).position,
            AnalyticGeometry.evaluateSurface(workingSurface, left[index].uv).position,
            scale
        )
        left[index].position = position
        right[index].position = WorkingPoint.copy(position, position.slice())
    }
    const boundary = [...left, ...right]
    const uvs = boundary.map((sample) => sample.uv)
    const cycle = [...left.map((_, index) => left.length - 1 - index), ...right.map((_, index) => left.length + index)]
    const domain = cycle.map((index) => uvs[index])
    const interior = SphericalTriangles.resolveSurfaceNodeSourceUvs(domain, surface, settings, uvs)
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, uvs, settings)
    if (!interior || !geometryScale) {
        return PlanarGeometry.createEmptySample()
    }
    const constraints = []
    // The meridian is one mesh edge with two pcurves. Mesh generation allocates
    // both increasing-parameter walks before visiting either pole edge.
    for (let index = 1; index < left.length; index += 1) {
        constraints.push([index, index - 1])
    }
    for (let index = left.length + 1; index < boundary.length; index += 1) {
        constraints.push([index - 1, index])
    }
    constraints.push([0, left.length])
    constraints.push([boundary.length - 1, left.length - 1])
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(uvs, interior, {
        constraintMode: 'replay',
        retainReplayState: false,
        constraintEdges: constraints,
        constraintBoundaryEdges: constraints,
        geometryScale,
        boundaryInsertionOrder: 'sum',
        interiorInsertionOrder: 'sum'
    })
    const retained = SphericalTriangles.collectReplayNodes(triangulation, boundary.length)
    const workingUnitPositions = retained.positions.map((uv, index) =>
        boundary[index]
            ? WorkingPoint.read(boundary[index].position, scale)
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs[index] ?? uv).position
    )
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, boundary, retained, null, {
        triangleOrientation: 'parametric-winding',
        preserveVertices: true
    })
    return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: boundary.length }
}
