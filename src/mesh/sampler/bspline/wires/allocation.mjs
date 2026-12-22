import { cloneCurvePolygonPoint } from '../../sampling/curve-polygon-point.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'

/**
 * Registers every healed B-spline-support pcurve sample through one face vertex tool.
 * @param {object} wire Prepared classifier wire with stored curve-order sample chains.
 * @param {{samples: object[], registry: object, wires?: object[]}} context Shared face frontier allocation.
 * @returns {object|null} Global frontier nodes and this wire's links, or an incomplete wire.
 */
export function allocateBsplineSurfaceWireReplay(wire, context) {
    const { classifierLoop, healedEdgeSampleChains } = wire
    const { samples: meshBoundaryLoop } = context
    preparePhysicalPcurveAllocation(wire, context)
    const meshNodeIndexBySample = context.nodeIndexBySample
    for (const chain of healedEdgeSampleChains) {
        const group = context.physicalGroupByChain.get(chain)
        // Register every pcurve on this face for the current physical
        // edge before the next wire edge. A periodic seam therefore allocates both
        // sides together, even when their occurrences are separated in the wire.
        for (const entry of group) {
            if (context.registeredPcurves.has(entry)) {
                continue
            }
            context.registeredPcurves.add(entry)
            registerPhysicalPcurve(entry, context)
        }
    }
    const constraintEdges = context.linksByWire.get(wire)

    const boundaryConstraintEdges = []
    for (const chain of healedEdgeSampleChains) {
        for (let sampleIndex = 0; sampleIndex < chain.samples.length - 1; sampleIndex += 1) {
            const firstIndex = meshNodeIndexBySample.get(chain.samples[sampleIndex])
            const secondIndex = meshNodeIndexBySample.get(chain.samples[sampleIndex + 1])
            if (Number.isInteger(firstIndex) && Number.isInteger(secondIndex) && firstIndex !== secondIndex) {
                boundaryConstraintEdges.push([firstIndex, secondIndex])
            }
        }
    }
    if (classifierLoop.length < 3 || meshBoundaryLoop.length < 3 || constraintEdges.length < 3) {
        return null
    }
    return {
        classifierLoop,
        meshBoundaryLoop,
        constraintEdges,
        boundaryConstraintEdges,
        lackingPcurveJunctionCount: wire.lackingPcurveJunctionCount
    }
}

/**
 * Builds the face-wide physical-edge pcurve lists without changing classifier or healer order.
 * @param {object} wire Wire with edge occurrences in traversal order.
 * @param {{ samples: object[], registry: object, wires?: object[] }} context Context retained across evaluations of this operation with `physicalGroupByChain`, `linksByWire`, `physicalGroups`.
 * @returns {void}
 */
function preparePhysicalPcurveAllocation(wire, context) {
    if (!context.physicalGroupByChain) {
        context.physicalGroupByChain = new Map()
        context.registeredPcurves = new Set()
        context.nodeIndexBySample = new Map()
        context.linksByWire = new Map()
        context.constraintEdges = []
        context.physicalGroups = new Map()
    }
    const groups = context.physicalGroups
    for (const owner of context.wires ?? [wire]) {
        if (context.linksByWire.has(owner)) {
            continue
        }
        context.linksByWire.set(owner, [])
        for (const chain of owner.healedEdgeSampleChains) {
            const edge = owner.edges[chain.sourceIndex]
            // Generated edges have no shared topology record identity. Explicit healed
            // ranges distinguish separate replacement fragments of one source edge.
            const range = edge.transferredParameterRange
            const key =
                edge.physicalIdentity ??
                (Number.isInteger(edge.id) && edge.id > 0 ? `${edge.id}:${Array.isArray(range) ? range.join(':') : ''}` : chain)
            let group = groups.get(key)
            if (!group) {
                groups.set(key, (group = []))
            }
            group.push({ wire: owner, edge, chain })
            context.physicalGroupByChain.set(chain, group)
        }
    }
}

/**
 * Registers one physical edge's stored pcurve, retaining the first registered XYZ and link order.
 * @param {{wire: object, edge: object, chain: {reversed: boolean, samples: object[]}}} occurrence Wire and edge occurrence with pcurve samples in traversal order.
 * @param {{samples: object[], registry: object, nodeIndexBySample: Map<object, number>, constraintEdges: Set<string>, linksByWire: Map<object, object[]>}} context Mutable node and link allocations for the current face.
 * @returns {void}
 */
function registerPhysicalPcurve({ wire, edge, chain }, context) {
    const { samples: meshBoundaryLoop, registry, nodeIndexBySample, constraintEdges } = context
    const matchesCurveOrder = (edge?.curveMatchesEdgeOrientation !== false) !== chain.reversed
    const curveOrderSamples = matchesCurveOrder ? chain.samples : chain.samples.slice().reverse()
    const curveOrderNodeIndexes = []
    for (const sample of curveOrderSamples) {
        const nodeIndex = registry.register(sample.uv)
        if (nodeIndex === meshBoundaryLoop.length) {
            meshBoundaryLoop.push({
                ...sample,
                position: cloneCurvePolygonPoint(sample.position),
                uv: WorkingUv.clone(sample.uv)
            })
        }
        nodeIndexBySample.set(sample, nodeIndex)
        curveOrderNodeIndexes.push(nodeIndex)
    }
    for (let sampleIndex = 0; sampleIndex + 1 < curveOrderNodeIndexes.length; sampleIndex += 1) {
        // Keep both pcurve parameters but omit the self-link when
        // a singularity edge collapses onto a single registered UV node.
        if (curveOrderNodeIndexes[sampleIndex] !== curveOrderNodeIndexes[sampleIndex + 1]) {
            // Apply the pcurve orientation before checking whether
            // the undirected link already exists.
            // That lookup retains the first direction, even if a later pcurve
            // traverses the same registered nodes in the opposite direction.
            const link = matchesCurveOrder
                ? [curveOrderNodeIndexes[sampleIndex], curveOrderNodeIndexes[sampleIndex + 1]]
                : [curveOrderNodeIndexes[sampleIndex + 1], curveOrderNodeIndexes[sampleIndex]]
            constraintEdges.push(link)
            context.linksByWire.get(wire).push(link)
        }
    }
}
