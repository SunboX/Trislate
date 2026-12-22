import { WorkingUv } from '../geometry/working-uv.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-chain-utils.mjs'

/**
 * Resolves shape traversal's wire order after forward-face composition.
 *
 * Determine the traversal order of the composed working wire and
 * store the resulting permutation before mesh repair visits its endpoint arrays. Ordering the
 * original STEP cycle and then reversing its index list can select a different
 * first edge, which changes sequential ownership at small pcurve gaps.
 * @param {object[][]} chains Source-occurrence pcurve sample chains.
 * @param {boolean} reverseWorkingWire Whether forward-face composition reverses the wire.
 * @param {number[]} [coordinateScale=[1, 1]] Working units per public surface coordinate.
 * @param {number[]|null} [physicalWorkingOrder=null] Composed parent order with forward replacement children.
 * @returns {number[]|null} Source edge indices in generated mesh-wire order, or null for disconnected input.
 */
export function resolveAnalyticWorkingWireOrder(chains, reverseWorkingWire, coordinateScale = [1, 1], physicalWorkingOrder = null) {
    const occurrences = resolveAnalyticWorkingWireOccurrences(chains, reverseWorkingWire, coordinateScale, physicalWorkingOrder)
    return occurrences?.map(({ sourceIndex }) => sourceIndex) ?? null
}

/**
 * Resolves each published edge's position and traversal relative to its source pcurve samples.
 * Shape traversal passes the signed wire ordering result to wire edge lookup. A negative index
 * reverses the occurrence within its already oriented wire.
 * @param {object[][]} chains Source-occurrence pcurve sample chains.
 * @param {boolean} reverseWorkingWire Whether the published wire reverses the source orientation.
 * @param {number[]} coordinateScale Transferred units per source surface coordinate.
 * @param {number[]|null} physicalWorkingOrder Order after expanding physical replacement edges.
 * @returns {{sourceIndex:number, reversed:boolean}[]|null} Oriented occurrences, or null for disconnected input.
 */
export function resolveAnalyticWorkingWireOccurrences(chains, reverseWorkingWire, coordinateScale, physicalWorkingOrder) {
    // Wire order check reads the underlying 2D curve at its retained endpoints,
    // in transferred coordinates. Axial cone V and source-unit cylinder V
    // have a different distance metric from slant/working coordinates.
    if (chains.some((chain) => chain.length < 2)) {
        return null
    }
    const computedChains = chains.map((chain) =>
        [chain[0], chain.at(-1)].map((sample) => {
            const uv =
                ['line', 'bspline_curve'].includes(sample.pcurve?.type) && Number.isFinite(sample.parameter)
                    ? ProjectedPcurveEvaluation.evaluateParameters(sample.pcurve, sample.parameter)
                    : sample.uv
            return { uv: WorkingUv.read(uv, coordinateScale) ?? uv.map((value, axis) => value * coordinateScale[axis]) }
        })
    )
    let workingIndices = physicalWorkingOrder ?? computedChains.map((chain, index) => index)
    if (!physicalWorkingOrder && reverseWorkingWire) {
        workingIndices.reverse()
    }
    const workingChains = workingIndices.map((index) => (reverseWorkingWire ? computedChains[index].toReversed() : computedChains[index]))
    if (globalThis.process?.env?.TRACE_CAD_WORKING_WIRE_ORDER && physicalWorkingOrder) {
        console.error('TRACE_WORKING_WIRE_ORDER', JSON.stringify(workingChains.map((chain) => [chain[0].uv, chain.at(-1).uv])))
    }
    const ordered = EdgeSampleChainUtils.orderWireIndices(workingChains)
    if (ordered.length !== chains.length) {
        return null
    }
    return ordered.map(({ sourceIndex, reversed }) => ({
        sourceIndex: workingIndices[sourceIndex],
        reversed: reverseWorkingWire !== reversed
    }))
}
