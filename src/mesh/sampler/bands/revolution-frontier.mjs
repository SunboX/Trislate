import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { AnalyticWireReplay } from '../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import {
    MultiwireFrontier,
    createMeshClassifier,
    collectTriangulationNodes,
    orientFrontierMaterialToLeft
} from '../triangulation/frontier.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { RevolutionWireTolerance, allocateRevolutionWire } from '../ruled-surfaces/revolution-wires.mjs'
import { buildRevolutionWirePcurveContext } from './revolution-wire-pcurve-context.mjs'
import { withLackingPcurveTolerances } from '../pcurves/wire-pcurves.mjs'
import { BoundaryRangeSplitter } from './boundary-params-range-splitter.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../bspline/refinement/refinement-control-loop.mjs'
import { PeriodicRuledFrontier } from '../ruled-surfaces/boundaries/periodic-cylinder-wire-frontier.mjs'

/** Builds and indexes trimmed polygons on analytic surface bands. */
export class AnalyticBandPolygon {
    /**
     * Evaluates a UV triangulation on an analytic surface while preserving exact boundary points.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Boundary samples aligned with the triangulation prefix.
     * @param {{positions: number[][], indices: number[], nodeEvaluationUvs?: number[][]}} triangulation UV mesh with registration-time evaluation UVs.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     * @internal
     */
    static buildAnalyticSurfacePolygonSample(face, surface, boundaryLoop, triangulation) {
        const positions = []
        const normals = []

        for (let index = 0; index < triangulation.positions.length; index += 1) {
            // Delaunay vertex insertion records XYZ before UV is normalized into the range metric.
            // Re-evaluating the decoded mesh UV can move a registered point by one ULP.
            const uv = triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index]
            const evaluation = AnalyticGeometry.evaluateSurface(surface, uv)
            positions.push(boundaryLoop[index]?.position ?? evaluation.position)
            normals.push(face.sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
        }

        return {
            positions,
            normals,
            indices: AnalyticBandPolygon.#orientAnalyticSurfacePolygonTriangles(positions, normals, triangulation.indices)
        }
    }

    /**
     * Orients analytic polygon triangles against the same face-side normals exported per vertex.
     *
     * Range replay retains the classifier's triangle graph but serializes each triangle on the
     * oriented face side. Replay boundary order can be opposite to that face side on periodic surfaces,
     * so align winding without changing any diagonal or vertex ordering.
     *
     * @param {number[][]} positions Evaluated mesh positions.
     * @param {number[][]} normals Oriented vertex normals.
     * @param {number[]} indices Source triangle indices.
     * @returns {number[]} Triangle indices oriented to the analytic face side.
     * @private
     */
    static #orientAnalyticSurfacePolygonTriangles(positions, normals, indices) {
        const orientedIndices = []
        for (let index = 0; index < indices.length; index += 3) {
            const triangle = indices.slice(index, index + 3)
            const first = positions[triangle[0]]
            const second = positions[triangle[1]]
            const third = positions[triangle[2]]
            const firstEdge = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const secondEdge = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const triangleNormal = [
                firstEdge[1] * secondEdge[2] - firstEdge[2] * secondEdge[1],
                firstEdge[2] * secondEdge[0] - firstEdge[0] * secondEdge[2],
                firstEdge[0] * secondEdge[1] - firstEdge[1] * secondEdge[0]
            ]
            const targetNormal = triangle.reduce(
                (sum, vertexIndex) => [sum[0] + normals[vertexIndex][0], sum[1] + normals[vertexIndex][1], sum[2] + normals[vertexIndex][2]],
                [0, 0, 0]
            )
            orientedIndices.push(...(Vector3.dot(triangleNormal, targetNormal) < 0 ? [triangle[0], triangle[2], triangle[1]] : triangle))
        }
        return orientedIndices
    }
}

const TAU = Math.PI * 2

/**
 * Allocates an outer wire of a revolution face, which can contain its own seam, together with the holes inside it.
 * Every wire passes through the same projection, repair and node allocation as the only wire of a face.
 * @param {object} face Transferred face with at least two wires.
 * @param {object} surface Surface of revolution.
 * @param {object} settings Occurrence meshing settings.
 * @returns {object|null} Common frontier with its classifiers for the revolution mesher, or null when a wire is open
 *     around the axis or cannot be projected.
 */
function buildRevolutionMultiwireFrontier(face, surface, settings) {
    const wires = []
    for (const bound of face.bounds) {
        const wire = allocateWire({ ...face, bounds: [bound] }, surface, settings)
        if (!wire) {
            return null
        }
        wires.push(wire)
    }
    const polygons = wires.map((wire) => wire.allocated.classifierSamples.map((sample) => sample.uv))
    const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
    const { scale, workingSurface, wireSettings } = wires[outerIndex].context
    const periods = [TAU, closedMeridianPeriod(workingSurface.basisCurve)]
    for (const [index, wire] of wires.entries()) {
        const shift = index === outerIndex ? [0, 0] : MultiwireFrontier.resolveHolePlacement(polygons[index], polygons[outerIndex], periods)
        if (!shift) {
            return null
        }
        translateWire(wire.allocated, shift)
        // Classification counts the turns of each wire: positive around the material, negative around a hole.
        const samples = wire.allocated.classifierSamples
        const positive = PlanarGeometry.signedArea2D(samples.map((sample) => sample.uv)) >= 0
        wire.classifierSamples = positive === (index === outerIndex) ? samples : samples.toReversed()
        wire.frontier = orientWire(wire.allocated, positive)
    }
    const ordered = MultiwireFrontier.outerFirst(wires, outerIndex)
    const frontier = MultiwireFrontier.merge(
        wires.map((wire) => wire.frontier),
        outerIndex
    )
    const { tolerances, range } = wires[outerIndex].allocated
    return {
        scale,
        workingSurface,
        wireSettings,
        edges: wires.flatMap((wire) => wire.edges),
        frontier: frontier.frontierLoop,
        constraintEdges: frontier.constraintEdges,
        boundaryConstraintEdges: frontier.boundaryConstraintEdges,
        classifierSamples: wires[outerIndex].classifierSamples,
        innerBoundaryUvs: ordered.slice(1).map((wire) => wire.classifierSamples.map((sample) => sample.uv)),
        rangeSamples: ordered.flatMap((wire) => wire.classifierSamples),
        classify: createMeshClassifier(
            ordered.map((wire) => wire.classifierSamples.map((sample) => sample.uv)),
            tolerances,
            range.rangeU,
            range.rangeV
        )
    }
}

/**
 * Projects, repairs and allocates one wire of the face.
 * @param {object} face Face that contains only this wire.
 * @param {object} surface Surface of revolution.
 * @param {object} settings Occurrence meshing settings.
 * @returns {{context: object, edges: object[], allocated: object}|null} Allocated wire, or null when a stage does not support it.
 */
function allocateWire(face, surface, settings) {
    const replay = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense, { polygonsOnly: true })
    if (!replay) {
        return null
    }
    const original = settings.revolutionWireTolerances?.get(face.bounds[0].edges)
    const context = buildRevolutionWirePcurveContext(face, surface, withLackingPcurveTolerances(settings, original), replay)
    if (!context || !isClosedInParameterPlane(context.chainsBySource.map((chain) => chain.samples))) {
        return null
    }
    const fixed = RevolutionWireTolerance.fixWire(context, context.wireSettings)
    const allocated = allocateRevolutionWire(
        { ...face, bounds: [{ ...face.bounds[0], edges: fixed.edges }] },
        context.workingSurface,
        fixed.chains,
        { ...settings, lengthUnitScale: 1 },
        context.scale
    )
    return allocated && { context, edges: fixed.edges, allocated }
}

/**
 * Tests whether a wire returns to its start without a turn around the axis.
 * @param {{uv: number[]}[][]} chains Samples of all edges in the direction of the wire.
 * @returns {boolean} Whether the sum of the edge displacements is closer to zero than to a turn.
 */
function isClosedInParameterPlane(chains) {
    const turn = chains.reduce((sum, samples) => sum + samples.at(-1).uv[0] - samples[0].uv[0], 0)
    return Math.abs(turn) < TAU / 2
}

/**
 * Reads the period of a closed meridian. A trimmed curve is open, although its supporting curve can be periodic.
 * @param {object} basisCurve Meridian in working units.
 * @returns {number|null} Parameter period, or null for an open meridian.
 */
function closedMeridianPeriod(basisCurve) {
    const domain = basisCurve?.domain
    if (basisCurve?.type === 'circle') {
        return !domain || Math.abs(domain[1] - domain[0] - TAU) <= 1e-9 ? TAU : null
    }
    return basisCurve?.periodic === true && domain ? domain[1] - domain[0] : null
}

/**
 * Moves the allocated nodes and classifier samples of a wire by whole periods.
 * @param {object} allocated Allocated wire that this frontier owns.
 * @param {number[]} shift Translation in U and V.
 * @returns {void}
 */
function translateWire(allocated, shift) {
    if (shift.every((value) => value === 0)) {
        return
    }
    const move = (sample) => ({ ...sample, uv: sample.uv.map((value, axis) => value + shift[axis]) })
    allocated.frontier = allocated.frontier.map(move)
    allocated.classifierSamples = allocated.classifierSamples.map(move)
}

/**
 * Directs the links of a wire so that the area that it encloses lies on their left.
 * @param {object} allocated Allocated wire.
 * @param {boolean} positive Whether the links already run in this direction.
 * @returns {object} Frontier for the combination with the other wires.
 */
function orientWire(allocated, positive) {
    return {
        frontierLoop: allocated.frontier,
        constraintEdges: allocated.constraintEdges,
        boundaryConstraintEdges: positive
            ? allocated.boundaryConstraintEdges
            : allocated.boundaryConstraintEdges.map(([start, end]) => [end, start]),
        edgePolygons: allocated.edgePolygons,
        edgeParameters: []
    }
}

/**
 * Meshes a revolution face whose material lies between an outer wire and its holes.
 * @param {object} face Transferred face with at least two wires.
 * @param {object} surface Surface of revolution.
 * @param {object} settings Occurrence meshing settings.
 * @returns {object|null} Revolution mesh, or null when a wire cannot be allocated.
 */
export function sampleRevolutionMultiwireFrontier(face, surface, settings) {
    const wire = buildRevolutionMultiwireFrontier(face, surface, settings)
    return wire && meshRevolutionFrontier(face, settings, wire)
}

/**
 * Preserves the transferred revolution parameterization after analytic geometry recognition.
 * Subdivide the boundary parameters and apply deflection control to the original
 * surface of revolution, even when the evaluator recognizes its geometry as a cone.
 * @param {object} face Transferred face.
 * @param {object} surface Recognized analytic surface with revolution provenance.
 * @param {object} settings Occurrence meshing settings.
 * @param {object} replay Shared polygons of the wire in allocation order. Only a meridian without a pcurve repair reads their links.
 * @returns {object|null} Revolution mesh, an empty complete one for a ring around the axis, or null for unavailable provenance.
 */
export function sampleRevolutionTrimFrontier(face, surface, settings, replay) {
    const original = settings.revolutionWireTolerances?.get(face.bounds[0].edges)
    const wireInput = withLackingPcurveTolerances(settings, original)
    const context = buildRevolutionWirePcurveContext(face, surface, wireInput, replay)
    if (!context) {
        return null
    }
    const { scale, workingSurface, edges, sourceIndexes, wireSettings } = context
    let healed = context.healed
    let frontier = replay.frontierLoop.map((sample) => ({ position: sample.position.map((value) => value * scale), uv: null }))
    if (!['line', 'circle', 'bspline_curve'].includes(workingSurface.basisCurve.type)) {
        for (let allocationIndex = 0; allocationIndex < healed.length; allocationIndex += 1) {
            const chain = healed[allocationIndex]
            const samples = chain.samples
            replay.edgePolygons[allocationIndex].forEach((node, index) => {
                frontier[node].uv ??= samples[index].uv.slice()
            })
        }
    }
    let boundaryConstraintEdges = replay.boundaryConstraintEdges
    let allocationConstraintEdges = replay.constraintEdges
    let allocationSourceIndexes = sourceIndexes
    let allocationEdges = edges
    let computedClassification = null
    // Topology repair orientation and shape traversal wire ordering precede mesh repair
    // for every revolution basis, including lines recognized geometrically as cones.
    if (['line', 'circle', 'bspline_curve'].includes(workingSurface.basisCurve.type)) {
        const fixed = RevolutionWireTolerance.fixWire(context, wireSettings)
        // The repair closed a wire that ends at the axis. A ring around the axis still encloses no area, and no other sampler for a
        // single wire can change that.
        if (!isClosedInParameterPlane(fixed.chains)) {
            return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
        }
        allocationEdges = fixed.edges
        const allocationFace = { ...face, bounds: [{ ...face.bounds[0], edges: fixed.edges }] }
        const allocated = allocateRevolutionWire(
            allocationFace,
            workingSurface,
            fixed.chains,
            { ...settings, lengthUnitScale: 1 },
            scale
        )
        if (!allocated) {
            if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM) {
                console.error('TRACE_REVOLUTION_UNAVAILABLE', JSON.stringify({ faceId: face.id, stage: 'allocation' }))
            }
            return null
        }
        frontier = allocated.frontier
        healed = allocated.healed
        boundaryConstraintEdges = allocated.boundaryConstraintEdges
        allocationConstraintEdges = allocated.constraintEdges
        allocationSourceIndexes = allocated.sourceIndexes
        computedClassification = {
            boundarySamples: allocated.classifierSamples,
            classify: createMeshClassifier(
                [allocated.classifierSamples.map((sample) => sample.uv)],
                allocated.tolerances,
                allocated.range.rangeU,
                allocated.range.rangeV
            )
        }
    }
    // The source replay may have used another periodic projection branch to
    // discover its vertex identities. Classify material only after the retained
    // the stored pcurves have established the actual parameter-space frontier.
    orientFrontierMaterialToLeft(frontier, boundaryConstraintEdges)
    const polygonOrder = orderedFrontierNodes(boundaryConstraintEdges)
    // The mesher also processes open wires. Their sampled pcurves still define a
    // classifier, while mesh generation retains the open directed constraint links.
    if (polygonOrder.length !== frontier.length && !computedClassification) {
        if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM) {
            console.error(
                'TRACE_REVOLUTION_UNAVAILABLE',
                JSON.stringify({
                    faceId: face.id,
                    stage: 'frontier_cycle',
                    frontier: frontier.length,
                    ordered: polygonOrder.length,
                    boundaryConstraintEdges
                })
            )
        }
        return null
    }
    const classifier = polygonOrder.map((node) => frontier[node])
    const classifierSamples = computedClassification?.boundarySamples ?? classifier
    return meshRevolutionFrontier(face, settings, {
        scale,
        workingSurface,
        wireSettings,
        edges: allocationEdges,
        frontier,
        constraintEdges: allocationConstraintEdges,
        boundaryConstraintEdges,
        classifierSamples,
        innerBoundaryUvs: [],
        rangeSamples: classifierSamples,
        classify: computedClassification?.classify ?? null,
        trace: { healed, sourceIndexes: allocationSourceIndexes, replay, classifier }
    })
}

/**
 * Inserts range nodes and deflection control nodes into an allocated revolution frontier.
 * @param {object} face Transferred face.
 * @param {object} settings Occurrence meshing settings.
 * @param {{scale: number, workingSurface: object, wireSettings: object, edges: object[], frontier: object[], constraintEdges: number[][],
 *     boundaryConstraintEdges: number[][], classifierSamples: object[], innerBoundaryUvs: number[][][], rangeSamples: object[],
 *     classify: (function(number[]): number)|null, trace?: object}} wire Allocated nodes, their directed links, the outer
 *     classifier wire, the hole classifier wires and the samples of all wires in the order of the range splitter.
 * @returns {object|null} Revolution mesh, or null when the frontier cannot be triangulated.
 */
function meshRevolutionFrontier(face, settings, wire) {
    const { scale, workingSurface, wireSettings, edges, frontier, boundaryConstraintEdges, classifierSamples, classify, trace } = wire
    const boundaryUvs = frontier.map((sample) => sample.uv)
    // Mesh generation registers links in curve-parameter order, but link insertion
    // reverses a REVERSED edge's endpoints to keep its material-side direction.
    const boundaryPairByUndirectedKey = new Map(boundaryConstraintEdges.map((pair) => [undirectedLinkKey(pair), pair]))
    const storedConstraintEdges = wire.constraintEdges.map((pair) => boundaryPairByUndirectedKey.get(undirectedLinkKey(pair)))
    if (storedConstraintEdges.some((pair) => !pair)) {
        return null
    }
    const workingSettings = {
        ...settings,
        lengthUnitScale: 1,
        // Face deflection calculation includes the tolerances
        // raised by wire repair's inserted degenerate-edge repair.
        linearDeflection:
            Math.max(
                settings.faceChordTolerance ?? settings.linearDeflection,
                ...edges.flatMap((edge) =>
                    [edge.startVertexId, edge.endVertexId].map((id) => 2 * (wireSettings.vertexToleranceById.get(id) ?? 0))
                )
            ) * scale,
        minimumCurveLength: settings.minimumCurveLength * scale,
        supportTransform: null,
        workingSurfaceTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    }
    const classifierUvs = classifierSamples.map((sample) => sample.uv)
    const interior = BoundaryRangeSplitter.collectInteriorUvs(workingSurface, workingSettings, wire.rangeSamples, {
        includeOutside: Boolean(classify)
    })
    let triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(
        workingSurface,
        boundaryUvs,
        interior ?? [],
        workingSettings,
        {
            targetInteriorCount: Infinity,
            collectDiagnostics: Boolean(
                globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM || globalThis.process?.env?.DEBUG_CONTROL_REPLAY_UV
            ),
            debugPreControlSnapshots: Boolean(globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM),
            debugControlReplayOutcomes: Boolean(globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM),
            maxIterations: 11,
            allowPartial: true,
            // Deflection-controlled Delaunay refinement keeps its edge map across all eleven passes
            // and visits the live active triangle set packed map before Delaunay vertex insertion.
            triangulationMode: 'bowyer_watson',
            // Retriangulation around inserted vertices processes the initial frontier
            // before auxiliary element removal and free link removal. Even when
            // no diagonal changes, that pass determines the recycled-link order.
            initialPreControlReplayFrontierAdjust: true,
            preserveReplayTriangleOrder: true,
            persistProcessedEdgesAcrossIterations: true,
            // Mesh generation retains the original frontier bindings even when
            // an open tail has no live triangles. Compacting them here would
            // apply their 3D curve overrides to newly inserted surface nodes.
            preControlCleanupAtEnd: false,
            controlCleanupAtEnd: false,
            supportTransform: workingSettings.workingSurfaceTransform,
            constraintMode: 'replay',
            constraintEdges: storedConstraintEdges,
            constraintBoundaryEdges: boundaryConstraintEdges,
            domainBoundaryUvs: classifierUvs,
            domainInnerBoundaryUvs: wire.innerBoundaryUvs,
            ...(classify
                ? {
                      /**
                       * Computes domain contains UV for revolution trim frontier.
                       * @param {unknown} uv Point in the support surface’s UV parameter space.
                       * @returns {boolean} Whether the operation succeeds.
                       */
                      domainContainsUv: (uv) => classify(uv) === 0
                  }
                : {}),
            // Node insertion omits each terminal curve point when
            // measuring classifier bounds, including on an open frontier.
            rangeScaleSourceUvs: wire.rangeSamples.map((sample) => sample.uv),
            boundaryNodePositions: frontier.map((sample) => sample.position)
        }
    )
    if (trace && globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM) {
        console.error(
            JSON.stringify({
                faceId: face.id,
                edgeIds: trace.sourceIndexes.map((index) => edges[index].id),
                edgeParameters: trace.replay.edgeParameters,
                edgePolygons: trace.replay.edgePolygons,
                boundaryUvs,
                boundaryPositions: frontier.map((sample) => sample.position),
                constraintEdges: storedConstraintEdges,
                constraintBoundaryEdges: boundaryConstraintEdges,
                workingSurface,
                classifier: trace.classifier.map((sample) => sample.uv),
                interior,
                refined: triangulation?.interiorUvs,
                decisions: triangulation?.controlNodeDecisions,
                preControlUvs: triangulation?.preControlPositions,
                preControlIndices: triangulation?.preControlIndices,
                rangeScale: triangulation?.rangeScale,
                preControlTriangleOrders: triangulation?.preControlTriangleOrders,
                preControlFrontierUvs: triangulation?.preControlFrontierPositions,
                preControlFrontierIndices: triangulation?.preControlFrontierIndices,
                preControlFrontierTriangleOrders: triangulation?.preControlFrontierTriangleOrders,
                preControlReplay: triangulation?.preControlReplay,
                controlIterations: triangulation?.controlIterationTriangulations,
                workingSettings: {
                    linearDeflection: workingSettings.linearDeflection,
                    lengthUnitScale: workingSettings.lengthUnitScale,
                    workingSurfaceTransform: workingSettings.workingSurfaceTransform
                },
                chains: trace.healed.map((chain) => ({
                    sourceIndex: chain.sourceIndex,
                    pcurve: chain.samples[0]?.pcurve,
                    parameters: chain.samples.map((sample) => sample.parameter),
                    uvs: chain.samples.map((sample) => sample.uv)
                }))
            })
        )
    }
    if (!triangulation) {
        return null
    }
    // Mesh generation keeps frontier bindings, then binds interior nodes as triangles visit them.
    const committed = collectTriangulationNodes(
        triangulation.indices,
        frontier.map((_, index) => index)
    )
    triangulation = {
        ...triangulation,
        positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
        nodeEvaluationUvs: triangulation.nodeEvaluationUvs?.length
            ? committed.sourceIndices.map((index) => triangulation.nodeEvaluationUvs[index])
            : undefined,
        indices: committed.indices
    }
    const sample = AnalyticBandPolygon.buildAnalyticSurfacePolygonSample(face, workingSurface, frontier, triangulation)
    // Face serializer reverses the parameter-space triangulation once for a reversed
    // face. A collapsed 3D triangle must not choose its own orientation from
    // a near-zero cross product at a degenerate edge.
    sample.indices = triangulation.indices.flatMap((index, offset, indices) =>
        offset % 3 === 0
            ? face.sameSense === false
                ? [index, indices[offset + 2], indices[offset + 1]]
                : indices.slice(offset, offset + 3)
            : []
    )
    // Mesh generation retains every registered UV frontier identity, including
    // coincident XYZ nodes on opposite sides of a degenerate pcurve.
    sample.preserveVertices = true
    sample.retainedBoundaryVertexCount = frontier.length
    sample.workingUnitPositions = sample.positions.map((position) => position.slice())
    sample.positions = sample.positions.map((position) => position.map((value) => value / scale))
    return sample
}

/**
 * Identifies one mesh link independently of its material orientation.
 * @param {[number, number]} endpoints Node indices at the two ends of the link.
 * @returns {string} Key formed from the two node indices in ascending order.
 */
function undirectedLinkKey([first, last]) {
    return first < last ? `${first},${last}` : `${last},${first}`
}

/**
 * Walks the material boundary independently of curve-storage node allocation.
 * @param {unknown[]} links Links used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function orderedFrontierNodes(links) {
    if (!links.length) {
        return []
    }
    const next = new Map(links)
    const order = []
    let node = links[0][0]
    while (!order.includes(node) && next.has(node)) {
        order.push(node)
        node = next.get(node)
    }
    return node === order[0] ? order : []
}

/**
 * Samples a cylinder or cone whose wires go around the axis without a stored seam.
 *
 * Missing seam repair and shell assembly insert the seam while retaining the physical
 * pcurve coefficients and curve polygons. Reconstructing the seam-opened polygon from XYZ would change
 * ULP-level Delaunay ties and discard mesh repair's endpoint ownership.
 *
 * @param {object} face Face descriptor with two or more bounds.
 * @param {object} surface Cylinder or cone descriptor.
 * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Frontier sample, or an empty sample without such wires.
 */
export function sampleFullRailPeriodicCompoundClassifier(face, surface, settings) {
    return surface?.type === 'cylinder'
        ? PeriodicRuledFrontier.samplePeriodicCylinderWireFrontier(face, surface, settings)
        : PeriodicRuledFrontier.samplePeriodicConicalWireFrontier(face, surface, settings)
}
