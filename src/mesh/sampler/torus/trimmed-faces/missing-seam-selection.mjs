import { TorusSeamPlacement } from './missing-seam-placement.mjs'

const TAU = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Selects the U cut used by missing seam repair for a full latitude and companion wire.
 * Seam repair prefers a shared endpoint U; otherwise it keeps the endpoint nearest zero in the
 * centered analytic period. Endpoint traversal order resolves exact ties.
 * @param {{bound: object, chains: object[]}[]} wires Projected wires after periodic wire shift correction, before missing seam repair.
 * @returns {object|null} Selected seam and source endpoint, or null for a different trim structure.
 */
export function selectToroidalMissingSeam(wires) {
    if (wires?.length !== 2) {
        return null
    }
    const fullWireIndex = wires.findIndex(({ chains }) => chains.length === 1 && isFullLatitude(chains[0]))
    if (fullWireIndex < 0) {
        return null
    }
    const companionWireIndex = 1 - fullWireIndex
    const full = wires[fullWireIndex].chains
    const opening = TorusSeamPlacement.torusWireUOpening(wires[0])
    const reverseSecond = opening !== 0 && opening === TorusSeamPlacement.torusWireUOpening(wires[1])
    const endpoints = wires.map((wire, wireIndex) => {
        const reversed = Boolean(wire.reverseWorkingWire) !== (wireIndex === 1 && reverseSecond)
        const entries = wire.chains.flatMap((chain) => chain.replacementChains ?? [chain]).map((chain, chainIndex) => ({
            wireIndex,
            chainIndex,
            endpoint: reversed ? chain[0] : chain.at(-1),
            start: reversed ? chain.at(-1) : chain[0]
        }))
        return reversed ? entries.toReversed() : entries
    })
    let found = 0
    let selected = null
    let selectedU = 0
    for (const entry of endpoints.flat()) {
        const endpoint = entry.endpoint
        const u = endpoint.uv[0] + adjustByPeriod(endpoint.uv[0], 0)
        if (found === 2 && Math.abs(u) > Math.abs(selectedU)) {
            continue
        }
        if (!found || (found === 1 && Math.abs(u) < Math.abs(selectedU))) {
            found = 1
            selectedU = u
            selected = { ...entry, endpoint }
        }
        if (entry.wireIndex !== 0) {
            continue
        }
        for (const { start } of endpoints[1]) {
            const otherU = start.uv[0] + adjustByPeriod(start.uv[0], u)
            if (Math.abs(otherU - u) < PARAMETRIC_COINCIDENCE_TOLERANCE && (found !== 2 || Math.abs(u) < Math.abs(selectedU))) {
                found = 2
                selectedU = u
                selected = { ...entry, endpoint }
            }
        }
    }
    if (!selected) {
        return null
    }
    const seamU = selectedU < 0 || selectedU > TAU ? selectedU + adjustByPeriod(selectedU, Math.PI) : selectedU
    return {
        seamU,
        foundCommonU: found === 2,
        sourceWireIndex: selected.wireIndex,
        sourceChainIndex: selected.chainIndex,
        sourceParameter: selected.endpoint.parameter,
        fullWireIndex,
        companionWireIndex,
        rawFullRailUmax: Math.max(full[0][0].uv[0], full[0].at(-1).uv[0])
    }
}

/**
 * Reports whether one closed circle spans the complete constant-V latitude.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, `domain`, `curve`.
 * @returns {boolean} Whether the input meets the full latitude condition.
 */
function isFullLatitude(chain) {
    if (chain?.curve?.type !== 'circle' || chain.pcurve?.controlPoints) {
        return false
    }
    const edge = chain.edge
    const closed = edge?.startVertexId === edge?.endVertexId || edge?.start?.every((value, axis) => value === edge.end[axis])
    const span = Math.abs(chain.domain?.[1] - chain.domain?.[0])
    return closed && Math.abs(span - TAU) < PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(chain.pcurve.direction[1]) < PARAMETRIC_COINCIDENCE_TOLERANCE
}

/**
 * Returns nearest periodic offset's translation, including its exact half-period tie.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} target Target used by the operation.
 * @returns {number} Value.
 */
function adjustByPeriod(value, target) {
    const difference = value - target
    if (Math.abs(difference) <= Math.PI) {
        return 0
    }
    return (difference > 0 ? -TAU : TAU) * Math.floor(Math.abs(difference) / TAU + 0.5)
}
