import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { CylinderBoundaryPcurves } from './boundary-pcurve-endpoints.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/**
 * Initializes generated seam representations before shifting the forward working wire.
 *
 * Missing pcurve construction stores the generated curve and a copy translated by one
 * U period. Periodic wire shift correction then transforms those stored coefficients in wire
 * order. Projecting both seam occurrences independently loses the copy's rounding history.
 *
 * @param {object[]} edges Source-order topological edge occurrences.
 * @param {object[][]} chains Parameterized generated and stored pcurve samples.
 * @param {boolean} reverseWorkingWire Whether the forward face reverses this wire.
 * @param {number} [shiftPasses=1] Number of periodic wire shift correction calls after pcurve creation.
 * @returns {object[][]} Shifted chains restored to source occurrence order and direction.
 */
export function replayGeneratedCylinderWirePcurves(edges, chains, reverseWorkingWire, shiftPasses = 1) {
    const copies = chains.map((chain) => chain.map((sample) => ({ ...sample, uv: WorkingUv.clone(sample.uv) })))
    return replayOwnedGeneratedCylinderWirePcurves(edges, copies, reverseWorkingWire, shiftPasses)
}

/**
 * Applies the same topology repair operations to freshly evaluated wire samples. The
 * caller owns each chain, sample and UV. Translation replaces borrowed pcurve
 * coefficients before modifying them.
 * @param {object[]} edges Source-order edge occurrences.
 * @param {object[][]} result Exclusively owned pcurve samples.
 * @param {boolean} reverseWorkingWire Whether the forward face reverses the wire.
 * @param {number} [shiftPasses=1] Number of periodic wire shift correction passes.
 * @returns {object[][]} Shifted chains in source order.
 */
export function replayOwnedGeneratedCylinderWirePcurves(edges, result, reverseWorkingWire, shiftPasses = 1) {
    for (const [index, samples] of result.entries()) {
        const edge = edges[index]
        if (isGeneratedChain(samples) && PlanarGeometry.pointsEqual(edge.start, edge.end)) {
            // A polygon ring omits the closing point and can retain ascending curve samples
            // on a reversed occurrence. The retained parameter order is authoritative.
            const direction = edge.curveMatchesEdgeOrientation === false ? -1 : 1
            samples.sort((first, last) => direction * (first.parameter - last.parameter))
        }
    }
    const occurrences = new Map()
    edges.forEach((edge, index) => {
        const identity = edge.id ?? edge
        if (!occurrences.has(identity)) {
            occurrences.set(identity, [])
        }
        occurrences.get(identity).push(index)
    })
    for (const indexes of occurrences.values()) {
        if (indexes.length < 2) {
            continue
        }
        const forwardIndex = indexes.find((index) => (edges[index].curveMatchesEdgeOrientation !== false) !== reverseWorkingWire)
        const original = result[forwardIndex]?.[0]?.pcurve
        if (!original || !isGeneratedChain(result[forwardIndex])) {
            continue
        }
        for (const index of indexes) {
            if ((edges[index].curveMatchesEdgeOrientation !== false) !== reverseWorkingWire || !isGeneratedChain(result[index])) {
                continue
            }
            for (const sample of result[index]) {
                sample.pcurve = original
                sample.uv =
                    original.type === 'line'
                        ? StraightPcurve.evaluateSurfaceCurve(original, sample.parameter)
                        : BsplineCurve.evaluatePoint(original, sample.parameter).slice(0, 2)
            }
            CylinderBoundaryPcurves.translateOrderedPcurveChain(result[index], Math.PI * 2)
        }
    }
    const working = reverseWorkingWire
        ? result
              .slice()
              .reverse()
              .map((chain) => chain.slice().reverse())
        : result
    let shifted = working
    // A retained pcurve replaces its samples' UV arrays when translated. The
    // fallback for inconsistent pcurves instead mutates UVs in place, so it
    // needs the copying form between passes to discard stale provenance.
    const hasStablePcurves = shifted.every((chain) => {
        const curve = chain[0]?.pcurve
        return (
            chain.length === 0 || (Boolean(curve) && chain.every((sample) => sample.pcurve === curve && Number.isFinite(sample.parameter)))
        )
    })
    // Owned passes repair the same chains, and their translated curves escape only after the last pass.
    const alignment = { ownedPcurves: hasStablePcurves && shiftPasses > 1 ? new Map() : null }
    for (let pass = 0; pass < shiftPasses; pass += 1) {
        shifted = hasStablePcurves
            ? CylinderBoundaryPcurves.alignOwnedCircularCylinderPcurvePeriods(shifted, 0, alignment)
            : CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(shifted)
    }
    return reverseWorkingWire ? shifted.reverse().map((chain) => chain.reverse()) : shifted
}

/**
 * Identifies the immutable generated source representation accepted by pcurve construction line fitting.
 * @param {object[]|undefined} samples Parameterized pcurve chain.
 * @returns {boolean} Whether all samples use the same accepted generated curve.
 */
function isGeneratedChain(samples) {
    const pcurve = samples?.[0]?.pcurve
    return (
        Boolean(pcurve?.endpointLineProjectionState) &&
        samples.every((sample) => sample.pcurve === pcurve && Number.isFinite(sample.parameter))
    )
}
