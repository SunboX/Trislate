import { AnalyticWireReplay } from '../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { MultiwireFrontier } from '../../triangulation/multiwire-frontier.mjs'
import { isClosedInParameterPlane } from './natural-boundary.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'

const TAU = Math.PI * 2
const SEGMENTS_PER_EDGE = 16

/** Builds the common frontier of several toroidal wires that close in the parameter plane. */
export class TorusMultiwireFrontier {
    /**
     * Allocates an outer wire, which can contain its own seam, together with the holes inside it.
     * Missing seam repair handles the wires that run around the torus.
     * @param {object} face Face topology with at least two wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves of all wires. The holes are moved into the period of the outer wire.
     * @returns {object|null} Outer classifier wire, hole classifier wires and their common frontier, or null when a wire is
     *     open or cannot be allocated.
     */
    static build(face, surface, settings, context) {
        if (context.missingSeam || !context.wires.every(isClosedInParameterPlane)) {
            return null
        }
        const polygons = context.wires.map((wire) => TorusMultiwireFrontier.#parameterPolygon(wire))
        const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
        for (const [index, wire] of context.wires.entries()) {
            if (index === outerIndex) {
                continue
            }
            const shift = MultiwireFrontier.resolveHolePlacement(polygons[index], polygons[outerIndex], [TAU, TAU])
            if (!shift) {
                return null
            }
            if (shift.some((value) => value !== 0)) {
                for (const chain of wire.chains) {
                    TorusPcurveWire.translatePcurveChain(chain, shift)
                }
            }
        }
        TorusMultiwireFrontier.publishTranslatedPcurves(context)
        const wires = TorusMultiwireFrontier.#allocateWires(face, surface, settings, context)
        if (!wires) {
            return null
        }
        const frontier = MultiwireFrontier.merge(wires, outerIndex)
        const classifierLoop = wires[outerIndex].classifierLoop.slice()
        // The range splitter reads the parameters of every wire.
        classifierLoop.parameterSamples = frontier.frontierLoop
        return {
            ...frontier,
            classifierLoop,
            classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
            innerBoundaryUvs: wires.filter((wire, index) => index !== outerIndex).map((wire) => wire.classifierBoundaryUvs)
        }
    }

    /**
     * Combines wires that are all holes. The natural rectangle of the torus becomes their outer wire later.
     * @param {object} face Face topology with at least two wires.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves after the natural boundary has moved the wires.
     * @returns {object|null} Common frontier with the holes in source order, or null when a wire cannot be allocated.
     */
    static buildHoles(face, surface, settings, context) {
        const wires = TorusMultiwireFrontier.#allocateWires(face, surface, settings, context)
        return wires && { ...MultiwireFrontier.merge(wires), innerBoundaryUvs: wires.map((wire) => wire.classifierBoundaryUvs) }
    }

    /**
     * Stores the translated pcurve of every chain in its edge entry.
     * @param {object} context Retained owner pcurves of all wires.
     * @returns {void}
     */
    static publishTranslatedPcurves(context) {
        const pcurves = new Map(context.wires.flatMap((wire) => wire.chains.map((chain) => [chain.edge, chain.pcurve])))
        for (const entry of context.entries) {
            entry.pcurve = pcurves.get(entry.edge)
        }
    }

    /**
     * Allocates the frontier of every wire from its retained pcurves.
     * @param {object} face Face topology.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer and meshing settings.
     * @param {object} context Retained owner pcurves of all wires.
     * @returns {object[]|null} Wire replays in source order, or null when a wire has no usable frontier.
     */
    static #allocateWires(face, surface, settings, context) {
        const retainedPcurvesByEdge = new Map(context.entries.map((entry) => [entry.edge, entry]))
        const wires = face.bounds.map((bound) =>
            AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense !== false, { retainedPcurvesByEdge })
        )
        return wires.every((wire) => wire?.frontierLoop.length >= 3) ? wires : null
    }

    /**
     * Samples a wire in its stored edge order. The retained chains carry only the edge ends, which do not describe a
     * curved pcurve.
     * @param {{chains: object[]}} wire Ordered pcurve chains of one wire.
     * @returns {number[][]} UV samples without the repeated end of each edge.
     */
    static #parameterPolygon(wire) {
        return wire.chains.flatMap((chain) => {
            const [first, last] = [chain[0].parameter, chain.at(-1).parameter]
            return Array.from({ length: SEGMENTS_PER_EDGE }, (unused, index) =>
                TorusPcurveWire.evaluatePcurve(chain.pcurve, first + ((last - first) * index) / SEGMENTS_PER_EDGE)
            )
        })
    }
}
