import { PlanarMesher } from '../../planar-mesher.mjs'
import { PlanarGeometry, createPlanarNodeRegistry } from '../geometry-utils.mjs'
import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-transfer.mjs'
import { transferPolyloopLine } from '../../../../brep/curves/line-segments.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { PlanarAnalyticWire } from './analytic-wire.mjs'
import { wireArea } from './wire-area.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../bspline/refinement/scaled-constrained-triangulation.mjs'
import { DegenerateMeshingEdge } from '../../wires/shape-tolerances.mjs'
import { CircularBoundGeometry } from '../../geometry/working-point.mjs'
import { resolveFaceWireOrientations } from '../../../../brep/topology/faces/face-bounds.mjs'

// Loading this dependency preserves initialization of the B-spline pcurve samplers.

/** Triangulates planar boundary loops with retained pcurve constraints. */
export class PlanarLoopTriangulation {
    /**
     * Triangulates one planar outer loop plus one or more inner loops by bridging holes before ear clipping.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Outer loop with counter-clockwise winding.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Inner loops with clockwise winding.
     * @param {{preserveNearEdgeIntersections?: boolean}} [options] Hole-bridge emission options.
     * @returns {{positions: number[][], indices: number[]}} Deduplicated planar vertices and triangle indices.
     * @internal
     */
    static triangulateFaceLoops(outerLoop, innerLoops, options = {}) {
        const mergedLoopResult = PlanarLoopTriangulation.#mergeLoopsPreservingTouchingHoles(outerLoop, innerLoops, {
            preserveNearEdgeIntersections: options.preserveNearEdgeIntersections ?? false
        })
        const mergedLoop = mergedLoopResult.loop
        if (mergedLoop.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const triangulation = PlanarMesher.triangulate(mergedLoop.map((sample) => [sample.uv[0], sample.uv[1], 0])).indices
        if (triangulation.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const positions = []
        const vertexLookup = new Map()

        /**
         * Resolves a stable vertex index for one bridged planar-loop sample.
         *
         * @param {{position: number[], uv: number[]}} sample Bridged loop sample.
         * @returns {number} Deduplicated vertex index.
         */
        function resolveVertexIndex(sample) {
            const outputSample = PlanarGeometry.resolveBridgeOutputSample(sample)
            const key = `${PlanarGeometry.roundedCoordinate(outputSample.uv[0])},${PlanarGeometry.roundedCoordinate(outputSample.uv[1])}`
            if (vertexLookup.has(key)) {
                return vertexLookup.get(key)
            }

            const index = positions.length
            positions.push(outputSample.position)
            vertexLookup.set(key, index)
            return index
        }

        const mergedIndices = mergedLoop.map((sample) => resolveVertexIndex(sample))
        const indices = []
        for (let index = 0; index < triangulation.length; index += 3) {
            const first = mergedIndices[triangulation[index]]
            const second = mergedIndices[triangulation[index + 1]]
            const third = mergedIndices[triangulation[index + 2]]
            if (first === second || second === third || third === first) {
                continue
            }
            indices.push(first, second, third)
        }

        return {
            positions,
            indices,
            touchingLoopCount: mergedLoopResult.touchingLoopCount
        }
    }

    /**
     * Merges touching inner loops as boundary pinches before falling back to bridge insertion.
     *
     * Classifier wires may keep a circular hole tangent point both on the inner wire and on the
     * outer line. That domain is topologically a pinched boundary, not a separated hole that needs an
     * artificial bridge. Splicing loops with exactly one shared UV keeps the tangent vertex and
     * lets the existing output deduplication export a single mesh node at the shared point.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Outer boundary loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Inner void loops.
     * @param {{preserveNearEdgeIntersections?: boolean}} options Hole-bridge emission options.
     * @returns {{loop: {position: number[], uv: number[]}[], touchingLoopCount: number}} Merged loop and touching-loop count.
     * @private
     */
    static #mergeLoopsPreservingTouchingHoles(outerLoop, innerLoops, options) {
        let mergedLoop = outerLoop.slice()
        const separatedLoops = []
        let touchingLoopCount = 0

        for (const innerLoop of innerLoops) {
            const sharedVertex = PlanarLoopTriangulation.#findSingleSharedLoopVertex(mergedLoop, innerLoop)
            if (!sharedVertex) {
                separatedLoops.push(innerLoop)
                continue
            }

            mergedLoop = PlanarLoopTriangulation.#spliceTouchingLoop(mergedLoop, innerLoop, sharedVertex)
            touchingLoopCount += 1
        }

        if (separatedLoops.length === 0) {
            return {
                loop: mergedLoop,
                touchingLoopCount
            }
        }

        const bridgedLoop = PlanarGeometry.mergeLoops(mergedLoop, separatedLoops, options)
        return {
            loop: bridgedLoop,
            touchingLoopCount
        }
    }

    /**
     * Finds a single shared UV vertex between two planar loops.
     *
     * @param {{uv: number[]}[]} outerLoop Current outer/merged loop.
     * @param {{uv: number[]}[]} innerLoop Candidate touching loop.
     * @returns {{outerIndex: number, innerIndex: number}|null} Shared vertex indexes, or `null` when not uniquely shared.
     * @private
     */
    static #findSingleSharedLoopVertex(outerLoop, innerLoop) {
        const outerEntriesByKey = new Map()
        for (let index = 0; index < outerLoop.length; index += 1) {
            const key = PlanarLoopTriangulation.#uvKey(outerLoop[index].uv)
            const entries = outerEntriesByKey.get(key) ?? []
            entries.push(index)
            outerEntriesByKey.set(key, entries)
        }

        const matches = []
        for (let index = 0; index < innerLoop.length; index += 1) {
            const outerEntries = outerEntriesByKey.get(PlanarLoopTriangulation.#uvKey(innerLoop[index].uv)) ?? []
            for (const outerIndex of outerEntries) {
                matches.push({
                    outerIndex,
                    innerIndex: index
                })
            }
        }

        return matches.length === 1 ? matches[0] : null
    }

    /**
     * Splices one inner loop into the outer loop at a shared tangent vertex.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Current outer/merged loop.
     * @param {{position: number[], uv: number[]}[]} innerLoop Touching inner loop.
     * @param {{outerIndex: number, innerIndex: number}} sharedVertex Shared vertex indexes.
     * @returns {{position: number[], uv: number[]}[]} Pinched single-loop boundary.
     * @private
     */
    static #spliceTouchingLoop(outerLoop, innerLoop, sharedVertex) {
        const rotatedInnerLoop = [...innerLoop.slice(sharedVertex.innerIndex), ...innerLoop.slice(0, sharedVertex.innerIndex)]
        const sharedLoopEnd = {
            ...rotatedInnerLoop[0],
            position: rotatedInnerLoop[0].position.slice(),
            uv: rotatedInnerLoop[0].uv.slice()
        }

        return [
            ...outerLoop.slice(0, sharedVertex.outerIndex + 1),
            ...rotatedInnerLoop.slice(1),
            sharedLoopEnd,
            ...outerLoop.slice(sharedVertex.outerIndex + 1)
        ]
    }

    /**
     * Builds a rounded UV key for planar topology matching.
     *
     * @param {number[]} uv UV coordinate.
     * @returns {string} Stable UV key.
     * @private
     */
    static #uvKey(uv) {
        return `${PlanarGeometry.roundedCoordinate(uv[0])},${PlanarGeometry.roundedCoordinate(uv[1])}`
    }
}

/**
 * Applies polygon loop transfer's linear pcurves in working units.
 * Projecting vertex differences is not equivalent to plane coordinate recovery:
 * the projector applies the frame matrix to each point, then adds the transformed origin.
 * The pcurve is evaluated at the first owner's stored 3D line length before
 * Mesh repair copies endpoint UVs between neighboring curves.
 * @param {object} face Source face with first-owner POLY_LOOP bindings.
 * @param {object} surface Plane descriptor in source units.
 * @param {object} settings Unit and occurrence context.
 * @returns {{samples: object[], surface: object, settings: object}|null} Working wire, or unavailable topology.
 */
export function samplePolyloopPcurves(face, surface, settings) {
    const bound = face.bounds[0]
    const edges = bound.edges
    if (!edges.every((edge) => edge.sourceCurveType === 'POLY_LOOP' && edge.polylineCurveOrigin && edge.polylineCurveEnd)) {
        return null
    }
    const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
    const workingSurface = { ...surface, origin: surface.origin.map((coordinate) => coordinate * scale) }
    const curveChains = edges.map((edge, sourceIndex) => {
        const line = transferPolyloopLine(edge, surface, scale)
        if (!line) {
            return null
        }
        return {
            sourceIndex,
            reversed: line.reversed,
            samples: [
                { position: line.reversed ? edge.end : edge.start, uv: line.pcurve.evaluateUv(line.range[0]) },
                { position: line.reversed ? edge.start : edge.end, uv: line.pcurve.evaluateUv(line.range[1]) }
            ]
        }
    })
    if (curveChains.some((chain) => !chain)) {
        return null
    }
    // Shape traversal applies wire order check to the forward face before mesh repair
    // joins the pcurves. Even a connected POLY_LOOP can rotate here: a chord's
    // projected length differs from its 3D length on a noncoplanar polygon.
    const wireReversed = PlanarWireReversal.resolveWireReversal(face, bound)
    const faceChains = curveChains.map((chain) => ({
        ...chain,
        reversed: curveChains[chain.sourceIndex].reversed !== wireReversed,
        samples: curveChains[chain.sourceIndex].reversed !== wireReversed ? chain.samples.slice().reverse() : chain.samples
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
    const healed = EdgeSampleChainUtils.healOrderedWire(wireEdgeOrder.map(({ sourceIndex }) => curveChains[sourceIndex]))
    const chains = []
    for (const chain of healed) {
        chains[chain.sourceIndex] = curveChains[chain.sourceIndex].reversed ? chain.samples.slice().reverse() : chain.samples
    }
    const healedBySource = new Map(healed.map((chain) => [chain.sourceIndex, chain.samples]))
    const samples = wireEdgeOrder.flatMap(({ sourceIndex, reversed }) => {
        const chain = healedBySource.get(sourceIndex)
        return (reversed ? chain.slice().reverse() : chain).slice(0, -1)
    })
    Object.defineProperty(samples, 'edgeSampleChains', { value: chains })
    Object.defineProperty(samples, 'wireEdgeOrder', { value: wireEdgeOrder })
    const transform = settings.workingSurfaceTransform ?? scaleTranslation(settings.supportTransform, scale)
    // A split child can traverse the retained line opposite to its source occurrence.
    // Mesh repair records the resulting order on this face's discrete edge chains.
    const hasReversedChild = edges.some((edge, index) => (edge.polylineCurveForward === false) !== curveChains[index].reversed)
    const orientedFace = hasReversedChild
        ? {
              ...face,
              bounds: [
                  {
                      ...bound,
                      edges: edges.map((edge, index) => ({ ...edge, polylineCurveForward: !curveChains[index].reversed }))
                  },
                  ...face.bounds.slice(1)
              ]
          }
        : null
    return {
        ...(orientedFace ? { face: orientedFace } : {}),
        samples,
        analyticEdges: curveChains.map((chain) => ({
            pcurve: {
                type: 'line',
                /**
                 * Returns the retained endpoints used by signed wire area.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    return chain.samples[parameter === 0 ? 0 : 1].uv.slice()
                }
            },
            first: 0,
            last: 1,
            reversed: curveChains[chain.sourceIndex].reversed
        })),
        surface: workingSurface,
        settings: { ...settings, lengthUnitScale: 1, supportTransform: transform, workingSurfaceTransform: transform }
    }
}

/**
 * Converts an occurrence's source-unit translation into working units.
 * @param {unknown[]} transform Transform used by the operation.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {unknown} Value produced by the current operation.
 */
function scaleTranslation(transform, scale) {
    if (!Array.isArray(transform)) {
        return transform
    }
    return transform.map((row, index) => (index < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()))
}

/**
 * Returns the oriented pcurves of one single-wire forward meshing face.
 * Wire point collection walks their retained 2D points in occurrence order.
 * @param {object} face Face and its single transferred bound.
 * @param {object} surface Planar support in document units.
 * @param {object} settings Occurrence and shared edge discretization settings.
 * @returns {object|null} Sampled working wire, or null when the curves could not be reconstructed.
 */
export function sampleSingleLoopPlanarWire(face, surface, settings) {
    let analyticWire = samplePolyloopPcurves(face, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(face, surface, settings)
    if (analyticWire && wireArea({ ...analyticWire, face }) < 0) {
        // Wire orientation correction tests the single wire on a forward face
        // with outer boundary test/signed wire area and reverses a negative area.
        // Preserve the repaired wire orientation through per-curve allocation.
        const bound = face.bounds[0]
        const workingFace = { ...face, bounds: [PlanarWireReversal.reverseWireOrientation(bound)] }
        const oriented =
            samplePolyloopPcurves(workingFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(workingFace, surface, settings)
        // Mesh generation registers each physical edge in increasing curve-parameter order.
        // Keep the per-edge directions sampled on the repaired wire after wire orientation correction.
        analyticWire = oriented && { ...oriented, face: oriented.face ?? workingFace }
    }
    return analyticWire
}

/**
 * Allocates planar boundary nodes in the per-curve parameter order.
 * Classifier traversal determines frontier orientation independently of allocation.
 * Mesh vertex index reuses the nearest coincident UV and retains its first 3D location.
 * @param {object} face Forward-meshed source face.
 * @param {object[]} samples Classifier samples carrying full per-edge sample chains.
 * @param {object} [options={}] Shared face node allocation and material orientation.
 * @returns {{samples: object[], links: number[][], replaySquaredTolerance: number}|null} Allocated wire or unavailable metadata.
 */
function allocatePlanarWire(face, samples, options = {}) {
    const bound = face.bounds[0]
    const edges = bound.edges
    const chains = samples.edgeSampleChains
    if (!Array.isArray(chains) || chains.length !== edges.length || chains.some((chain) => chain.length < 2)) {
        return null
    }
    const sourceIndexes = edges.map((unused, index) => index)
    if (PlanarWireReversal.resolveWireReversal(face, bound)) {
        sourceIndexes.reverse()
    }
    const edgeOrder = samples.wireEdgeOrder ?? sourceIndexes.map((sourceIndex) => ({ sourceIndex }))
    const allocated = options.context?.samples ?? []
    const links = []
    const registry = options.context?.registry ?? createPlanarNodeRegistry(options.rangeScale, options.settings)
    if (samples.physicalEdgeChains) {
        for (const piece of samples.physicalEdgeChains) {
            const nodes = piece.samples.map((sample) => {
                const node = registry.register(sample.uv)
                if (node === allocated.length) {
                    allocated.push(sample)
                }
                return node
            })
            for (let index = 1; index < nodes.length; index += 1) {
                if (nodes[index - 1] !== nodes[index]) {
                    links.push(piece.reversed ? [nodes[index], nodes[index - 1]] : [nodes[index - 1], nodes[index]])
                }
            }
        }
        return { samples: allocated, links, replaySquaredTolerance: registry.replaySquaredTolerance }
    }
    const materialSign = (PlanarGeometry.signedArea2D(samples.map((sample) => sample.uv)) >= 0 ? 1 : -1) * (options.materialOrientation ?? 1)
    for (const entry of edgeOrder) {
        const sourceIndex = entry.sourceIndex
        const edge = edges[sourceIndex]
        const topologicalChain = chains[sourceIndex]
        const reversed = (edge.polylineCurveForward ?? edge.curveMatchesEdgeOrientation) === false
        const curveChain = reversed ? topologicalChain.slice().reverse() : topologicalChain
        const splitRanges = samples.edgeSplitSampleRanges?.[sourceIndex]
        const pieces = splitRanges?.length > 1 ? splitRanges.map(([first, last]) => curveChain.slice(first, last + 1)) : [curveChain]
        // Forward-face reversal reverses the replacement edge order, not each
        // replacement's increasing-parameter allocation (shape traversal/edge record).
        if (PlanarWireReversal.resolveWireReversal(face, bound)) {
            pieces.reverse()
        }
        for (const piece of pieces) {
            const nodes = []
            for (const sample of piece) {
                const node = registry.register(sample.uv)
                if (node === allocated.length) {
                    allocated.push(sample)
                }
                nodes.push(node)
            }
            const forward = typeof entry.reversed === 'boolean' ? !entry.reversed : materialSign > 0 !== reversed
            for (let index = 1; index < nodes.length; index += 1) {
                if (nodes[index - 1] === nodes[index]) {
                    continue
                }
                links.push(forward ? [nodes[index - 1], nodes[index]] : [nodes[index], nodes[index - 1]])
            }
        }
    }
    return { samples: allocated, links, replaySquaredTolerance: registry.replaySquaredTolerance }
}

/**
 * Applies planar range scaling, boundary allocation, Watson insertion and frontier repair.
 * @param {object} face Source face.
 * @param {object} surface Plane descriptor.
 * @param {object[]} loopSamples Classifier samples.
 * @param {object} settings Occurrence meshing settings.
 * @param {object|null} [workingWire=null] Already sampled analytic pcurves in working units.
 * @returns {{positions: number[][], indices: number[]}} Boundary-only triangulation.
 */
export function triangulatePlanarWire(face, surface, loopSamples, settings, workingWire = null) {
    const traceWire = String(globalThis.process?.env?.TRACE_CAD_PLANAR_WIRE_FACE ?? '')
        .split(',')
        .includes(String(face.id))
    const polyloop = workingWire ?? samplePolyloopPcurves(face, surface, settings)
    const classifierSamples = polyloop?.samples ?? loopSamples
    const workingSettings = polyloop?.settings ?? settings
    const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(
        polyloop?.surface ?? surface,
        classifierSamples.map((sample) => sample.uv),
        workingSettings
    )
    const allocated = allocatePlanarWire(polyloop?.face ?? face, classifierSamples, { rangeScale, settings: workingSettings })
    if (rangeScale && allocated) {
        rangeScale.replaySquaredTolerance = allocated.replaySquaredTolerance
    }
    const materialLoop = allocated?.samples ?? PlanarGeometry.orientLoopSamples(classifierSamples, 1)
    const boundary = materialLoop.map((sample) => sample.uv)
    const links = allocated?.links ?? boundary.map((unused, index) => [index, (index + 1) % boundary.length])
    if (traceWire) {
        console.error('TRACE_PLANAR_WIRE_INPUT', JSON.stringify({ faceId: face.id, boundary, links, rangeScale }))
    }
    const result = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], rangeScale, 'bowyer_watson', 'replay', {
        constraintEdges: links,
        constraintBoundaryEdges: links,
        applyReplayFrontierAdjust: true,
        preserveReplayTriangleOrder: true,
        debugBoundaryReplay: traceWire,
        retainReplayState: traceWire
    })
    if (traceWire) {
        console.error(
            'TRACE_PLANAR_WIRE',
            JSON.stringify({
                faceId: face.id,
                rangeScale,
                boundary,
                links,
                samples: materialLoop,
                triangles: result.indices,
                replay: result,
                classifierSamples,
                physicalChains: classifierSamples.physicalEdgeChains,
                supportTransform: workingSettings.supportTransform,
                workingSurfaceTransform: workingSettings.workingSurfaceTransform
            })
        )
    }
    return {
        positions: materialLoop.map((sample) => sample.position),
        indices: result.indices,
        replayComplete: allocated !== null
    }
}

/**
 * Triangulates a planar face with one wire from its retained edge pcurves.
 *
 * Meshing algorithm selection uses the same boundary-only Watson algorithm for every
 * planar wire. Face meshing skips a face whose wires mesh repair left crossing,
 * and face triangulation storage marks a face without triangles as failed.
 * Neither case has another triangulation to fall back on, so an unusable wire is empty here.
 *
 * @param {object} face Topological face with one bound.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Meshing settings and shared edge context.
 * @returns {{positions: number[][], normals: number[][], indices: number[], replayComplete?: boolean}} Face triangulation, or an empty sample.
 */
export function sampleSingleLoopFace(face, surface, settings) {
    const edges = face.bounds[0]?.edges ?? []
    if (edges.length && edges.every((edge) => DegenerateMeshingEdge.isDegeneratedEdge(edge, settings))) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    // Mesh repair can refine a two-edge wire after endpoint-only sampling.
    // Let its retained pcurve frontier establish whether it bounds material.
    const wire = sampleSingleLoopPlanarWire(face, surface, settings)
    if (!wire) {
        return PlanarGeometry.createEmptySample()
    }
    const { positions, indices } = triangulatePlanarWire(face, surface, null, settings, wire)
    if (indices.length === 0) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    const normal = CircularBoundGeometry.orientedSurfaceNormal(surface, face.sameSense)
    return PlanarGeometry.orientSampleWinding(
        { positions, normals: PlanarGeometry.createRepeatedNormals(positions.length, normal), indices, preserveUnusedVertices: true },
        normal
    )
}

/**
 * Applies meshing's outer-first planar wire allocation and constrained Watson mesh.
 * Outer wire selection selects the first nonnegative sampled pcurve area,
 * defaulting to the last wire. Bound labels do not determine wire order.
 * @param {object} face Source planar face with multiple wires.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Shared edge sampling and working-unit context.
 * @returns {object|null} Complete boundary mesh, or unavailable pcurve provenance.
 */
function samplePlanarMultiwireFace(face, surface, settings) {
    if (surface?.type !== 'plane' || face.bounds.length < 2) {
        return null
    }
    const traceWire = globalThis.process?.env?.TRACE_CAD_PLANAR_MULTIWIRE_FACE === String(face.id)
    const wires = face.bounds.map((bound) => {
        const wireFace = { ...face, bounds: [bound] }
        const wire = samplePolyloopPcurves(wireFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(wireFace, surface, settings)
        return wire && { ...wire, face: wire.face ?? wireFace }
    })
    if (wires.some((wire) => !wire)) {
        return null
    }
    // Topology repair first classifies every wire relative to the others. Choosing the
    // first positive area before that repair can select a reversed inner loop.
    const reversals = face.wireOrientationHealed
        ? wires.map(() => false)
        : resolveFaceWireOrientations(wires.map(buildStoredWireAdaptors))
    for (const [index, reverse] of reversals.entries()) {
        if (!reverse) {
            continue
        }
        const wire = wires[index]
        const bound = wire.face.bounds[0]
        const wireFace = { ...wire.face, bounds: [PlanarWireReversal.reverseWireOrientation(bound)] }
        const orientedWire =
            samplePolyloopPcurves(wireFace, surface, settings) ?? PlanarAnalyticWire.samplePlanarAnalyticWire(wireFace, surface, settings)
        if (!orientedWire) {
            return null
        }
        wires[index] = { ...orientedWire, face: orientedWire.face ?? wireFace }
    }
    const outerIndex = wires.findIndex((wire, index) => index === wires.length - 1 || wireArea(wire) >= 0)
    if (outerIndex > 0) {
        wires.unshift(...wires.splice(outerIndex, 1))
    }
    const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(
        wires[0].surface,
        // Node insertion excludes open inner wires from classifier and
        // range collection, while mesh generation still allocates their frontier.
        wires.filter((wire, index) => index === 0 || !wire.wireOpen).flatMap((wire) => wire.samples.map((sample) => sample.uv)),
        wires[0].settings
    )
    const context = { samples: [], registry: createPlanarNodeRegistry(rangeScale, wires[0].settings) }
    if (rangeScale) {
        rangeScale.replaySquaredTolerance = context.registry.replaySquaredTolerance
    }
    const links = []
    const registeredLinks = new Set()
    const fixedLinks = new Set()
    for (let index = 0; index < wires.length; index += 1) {
        const wire = wires[index]
        const allocated = allocatePlanarWire(wire.face, wire.samples, {
            context,
            materialOrientation: index === 0 ? 1 : -1
        })
        if (!allocated) {
            return null
        }
        // Mesh initialization fixes repeated links of inner wires.
        // They constrain triangulation without cutting a hole of zero area.
        for (const link of allocated.links) {
            const key = undirectedLinkKey(link)
            if (index > 0 && registeredLinks.has(key)) {
                fixedLinks.add(key)
            }
            registeredLinks.add(key)
        }
        links.push(...allocated.links)
    }
    const boundary = context.samples.map((sample) => sample.uv)
    if (boundary.length < 3) {
        return null
    }
    const result = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [], rangeScale, 'bowyer_watson', 'replay', {
        constraintEdges: links,
        constraintBoundaryEdges: links.filter((link) => !fixedLinks.has(undirectedLinkKey(link))),
        applyReplayFrontierAdjust: true,
        preserveReplayTriangleOrder: true,
        debugBoundaryReplay: traceWire,
        retainReplayState: traceWire
    })
    if (traceWire) {
        console.error(
            'TRACE_PLANAR_MULTIWIRE_FACE',
            JSON.stringify({
                faceId: face.id,
                boundary,
                samples: context.samples,
                links,
                rangeScale,
                indices: result.indices,
                replay: result,
                wires: wires.map((wire) => ({
                    open: wire.wireOpen,
                    surface: wire.surface,
                    scale: wire.settings.lengthUnitScale,
                    pcurves: wire.analyticEdges?.map(({ pcurve, first, last }) => ({
                        first,
                        last,
                        type: pcurve.type,
                        origin: pcurve.origin,
                        direction: pcurve.direction,
                        majorRadius: pcurve.majorRadius,
                        minorRadius: pcurve.minorRadius,
                        xAxis: pcurve.xAxis,
                        yAxis: pcurve.yAxis
                    })),
                    edges: wire.face.bounds[0].edges.map((edge) => ({ id: edge.id, start: edge.startVertexId, end: edge.endVertexId })),
                    order: wire.samples.wireEdgeOrder,
                    chains: wire.samples.edgeSampleChains?.map((chain) => [chain[0], chain.at(-1)])
                }))
            })
        )
    }
    // Triangle collection returns a null triangulation
    // for an empty element domain. Triangulation lookup then emits
    // no nodes or triangles; successful replay must not trigger a fallback mesh.
    if (result.indices.length === 0) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    const normal = CircularBoundGeometry.orientedSurfaceNormal(surface, face.sameSense)
    // Triangle collection exports the retained element directions.
    // Face serializer reverses them only for a reversed face; an area-vs-normal pass
    // would change valid surviving clockwise elements after frontier cleanup.
    const indices = result.indices.slice()
    if (face.sameSense === false) {
        for (let index = 0; index < indices.length; index += 3) {
            const second = indices[index + 1]
            indices[index + 1] = indices[index + 2]
            indices[index + 2] = second
        }
    }
    return {
        positions: context.samples.map((sample) => sample.position),
        normals: PlanarGeometry.createRepeatedNormals(context.samples.length, normal),
        indices,
        preserveWinding: true,
        // Mesh generation retains registered UV node identities even when two
        // different nodes export the same topological vertex's 3D point.
        preserveVertices: true,
        preserveUnusedVertices: true
    }
}

/**
 * Identifies a mesh link independently of its occurrence direction.
 * @param {[number, number]} endpoints Node indices at the two ends of the link.
 * @returns {string} Key formed from the two node indices in ascending order.
 */
function undirectedLinkKey([first, second]) {
    return first < second ? `${first}:${second}` : `${second}:${first}`
}

/**
 * Builds stored planar pcurve adaptors before mesh repair's sampled frontier is allocated.
 * @param {object} wire Wire with edge occurrences in traversal order with face, `orientationEdges`, `analyticEdges`.
 * @returns {unknown} Value produced by the current stored wire adaptors.
 */
function buildStoredWireAdaptors(wire) {
    const reverseWire = PlanarWireReversal.resolveWireReversal(wire.face, wire.face.bounds[0])
    const adaptors = (wire.orientationEdges ?? wire.analyticEdges).map(({ pcurve, first, last, reversed }) => ({
        curve: pcurve.pcurve ?? pcurve,
        curveType: pcurve.type,
        radius: pcurve.majorRadius,
        range: [first, last],
        reversed: reversed !== reverseWire,
        /**
         * Computes value2d for multiwire replay.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} UV coordinates at the requested curve parameter.
         */
        value2d: (parameter) => pcurve.evaluateUv(parameter)
    }))
    return reverseWire ? adaptors.reverse() : adaptors
}

/**
 * Triangulates a planar face with several wires.
 *
 * Mesh initialization registers every wire in one node set whatever curves
 * it contains, and face serializer exports nothing when that set cannot be triangulated. An unusable
 * wire therefore leaves the face empty instead of selecting another connectivity.
 *
 * @param {object} face Planar face with two or more bounds.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Shared edge sampling and meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Face triangulation, or an empty sample.
 */
export function samplePlanarFaceWithHoles(face, surface, settings) {
    return samplePlanarMultiwireFace(face, surface, settings) ?? PlanarGeometry.createEmptySample()
}
