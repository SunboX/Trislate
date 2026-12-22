import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'

const FULL_PERIOD = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Orders the physical replacement edges retained by topology repair before meshing a planar wire.
 * Replacement pcurves retain their own direction and endpoints; joining them into one sorted
 * parameter array first loses the source arc's periodic traversal and introduces a false closure.
 * @param {object[]} curveChains Source curve-order samples and physical replacement ranges.
 * @param {object[]} edges Source topology edges.
 * @param {boolean} wireReversed Forward-face wire composition.
 * @param {boolean} [preserveReplacementGroups=false] Whether to preserve replacement groups.
 * @param {boolean} [deferHealing=false] Whether to defer healing.
 * @returns {object[]|null} Healed, ordered physical pcurves in increasing parameter order.
 */
export function buildPhysicalPlanarWire(curveChains, edges, wireReversed, preserveReplacementGroups = false, deferHealing = false) {
    let physicalGroups = curveChains.map((chain) => {
        const edge = edges[chain.sourceIndex]
        const ranges = chain.splitSampleRanges ?? [[0, chain.samples.length - 1]]
        const polygons = chain.physicalSampleChains ?? ranges.map(([first, last]) => chain.samples.slice(first, last + 1))
        const pieces = polygons.map((samples) => ({
            sourceIndex: chain.sourceIndex,
            reversed: (edge.curveMatchesEdgeOrientation === false) !== wireReversed,
            samples
        }))
        // Topology replacement flattens the replacement wire in its stored
        // child order. The source edge orientation composes each occurrence's
        // direction; it does not reverse that replacement container's children.
        return pieces
    })
    // Wire initialization prepends children of a reversed wire before
    // Wire ordering sees the forward-face occurrence pcurves.
    if (wireReversed && preserveReplacementGroups) {
        physicalGroups.reverse()
    }
    let physical = physicalGroups.flat()
    if (wireReversed && !preserveReplacementGroups) {
        physical.reverse()
    }
    const ordered = EdgeSampleChainUtils.orderWireIndices(
        physical.map((piece) => (piece.reversed ? piece.samples.slice().reverse() : piece.samples))
    )
    if (ordered.length !== physical.length) {
        return null
    }
    physical = ordered.map((entry) => ({
        ...physical[entry.sourceIndex],
        reversed: physical[entry.sourceIndex].reversed !== entry.reversed
    }))
    for (let index = 0; index < physical.length; index += 1) {
        const current = physical[index]
        const keys = physicalEndpointKeys(current, edges)
        const neighbors = [physical[(index + physical.length - 1) % physical.length], physical[(index + 1) % physical.length]]
        current.topologyConnected = neighbors.every((neighbor) => {
            if (neighbor === current) {
                return keys[0] !== null && keys[0] === keys[1]
            }
            const otherKeys = physicalEndpointKeys(neighbor, edges)
            return keys.some((key) => key !== null && otherKeys.includes(key))
        })
    }
    return deferHealing ? physical : EdgeSampleChainUtils.healOrderedWire(physical)
}

/**
 * Resolves original and replacement vertex identities from retained periodic parameters.
 * @param {object} piece Input piece supplying `samples`, `sourceIndex`.
 * @param {object[]} edges Edges used by the operation.
 * @returns {(string|null)[]} Value, or null when unavailable.
 */
function physicalEndpointKeys(piece, edges) {
    const edge = edges[piece.sourceIndex]
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const reversed = edge.curveMatchesEdgeOrientation === false
    let firstParameter = piece.samples[0].parameter
    let lastParameter = piece.samples.at(-1).parameter
    if (curve?.type === 'circle') {
        const domain = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
        firstParameter = Math.min(domain.startParameter, domain.endParameter)
        lastParameter = Math.max(domain.startParameter, domain.endParameter)
    } else if (curve?.type === 'ellipse') {
        firstParameter = AnalyticGeometry.pointAngleOnEllipse(curve, reversed ? edge.end : edge.start)
        lastParameter = AnalyticGeometry.pointAngleOnEllipse(curve, reversed ? edge.start : edge.end)
    } else if (curve?.type === 'bspline_curve') {
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve') ?? curve.domain
        firstParameter = range[0]
        lastParameter = range[1]
    }
    const periodic = curve?.type === 'circle' || curve?.type === 'ellipse' || curve?.periodic === true
    const period = curve?.type === 'bspline_curve' ? curve.domain[1] - curve.domain[0] : FULL_PERIOD
    /**
     * Tests endpoint parameters modulo the analytic curve's period.
     * @param {number} a First scalar in the calculation.
     * @param {number} b Second scalar in the calculation.
     * @returns {boolean} Whether the input meets the parameter condition.
     */
    const sharedParameter = (a, b) => {
        const difference = a - b
        return Math.abs(periodic ? difference - Math.round(difference / period) * period : difference) <= PARAMETRIC_COINCIDENCE_TOLERANCE
    }
    return [piece.samples[0], piece.samples.at(-1)].map((sample) => {
        if (sharedParameter(sample.parameter, firstParameter)) {
            const id = reversed ? edge.endVertexId : edge.startVertexId
            return id == null ? null : `vertex:${id}`
        }
        if (sharedParameter(sample.parameter, lastParameter)) {
            const id = reversed ? edge.startVertexId : edge.endVertexId
            return id == null ? null : `vertex:${id}`
        }
        const parameter = periodic ? sample.parameter - Math.round(sample.parameter / period) * period : sample.parameter
        return `split:${edge.id}:${parameter}`
    })
}
