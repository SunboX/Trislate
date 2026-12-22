import { PlanarWireReversal } from '../../../../brep/planar/wires/wire-orientation-state.mjs'
import { transferPolyloopLine } from '../../../../brep/curves/polyloop-line.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'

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
