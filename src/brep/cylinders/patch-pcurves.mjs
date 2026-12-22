import { PcurveWireHealing } from '../../mesh/sampler/pcurves/wire-healing.mjs'
import { CylinderCutEvents } from './cut-events.mjs'
import { CylinderBoundaryPcurves } from '../../mesh/sampler/cylinder/boundary-pcurve-endpoints.mjs'
import { resolvePlanarBsplineBounds } from '../planar/geometry/bspline-bounds.mjs'
import { materializeCylinderEdge } from './physical-edges.mjs'
import { removeRepeatedPcurveNotches } from '../pcurves/repeated-pcurve-notches.mjs'

/** @import { ParameterRange, PcurveChain, PhysicalChain, WorkingPcurve, WorkingSpline } from './types.mjs' */

/** Assigns and repairs cylinder patch pcurves and computes their rectangular UV bounds. */
export class CylinderPatchPcurves {
    /**
     * Runs closed-mode periodic wire shift correction, then centers the wire's UV box on the trimmed patch.
     *
     * @param {PcurveChain[]} chains Edge occurrences in wire order, with pcurves in working coordinates.
     * @param {ParameterRange} patch U interval enclosing one angular period, in radians.
     * @returns {PcurveChain[]} Edge occurrences with aligned pcurves and samples in their original traversal direction.
     */
    static assign(chains, patch) {
        const samples = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(
            chains.map((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples))
        )
        let minimum = Infinity
        let maximum = -Infinity
        // Bound the wire using three samples per curve, including the first point, midpoint and rounded endpoint.
        for (const [index, chain] of samples.entries()) {
            const [first, last] = chains[index].domain
            const step = (last - first) / 2
            for (let i = 0; i <= 2; i++) {
                const u = CylinderCutEvents.valueOnPcurve(chain[0].pcurve, first + i * step)[0]
                minimum = Math.min(minimum, u)
                maximum = Math.max(maximum, u)
            }
        }
        const period = patch[1] - patch[0]
        const difference = 0.5 * (minimum + maximum) - 0.5 * (patch[0] + patch[1])
        if (Math.abs(difference) > 0.5 * period) {
            const shift = (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
            samples.forEach((chain) => CylinderBoundaryPcurves.translateOrderedPcurveChain(chain, shift))
        }
        return chains.map((chain, index) => ({
            ...chain,
            pcurve: samples[index][0].pcurve,
            samples: chain.reversed ? samples[index].toReversed() : samples[index]
        }))
    }

    /**
     * Applies notched edge repair and wire gap repair before classifying the orientation of a physical wire.
     *
     * @param {PhysicalChain[]} chains Physical edge occurrences with endpoint identities and working-space tolerances.
     * @param {object} surface Cylindrical support in document units for evaluating the temporary healing pcurves.
     * @param {{lengthUnitScale: number, vertexToleranceById: Map<number, number>}} settings Unit conversion and mutable per-vertex tolerances.
     * @returns {PhysicalChain[]|null} Repaired working-space occurrences, or null if healing needs an inserted junction.
     */
    static repairWire(chains, surface, settings) {
        const materialized = chains.map((chain) => materializeCylinderEdge(chain, surface, settings))
        const byEdge = new Map(materialized.map((edge, index) => [edge, chains[index]]))
        const orientedWorking = chains.map((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples))
        const wire = removeRepeatedPcurveNotches(materialized, orientedWorking)
        const scale = settings.lengthUnitScale
        for (const edge of wire.edges) {
            const chain = byEdge.get(edge)
            for (const endpoint of chain.physical.endpoints) {
                settings.vertexToleranceById.set(
                    endpoint.id,
                    Math.max(settings.vertexToleranceById.get(endpoint.id) ?? 0, endpoint.tolerance / scale)
                )
            }
        }
        const sampled = wire.chains.map((workingSamples, index) => {
            const chain = byEdge.get(wire.edges[index])
            const pcurve = CylinderPatchPcurves.#exposeWorkingPcurve(chain, scale)
            return workingSamples.map((sample) => ({
                ...sample,
                pcurve,
                uv: CylinderCutEvents.valueOnPcurve(chain.pcurve, sample.parameter).map((v, i) => (i === 1 ? v / scale : v))
            }))
        })
        const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(sampled, wire.edges, surface, settings)
        if (fixed.insertedJunctionCount) {
            return null
        }
        return fixed.edges.map((edge, index) => {
            const chain = byEdge.get(edge)
            const source = fixed.chains[index][0].pcurve
            const working = source === sampled[index][0].pcurve ? chain.pcurve : CylinderPatchPcurves.#restoreBentPcurve(source, chain, scale)
            return {
                ...chain,
                pcurve: working,
                samples: chain.samples.map((sample) => ({ ...sample, pcurve: working, uv: CylinderCutEvents.valueOnPcurve(working, sample.parameter) }))
            }
        })
    }

    /**
     * Missing seam repair trims the cylinder at its selected joint in U. For the
     * unbounded V support it uses UV bounds of the face before
     * shell assembly cuts any edges. Include each pcurve in the UV bounds with its
     * real parameter range and zero enlargement.
     *
     * @param {{chains: PcurveChain[]}[]} wires Original face wires, before periodic seam cuts. Their pcurves use working coordinates.
     * @param {ParameterRange} patch Single-period U interval selected by seam repair, in radians.
     * @returns {{rangeU: ParameterRange, rangeV: ParameterRange}|null} Independent U and V bounds of the cylindrical patch, or null when a finite V interval cannot be recovered.
     */
    static rectangularBounds(wires, patch) {
        let first = Infinity
        let last = -Infinity
        for (const wire of wires) {
            for (const chain of wire.chains) {
                if (chain.pcurve.type === 'bspline_curve') {
                    // An interior spline extremum can reach farther along the
                    // cylinder axis than either endpoint of the trimmed edge.
                    const bounds = resolvePlanarBsplineBounds(chain.pcurve, chain.domain[0], chain.domain[1], 0)
                    if (!bounds) {
                        return null
                    }
                    first = Math.min(first, bounds.min[1])
                    last = Math.max(last, bounds.max[1])
                } else {
                    const a = chain.samples[0].uv[1]
                    const b = chain.samples.at(-1).uv[1]
                    first = Math.min(first, a, b)
                    last = Math.max(last, a, b)
                }
            }
        }
        if (!Number.isFinite(first) || !Number.isFinite(last)) {
            return null
        }
        if (Math.abs(last - first) < 1e-9) {
            // Missing seam repair expands a collapsed V span by 1000 working units.
            last += 1000
        }
        // Preserve the reconstruction of the upper bound from the span.
        return { rangeU: patch.slice(), rangeV: [first, first + (last - first)] }
    }

    /**
     * Exposes a working-space pcurve in document units for the wire healer.
     *
     * @param {PcurveChain} chain Edge occurrence carrying the original pcurve and its parameter range.
     * @param {number} scale Document-to-working length factor.
     * @returns {WorkingPcurve & {domain: ParameterRange, workingUnitPcurve: WorkingPcurve, parameterScaleFactor: ParameterRange}} Document-space pcurve with its original working geometry attached.
     */
    static #exposeWorkingPcurve(chain, scale) {
        const curve = chain.pcurve
        // U is an angle and keeps its value. V is an axial distance and must
        // be converted along with the healer's distance thresholds.
        const base = { ...curve, domain: chain.domain, workingUnitPcurve: curve, parameterScaleFactor: [1, scale] }
        if (curve.type === 'line') {
            return {
                ...base,
                origin: [curve.origin[0], curve.origin[1] / scale, 0],
                direction: [curve.direction[0], curve.direction[1] / scale, 0]
            }
        }
        return { ...base, controlPoints: curve.controlPoints.map((p) => [p[0], p[1] / scale, 0]) }
    }

    /**
     * Restores working coordinates after the document-space healer bent a pcurve endpoint.
     *
     * @param {WorkingSpline} source Healed document-space spline, including the original working-space metadata.
     * @param {PcurveChain} chain Original edge occurrence and pcurve.
     * @param {number} scale Document-to-working length factor.
     * @returns {WorkingSpline} Rebuilt working-space spline with unchanged axial poles copied exactly.
     */
    static #restoreBentPcurve(source, chain, scale) {
        const original = chain.pcurve.type === 'line' ? chain.domain.map((p) => CylinderCutEvents.valueOnPcurve(chain.pcurve, p)) : chain.pcurve.controlPoints
        const { workingUnitPcurve, parameterScaleFactor, ...output } = source
        return {
            ...output,
            controlPoints: source.controlPoints.map(([u, v], i) => [u, original?.[i]?.[1] / scale === v ? original[i][1] : v * scale, 0])
        }
    }
}
