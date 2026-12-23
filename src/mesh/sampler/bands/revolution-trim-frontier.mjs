import { BoundaryRangeSplitter } from './boundary-params-range-splitter.mjs'
import { RevolutionWireTolerance } from '../ruled-surfaces/revolution-owner-tolerance.mjs'
import { AnalyticBandPolygon } from './analytic-band-polygon-utils.mjs'
import { collectTriangulationNodes } from '../triangulation/triangulation-commit.mjs'
import { buildRevolutionWirePcurveContext } from './revolution-wire-pcurve-context.mjs'
import { orientFrontierMaterialToLeft } from '../triangulation/frontier-material-orientation.mjs'
import { allocateRevolutionWire } from '../ruled-surfaces/revolution-wire-allocation.mjs'
import { createMeshClassifier } from '../triangulation/mesh-classifier.mjs'
import { withLackingPcurveTolerances } from '../pcurves/lacking-pcurve-tolerances.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../bspline/refinement/orchestrator.mjs'
import { buildRevolutionMultiwireFrontier } from './revolution-multiwire-frontier.mjs'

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
 * @param {object} replay Boundary allocation and directed frontier links.
 * @returns {object|null} Revolution mesh, or unavailable provenance.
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
