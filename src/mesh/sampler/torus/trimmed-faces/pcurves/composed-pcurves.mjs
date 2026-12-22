import { TorusFacePcurveContext } from './face-pcurve-context.mjs'
import { TorusSeamPlacement } from '../missing-seam-placement.mjs'
import { PeriodicReplacementRange } from '../../../periodic/replacement-range.mjs'
import { TorusPcurveWire } from './periodic-pcurve-wire.mjs'
import { adjustPeriodicParameterRange } from '../../../../../brep/curves/periodic-parameter-range.mjs'
import { resolvePeriodicLineCutParameters } from '../../../periodic/line-cuts.mjs'
import { trimMatchingDomainPcurve } from '../../../pcurves/matching-domains.mjs'

/** Composes transferred pcurves across the toroidal periodic seam. */
export class ComposedTorusPcurves {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Composes the two U-open wires and the two pcurves of their shared seam.
     * Uses wire segmentation, shell wire collection and wire assignment to surface patches order. Originals are read-only.
     * @param {object[]} wires Projected wires before face repair's translations.
     * @param {number} seamU Selected meridian.
     * @param {number[]} seamRange Increasing physical seam range.
     * @param {number[]} contacts Intersected V on each original wire after its raw translation.
     * @param {object} placement Signed windings, raw translations and rectangular V bounds.
     * @returns {object|null} Ordered retained occurrences, physical seam and both UV representations.
     */
    static composeToroidalPcurves(wires, seamU, seamRange, contacts, placement) {
        const trimU = adjustPeriodicParameterRange([seamU, seamU + TAU], [0, TAU])
        const [first, other] = wires.map((wire, index) => ComposedTorusPcurves.#orientWorkingWire(wire, trimU[0], contacts[index], placement.shifts[index]))
        const [firstWinding, secondWinding] = placement.openings
        const second = firstWinding === secondWinding ? ComposedTorusPcurves.#reverseOccurrences(other) : other
        const firstCut = ComposedTorusPcurves.#cutOccurrence(first, trimU[0], contacts[0])
        const secondCut = ComposedTorusPcurves.#cutOccurrence(second, trimU[0], contacts[1])
        if (firstCut < 0 || secondCut < 0) {
            return null
        }

        const highU = trimU[0] + (trimU[1] - trimU[0])
        const rightward = firstWinding > 0
        const outgoing = ComposedTorusPcurves.#makeOccurrence({ type: 'line', origin: [rightward ? highU : trimU[0], 0], direction: [0, 1] }, seamRange, contacts[0] < contacts[1])
        const incoming = ComposedTorusPcurves.#makeOccurrence({ type: 'line', origin: [rightward ? trimU[0] : highU, 0], direction: [0, 1] }, seamRange, contacts[1] < contacts[0])
        const ordered = [
            ...first.slice(0, firstCut + 1), outgoing,
            ...second.slice(secondCut + 1), ...second.slice(0, secondCut + 1), incoming,
            ...first.slice(firstCut + 1)
        ]
        TorusPcurveWire.alignPeriodicPcurveWire(ordered)
        // Pcurve reassignment removes the outgoing occurrence from the original surface
        // before 3D edge curve reconstruction reads its remaining representation. Retain both coefficients.
        const curveOrigin = incoming.pcurve.origin.slice()
        const bounds = TorusFacePcurveContext.wireBounds(ordered)
        const shift = [trimU, placement.trimV].map(([lower, upper], axis) =>
            TorusSeamPlacement.adjustTorusParameterByPeriod(0.5 * (bounds[axis][0] + bounds[axis][1]), 0.5 * (lower + upper), upper - lower)
        )
        for (const part of ordered) {
            if (shift[0] || shift[1]) {
                TorusPcurveWire.translatePcurveChain(part, shift)
            }
            if (part.meshDomain?.some((value, axis) => Math.abs(value - part.domain[axis]) > 1e-7)) {
                part.pcurve = trimMatchingDomainPcurve(part.pcurve, part.domain, part.meshDomain, 1e-7)
            }
        }
        return { ordered, seams: [outgoing, incoming].sort((a, b) => a.pcurve.origin[0] - b.pcurve.origin[0]), curveOrigin }
    }

    /**
     * Builds the two oriented endpoints of a detached pcurve occurrence on the original torus.
     * @param {{ type: string, origin: number[], direction: number[] }} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {boolean} forward Whether to use the forward traversal direction.
     * @param {unknown} source Source used by the operation.
     * @param {number[]} meshDomain Mesh domain used by the operation.
     * @returns {unknown} Value produced by the current occurrence.
     */
    static #makeOccurrence(pcurve, domain, forward, source, meshDomain) {
        const endpoints = (forward ? domain : domain.toReversed()).map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }))
        return Object.assign(endpoints, { pcurve, domain, source, meshDomain })
    }

    /**
     * Reverses the topology while retaining each physical curve's increasing storage range.
     * @param {unknown[]} occurrences Input occurrences supplying `toReversed`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #reverseOccurrences(occurrences) {
        return occurrences.toReversed().map((part) =>
            ComposedTorusPcurves.#makeOccurrence(part.pcurve, part.domain, part[0].parameter > part.at(-1).parameter, part.source, part.meshDomain)
        )
    }

    /**
     * Splits one projected circle at the chosen meridian, then copies its physical range.
     * @param {unknown} source Source used by the operation.
     * @param {unknown[]} child Input child supplying pcurve, `curve`, `domain`.
     * @param {unknown} seamU Seam u used by the operation.
     * @param {number} contact Contact used by the operation.
     * @param {unknown} shiftV Shift v used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #splitOccurrence(source, child, seamU, contact, shiftV) {
        const pcurve = { type: child.pcurve.controlPoints ? 'bspline_curve' : 'line', ...child.pcurve }
        const isCircle = child.curve.type === 'circle'
        const domain = child.domain
        const cuts = isCircle && pcurve.direction && Math.abs(pcurve.direction[1]) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
            ? resolvePeriodicLineCutParameters(pcurve, domain, seamU).filter((parameter) =>
                  Math.abs(TorusPcurveWire.evaluatePcurve(pcurve, parameter)[1] + shiftV - contact) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
              ).sort((a, b) => a - b)
            : []
        const limits = [domain[0], ...cuts, domain[1]]
        const parts = limits.slice(1).map((last, index) => {
            const interval = cuts.length ? PeriodicReplacementRange.copyEdgeReplacementRange(...domain, limits[index], last) : domain
            // Wire assignment to surface patches copies even an uncut edge. Its upper endpoint goes through
            // Edge range copy before the mesher normalizes a periodic 3D curve.
            const meshDomain = isCircle
                ? PeriodicReplacementRange.copyRange(...interval, ...interval, TAU)
                : PeriodicReplacementRange.copyEdgeReplacementRange(...interval, ...interval)
            const occurrence = ComposedTorusPcurves.#makeOccurrence(pcurve, interval, true, source, meshDomain)
            if (shiftV) {
                TorusPcurveWire.translatePcurveChain(occurrence, [0, shiftV])
            }
            return occurrence
        })
        return child[0].parameter > child.at(-1).parameter ? ComposedTorusPcurves.#reverseOccurrences(parts) : parts
    }

    /**
     * Opens a connected wire at its first preexisting topology replacement child in forward-face traversal.
     * @param {{chains: object[], reverseWorkingWire?: boolean}} wire Retained working pcurves in the source traversal order.
     * @param {number} seamU Selected meridian in radians.
     * @param {number} contact V parameter at the meridian intersection.
     * @param {number} shiftV Raw V translation needed to place this wire in the chosen periodic chart.
     * @returns {{uv: number[]}[][]} Pcurve occurrences split at the cut, in forward-face traversal order.
     */
    static #orientWorkingWire(wire, seamU, contact, shiftV) {
        // Keep preexisting topology replacement children distinct through periodic cutting.
        // Their order determines which physical occurrence owns the cut vertex.
        const parts = wire.chains.flatMap((source) =>
            (source.replacementChains ?? [source]).flatMap((child) => ComposedTorusPcurves.#splitOccurrence(source, child, seamU, contact, shiftV))
        )
        return wire.reverseWorkingWire ? ComposedTorusPcurves.#reverseOccurrences(parts) : parts
    }

    /**
     * Finds the physical occurrence ending at the chosen cut vertex in the periodic chart.
     * @param {{uv: number[]}[][]} wire Ordered pcurve sample chains, with a directed end for each occurrence.
     * @param {number} seamU Selected meridian, modulo the torus U period.
     * @param {number} contact V parameter of the intersection.
     * @returns {number} Index of the occurrence ending at the cut, or -1 if no endpoint matches in both axes.
     */
    static #cutOccurrence(wire, seamU, contact) {
        return wire.findIndex((part) => {
            const [u, v] = part.at(-1).uv
            const difference = u - seamU
            return Math.abs(difference - TAU * Math.round(difference / TAU)) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE && Math.abs(v - contact) < ComposedTorusPcurves.#PARAMETRIC_COINCIDENCE_TOLERANCE
        })
    }
}

const TAU = Math.PI * 2
