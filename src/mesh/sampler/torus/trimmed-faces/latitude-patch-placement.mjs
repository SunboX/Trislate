import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { adjustPeriodicParameterRange } from '../../../../brep/curves/periodic-parameter-range.mjs'

const TAU = Math.PI * 2

/**
 * Places the assembled latitude wire on both the original and the trimmed surfaces.
 * Periodic wire shift correction sees the inserted seam occurrences as well as both original rails.
 * Periodic range normalization then uses the rectangular patch's subtracted bounds independently on each axis.
 * @param {object[]} wires Projected latitude wires, mutated to their final retained pcurves.
 * @param {object} selection Missing-seam selection before patch placement.
 * @param {number[]} vBounds Rectangular trimmed support's V bounds.
 * @returns {{shiftV: number, placedSeamRangeU: number[], computedSurfaceBounds: object}} Retained seam coordinates and rectangular support.
 */
export function placeToroidalLatitudePatch(wires, selection, vBounds) {
    const full = wires[selection.fullWireIndex].chains[0]
    const other = wires[selection.companionWireIndex].chains[0]
    // Rectangular surface trimming normalizes both endpoints
    // with parameter tolerance, retaining a near-closing cut just below zero.
    const [firstU, lastU] = adjustPeriodicParameterRange([selection.seamU, selection.seamU + TAU], [0, TAU])
    const ascending = full.at(-1).uv[0] > full[0].uv[0]
    const outgoing = buildSeam(ascending ? lastU : firstU, full.at(-1).uv[1], other[0].uv[1])
    const incoming = buildSeam(ascending ? firstU : lastU, other.at(-1).uv[1], full[0].uv[1])
    const composed = [full, outgoing, other, incoming]
    TorusPcurveWire.alignPeriodicPcurveWire(composed)
    const bounds = [
        [Infinity, -Infinity],
        [Infinity, -Infinity]
    ]
    for (const chain of composed) {
        for (const sample of chain) {
            for (let axis = 0; axis < 2; axis += 1) {
                bounds[axis][0] = Math.min(bounds[axis][0], sample.uv[axis])
                bounds[axis][1] = Math.max(bounds[axis][1], sample.uv[axis])
            }
        }
    }
    const patch = [[firstU, lastU], vBounds]
    const shift = patch.map(([first, last], axis) => {
        const midpoint = 0.5 * (bounds[axis][0] + bounds[axis][1])
        const difference = midpoint - 0.5 * (first + last)
        const period = last - first
        return Math.abs(difference) <= 0.5 * period
            ? 0
            : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    })
    for (const chain of composed) {
        TorusPcurveWire.translatePcurveChain(chain, shift)
    }
    const seamUs = [outgoing.pcurve.origin[0], incoming.pcurve.origin[0]].sort((a, b) => a - b)
    return {
        shiftV: outgoing.pcurve.origin[1],
        placedSeamRangeU: seamUs,
        computedSurfaceBounds: { rangeU: [firstU, lastU], rangeV: vBounds.slice() }
    }
}

/**
 * Builds an oriented occurrence of a straight missing seam without allocating mesh nodes.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {unknown} firstV First v used by the operation.
 * @param {unknown} lastV Last v used by the operation.
 * @returns {{ parameter: unknown, uv: unknown[] }[]} Seam.
 */
function buildSeam(u, firstV, lastV) {
    const pcurve = { origin: [u, 0], direction: [0, 1] }
    const chain = [firstV, lastV].map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }))
    chain.pcurve = pcurve
    return chain
}
