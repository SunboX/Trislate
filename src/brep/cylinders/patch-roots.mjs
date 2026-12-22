import { CylinderCutEvents } from './cut-events.mjs'
import { createPlanarWireClassifier } from '../planar/wires/wire-classifier.mjs'

/**
 * Bounded working-space 2D curve adaptors with current physical topological identity.
 * @param {import("./types.mjs").PcurveChain[]} group Group used by the operation.
 * @returns {unknown} Value produced by the current classifier wire.
 */
export function buildClassifierWire(group) {
    return group.map((c) => ({
        id: c.physical,
        curve: c.pcurve,
        pcurve: c.pcurve,
        curveType: c.pcurve.type,
        reversed: c.reversed,
        range: c.domain,
        startVertexId: c.samples[c.reversed ? 1 : 0].computedVertexId,
        endVertexId: c.samples[c.reversed ? 0 : 1].computedVertexId,
        vertexTolerance: Math.max(...c.physical.endpoints.map((p) => p.tolerance)),
        /**
         * Computes value2d for patch roots.
         * @param {unknown} p P used by the operation.
         * @returns {number[]} UV coordinates at the requested curve parameter.
         */
        value2d: (p) => CylinderCutEvents.valueOnPcurve(c.pcurve, p)
    }))
}

/**
 * Patch face construction classifies all collected loops, consumes holes, and appends any remaining roots in order.
 * @param {import('./types.mjs').PhysicalChain[][]} groups Ordered wires with their transferred pcurves on the composed patch.
 * @param {boolean} [retainStates=false] Whether these private wires and their classifiers stay unchanged throughout this call.
 * @returns {number[][]} Groups of input wire indices, each containing its root followed by the assigned holes.
 */
export function classifyAllWireRoots(groups, retainStates = false) {
    if (groups.length === 1) {
        return [[0]]
    }
    const wires = groups.map(buildClassifierWire)
    const cls = wires.map((w) => createPlanarWireClassifier(w)),
        mids = wires.map((w) => w[0].value2d(0.5 * (w[0].range[0] + w[0].range[1])))
    const containers = retainStates ? [] : null
    const roots = [],
        holes = []
    for (const [i, w] of wires.entries()) {
        let root = true,
            edgeIndex = 0
        for (let j = 0; j < wires.length; j++) {
            if (i === j) {
                continue
            }
            const midpointState = cls[j].classify(mids[i])
            let state = midpointState
            while ((state === 2 || state === 3) && edgeIndex < w.length) {
                const edge = w[edgeIndex++]
                state = cls[j].classify(edge.value2d(edge.range[1]))
            }
            if (state !== cls[j].infiniteState) {
                // Patch face construction probes further vertices for an ON or UNKNOWN midpoint.
                // Hole assignment later asks about the original midpoint on this same wire.
                if (containers) {
                    containers[i] = { index: j, state: midpointState }
                }
                root = false
                break
            }
        }
        if (root) {
            roots.push(i)
        } else {
            holes.push(i)
        }
    }
    if (!roots.length) {
        roots.push(...holes.splice(0))
    }
    const groupsOut = []
    for (let i = 0; i < roots.length; i++) {
        const idx = roots[i],
            reverse = cls[idx].infiniteState === 0,
            own = [idx]
        for (let j = 0; j < holes.length; j++) {
            const q = holes[j]
            const container = containers?.[q]
            const state = container?.index === idx ? container.state : cls[idx].classify(mids[q])
            if ((state === 1) === reverse) {
                own.push(q)
                holes.splice(j--, 1)
            }
        }
        groupsOut.push(own)
        if (i === roots.length - 1 && holes.length) {
            roots.push(...holes.splice(0))
        }
    }
    return groupsOut
}
