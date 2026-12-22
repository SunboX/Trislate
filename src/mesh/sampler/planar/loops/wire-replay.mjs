import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-orientation-state.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../bspline/refinement/scaled-constrained-triangulation.mjs'
import { PlanarGeometry } from '../geometry-utils.mjs'
import { samplePolyloopPcurves } from './polyloop-pcurves.mjs'
import { createPlanarNodeRegistry } from '../node-registry.mjs'

/**
 * Allocates planar boundary nodes in the per-curve parameter order.
 * Classifier traversal determines frontier orientation independently of allocation.
 * Mesh vertex index reuses the nearest coincident UV and retains its first 3D location.
 * @param {object} face Forward-meshed source face.
 * @param {object[]} samples Classifier samples carrying full per-edge sample chains.
 * @param {object} [options={}] Shared face node allocation and material orientation.
 * @returns {{samples: object[], links: number[][], replaySquaredTolerance: number}|null} Allocated wire or unavailable metadata.
 */
export function allocatePlanarWire(face, samples, options = {}) {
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
