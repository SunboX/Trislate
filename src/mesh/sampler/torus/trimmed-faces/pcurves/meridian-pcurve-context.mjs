import { TorusSeamPlacement } from '../missing-seam.mjs'
import { TorusFacePcurveContext } from './face-pcurve-context.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { TorusPcurveWire } from './periodic-pcurve-wire.mjs'
import { PeriodicOwnerWalk, PeriodicReplacementRange } from '../../../periodic/seam-edge-sampling.mjs'
import { CircularRailSampling } from '../../../bands/circular-rail-parameters.mjs'
import { adjustPeriodicParameterRange } from '../../../../../brep/curves/curve-transfer.mjs'
import { TransferredEdgeRange } from '../../../../../brep/transfer/edge-ranges.mjs'
import { buildWorkingToroidalSurface } from '../periodic-latitude-band.mjs'
import { LongLists } from '../../../../../runtime/data-utils.mjs'

/** Prepares toroidal meridian chains in their working parameter frame. */
export class TorusMeridianPcurveContext {
    /**
     * Lists the ends of the parts into which the seam between two meridians divides a circle.
     * @param {object} owner Toroidal owner including face orientation and ordered bounds.
     * @param {number} edgeId Original shared circle.
     * @param {object} settings Transfer and owner settings.
     * @param {WeakMap<object[][], Map<string, unknown>>|null} [preparedOwners=null] Values that the current walk has derived.
     * @returns {{parameter: number, vertex: number[]}[]} Ends in the order of the parts with their physical vertices. Empty when the face
     *     has no such seam.
     */
    static listPartEnds(owner, edgeId, settings, preparedOwners = null) {
        if (owner.faceBoundEdges?.length !== 2) {
            return []
        }
        const endsByEdge = PeriodicOwnerWalk.derive('torus meridians', owner, settings, preparedOwners, (face, faceSettings) => {
            const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, owner.surface, faceSettings)
            const ends = (placement?.context.entries ?? []).flatMap(({ sourceEdge, edge, domain }) => {
                const vertices = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                return domain.map((parameter, index) => ({ sourceId: sourceEdge.id, parameter, vertex: vertices[index] }))
            })
            return LongLists.group(ends, ({ sourceId }) => sourceId)
        })
        return endsByEdge.get(edgeId) ?? []
    }

    /**
     * Retains missing seam repair and shell assembly's actual two-meridian pcurve coefficients.
     * The original support's periodic wire shift correction precedes pcurve reassignment onto the trimmed support.
     * Its computed periods can differ from 2*pi by one ULP and must remain separate translations.
     * @param {object} face Original topological face.
     * @param {object} surface Toroidal support.
     * @param {object} settings Transfer settings.
     * @returns {object|null} Healed pcurves, composed wire and inserted-seam location.
     */
    static buildToroidalMeridianPcurveContext(face, surface, settings = {}) {
        if (surface?.type !== 'torus' || face?.bounds?.length !== 2) {
            return null
        }
        // Missing seam repair selects U mode whenever wire validation finds a U opening.
        // A V-meridian seam cannot consume that wire, including any prior topology replacement children.
        const context = TorusFacePcurveContext.buildFacePcurveContext(face, surface, settings, (wire) => !TorusSeamPlacement.torusWireUOpening(wire))
        if (
            !context ||
            context.wires.some(({ chains }) =>
                chains.some(
                    (chain) => chain.curve.type !== 'circle' || chain.pcurve.controlPoints || Math.abs(chain.pcurve.direction[0]) > 1e-9
                )
            )
        ) {
            return null
        }
        const definitions = context.wires.map(({ chains, reverseWorkingWire }) => ({
            uValue: chains[0][0].uv[0],
            // Wire validation consumes the wire on the forward working face. STEP's
            // reversed face composes the opposite meridian occurrence orientation.
            vDirection:
                (reverseWorkingWire ? -1 : 1) * Math.sign(chains.reduce((sum, chain) => sum + chain.at(-1).uv[1] - chain[0].uv[1], 0))
        }))
        if (!definitions[0].vDirection) {
            return null
        }
        const target = definitions[0].uValue - definitions[0].vDirection * (TAU + 1e-9) * 0.5
        const shiftSecond = TorusMeridianPcurveContext.#adjustByPeriod(definitions[1].uValue, target, TAU)
        for (const chain of context.wires[1].chains) {
            TorusPcurveWire.translatePcurveChain(chain, [shiftSecond, 0])
        }
        const rawFirst = Math.min(definitions[0].uValue, definitions[1].uValue + shiftSecond)
        const rawLast = Math.max(definitions[0].uValue, definitions[1].uValue + shiftSecond)
        if (rawLast - rawFirst < 1e-9 || rawLast - rawFirst > TAU + 1e-9) {
            return null
        }
        let trimU = 0.5 * (rawFirst + rawLast - TAU)
        if (trimU < 0 || trimU > TAU) {
            trimU += TorusMeridianPcurveContext.#adjustByPeriod(trimU, Math.PI, TAU)
        }
        let seamV = TorusMeridianPcurveContext.#selectMeridianSeam(context.wires)
        // Rectangular surface trimming normalizes both periodic
        // intervals; shell assembly derives its grid periods from those endpoints.
        const trimmedU = adjustPeriodicParameterRange([trimU, trimU + TAU], [0, TAU])
        const trimmedV = adjustPeriodicParameterRange([seamV, seamV + TAU], [0, TAU])
        trimU = trimmedU[0]
        seamV = trimmedV[0]
        const periods = [trimmedU[1] - trimmedU[0], trimmedV[1] - trimmedV[0]]
        for (const wire of context.wires) {
            wire.chains = wire.chains.flatMap((chain) => TorusMeridianPcurveContext.#splitMeridianAtSeam(chain, seamV, surface, settings))
        }
        const originals = context.wires.flatMap(({ chains }) => chains)
        /**
         * Builds one monotone meridian traversal after splitting at the selected seam.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {boolean} ascending Whether to traverse in increasing parameter order.
         * @returns {{ source: unknown, reversed: boolean, order: number }[]} Value.
         */
        const orderedMeridian = (u, ascending) =>
            originals
                .filter((chain) => Math.abs(chain[0].uv[0] - u) < 1e-9)
                .map((chain) => {
                    const first = TorusPcurveWire.evaluatePcurve(chain.pcurve, chain.domain[0])
                    const last = TorusPcurveWire.evaluatePcurve(chain.pcurve, chain.domain[1])
                    const minimum = Math.min(first[1], last[1])
                    return {
                        source: chain,
                        reversed: last[1] < first[1] === ascending,
                        order: minimum + TAU * Math.ceil((seamV - minimum - 1e-9) / TAU)
                    }
                })
                .sort((a, b) => (ascending ? a.order - b.order : b.order - a.order))
        /**
         * Creates one independent line representation inserted by wire splitting along a line.
         * @param {number} v V coordinate in the surface parameter space.
         * @param {boolean} reversed Whether the occurrence runs in the opposite direction to the stored curve.
         * @returns {{ seam: boolean, reversed: unknown, domain: number[], pcurve: { origin: unknown[], direction: number[] } }} Value.
         */
        const seam = (v, reversed) => ({ seam: true, reversed, domain: [rawFirst, rawLast], pcurve: { origin: [0, v], direction: [1, 0] } })
        // Wire splitting along a line initially puts the reversed occurrence on the lower cut and its
        // forward mate on the upper cut; original-support periodic wire shift correction repairs the cycle.
        const cycle = [...orderedMeridian(rawLast, true), seam(seamV, true), ...orderedMeridian(rawFirst, false), seam(seamV + periods[1], false)]
        // Boundary wire loading follows the oriented first wire, and wire splitting emits a split
        // edge in its composed occurrence direction before shell wire collection starts.
        const firstWire = context.wires[0]
        const firstOriginal = firstWire.reverseWorkingWire ? firstWire.chains.at(-1) : firstWire.chains[0]
        const firstSource = firstOriginal.sourceEdge ?? firstOriginal.edge
        const sourceEntries = cycle.filter((entry) => entry.source && (entry.source.sourceEdge ?? entry.source.edge) === firstSource)
        const firstOccurrence = sourceEntries.reduce((first, entry) => {
            if (!first) {
                return entry
            }
            return entry.reversed
                ? entry.source.domain[1] > first.source.domain[1] ? entry : first
                : entry.source.domain[0] < first.source.domain[0] ? entry : first
        }, null)
        const firstIndex = cycle.indexOf(firstOccurrence)
        const ordered = [...cycle.slice(firstIndex), ...cycle.slice(0, firstIndex)]
        const composed = ordered.map((entry) => {
            const pcurve = entry.source?.pcurve ?? entry.pcurve
            const domain = entry.source?.domain ?? entry.domain
            const parameters = entry.reversed ? domain.toReversed() : domain
            const chain = parameters.map((parameter) => ({ parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }))
            return Object.assign(chain, entry, { pcurve, domain })
        })
        TorusPcurveWire.alignPeriodicPcurveWire(composed)
        // Wire assignment to surface patches reassigns the first visited seam occurrence to the trimmed
        // face. Pcurve reassignment leaves its opposite representation on the original
        // torus; 3D edge curve reconstruction reads that first stored support before the new face.
        const firstSeam = composed.find((chain) => chain.seam)
        const seamOriginalOrigin = composed.find((chain) => chain.seam && chain.reversed !== firstSeam.reversed).pcurve.origin.slice()
        const points = composed.flatMap((chain) => [
            chain[0].uv,
            TorusPcurveWire.evaluatePcurve(chain.pcurve, 0.5 * (chain.domain[0] + chain.domain[1]))
        ])
        const shift = [trimU, seamV].map((first, axis) => {
            const values = points.map((point) => point[axis])
            return TorusMeridianPcurveContext.#adjustByPeriod(
                0.5 * (LongLists.minimum(values) + LongLists.maximum(values)),
                0.5 * (first + first + periods[axis]),
                periods[axis]
            )
        })
        for (const chain of composed) {
            TorusPcurveWire.translatePcurveChain(chain, shift)
            if (chain.source) {
                chain.source.pcurve = chain.pcurve
                for (const sample of chain.source) {
                    sample.uv = TorusPcurveWire.evaluatePcurve(chain.pcurve, sample.parameter)
                }
            }
        }
        for (const chain of composed) {
            TorusMeridianPcurveContext.#copyMeridianReplacementRange(chain, settings)
        }
        context.entries = originals.map((chain) => ({
            edge: chain.edge,
            sourceEdge: chain.sourceEdge ?? chain.edge,
            curve: chain.curve,
            domain: chain.domain,
            pcurve: chain.pcurve,
            /**
             * Evaluates the coefficient representation retained after shell assembly.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                return TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            }
        }))
        const uvs = composed.flatMap((chain) => chain.map((sample) => sample.uv))
        const start = LongLists.minimum(uvs.map((uv) => uv[0]))
        const end = LongLists.maximum(uvs.map((uv) => uv[0]))
        return {
            context,
            composed,
            seamOriginalOrigin,
            seamV,
            periods,
            computedSurfaceBounds: { rangeU: trimmedU, rangeV: trimmedV },
            rawRange: [rawFirst, rawLast],
            uRange: { start, end, span: end - start }
        }
    }

    /**
     * Applies edge range copy and the subsequent curve range alignment line translation.
     * Sampling an unshifted 3D interval then subtracting a period from every UV has
     * different rounding from the copied interval and translated coefficients.
     * @param {object} chain Composed physical meridian occurrence.
     * @param {object} settings Transfer unit settings.
     * @returns {void}
     * @private
     */
    static #copyMeridianReplacementRange(chain, settings) {
        const source = chain.source
        if (!source?.splitBySeam) {
            return
        }
        const original = CircularRailSampling.resolveTransferredEdgeRange(source.sourceEdge, source.curve, settings)
        const first = Math.min(original.startParameter, original.endParameter)
        const last = Math.max(original.startParameter, original.endParameter)
        const domain = PeriodicReplacementRange.copyRange(first, last, ...source.domain, TAU)
        // Edge range copy first applies its fraction to every curve representation.
        // Edge range alignment compares the copied 2D curve range with the normalized 3D curve range,
        // rather than the pre-copy split parameter retained by shell assembly.
        const copiedPcurveRange = PeriodicReplacementRange.copyEdgeReplacementRange(first, last, ...source.domain)
        const difference = copiedPcurveRange[0] - domain[0]
        const pcurve =
            Math.abs(difference) <= 1e-9
                ? chain.pcurve
                : { ...chain.pcurve, origin: chain.pcurve.origin.map((value, axis) => value + difference * chain.pcurve.direction[axis]) }
        chain.domain = domain
        chain.pcurve = pcurve
        source.domain = domain
        source.pcurve = pcurve
        source.edge.transferredParameterRange = domain
        const ordered = chain.reversed ? domain.toReversed() : domain
        for (let index = 0; index < chain.length; index++) {
            chain[index].parameter = ordered[index]
            chain[index].uv = TorusPcurveWire.evaluatePcurve(pcurve, ordered[index])
        }
    }

    /**
     * Returns the coefficient translation chosen by nearest periodic offset.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static #adjustByPeriod(value, target, period) {
        const difference = value - target
        return Math.abs(difference) <= 0.5 * Math.abs(period)
            ? 0
            : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / Math.abs(period) + 0.5)
    }

    /**
     * Selects the V endpoint for seam repair, giving priority to shared endpoints.
     * @param {object[]} wires Wires in face traversal order.
     * @returns {number} Meridian seam.
     */
    static #selectMeridianSeam(wires) {
        const directions = wires.map(({ chains, reverseWorkingWire }) =>
            (reverseWorkingWire ? -1 : 1) * Math.sign(chains.reduce((sum, chain) => sum + chain.at(-1).uv[1] - chain[0].uv[1], 0))
        )
        // Wire validation reverses the second open wire when both winding senses agree.
        const reverseSecond = directions[0] === directions[1]
        const reversed = [wires[0].reverseWorkingWire, wires[1].reverseWorkingWire !== reverseSecond]
        const ordered = wires.map(({ chains }, index) => (reversed[index] ? chains.toReversed() : chains))
        /**
         * Computes start for meridian pcurve context.
         * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {unknown} Value produced by the current operation.
         */
        const start = (chain, index) => (reversed[index] ? chain.at(-1).uv[1] : chain[0].uv[1])
        /**
         * Computes end for meridian pcurve context.
         * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
         * @param {number} index Zero-based index in the current sequence.
         * @returns {unknown} Value produced by the current operation.
         */
        const end = (chain, index) => (reversed[index] ? chain[0].uv[1] : chain.at(-1).uv[1])
        let found = 0
        let selected = 0
        for (const [wireIndex, chains] of ordered.entries()) {
            for (const chain of chains) {
                const endpointV = end(chain, wireIndex)
                const value = endpointV + TorusMeridianPcurveContext.#adjustByPeriod(endpointV, 0, TAU)
                if (found === 2 && Math.abs(value) > Math.abs(selected)) {
                    if (wireIndex === 0) {
                        continue
                    }
                    break
                }
                if (!found || (found === 1 && Math.abs(value) < Math.abs(selected))) {
                    found = 1
                    selected = value
                }
                if (wireIndex !== 0) {
                    continue
                }
                for (const other of ordered[1]) {
                    const startV = start(other, 1)
                    const otherV = startV + TorusMeridianPcurveContext.#adjustByPeriod(startV, value, TAU)
                    if (Math.abs(otherV - value) < 1e-9 && (found !== 2 || Math.abs(value) < Math.abs(selected))) {
                        found = 2
                        selected = value
                    }
                }
            }
        }
        return selected < 0 || selected > TAU ? selected + TorusMeridianPcurveContext.#adjustByPeriod(selected, Math.PI, TAU) : selected
    }

    /**
     * Splits a meridian where shell assembly's selected periodic cut crosses an edge interior.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, pcurve, `domain`.
     * @param {number} seamV Seam v used by the operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #splitMeridianAtSeam(chain, seamV, surface, settings) {
        const [first, last] = chain.domain
        const ends = [first, last].map((parameter) => TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)[1])
        const cuts = [first, last]
        const minimum = Math.min(...ends)
        const maximum = Math.max(...ends)
        for (let index = Math.ceil((minimum - seamV) / TAU); seamV + index * TAU < maximum; index++) {
            const parameter = (seamV + index * TAU - chain.pcurve.origin[1]) / chain.pcurve.direction[1]
            if (parameter > first + 1e-9 && parameter < last - 1e-9) {
                cuts.push(parameter)
            }
        }
        if (cuts.length === 2) {
            return [chain]
        }
        cuts.sort((a, b) => a - b)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = buildWorkingToroidalSurface(surface, scale)
        const reversed = chain.edge.curveMatchesEdgeOrientation === false
        const firstVertex = reversed ? chain.edge.end : chain.edge.start
        const lastVertex = reversed ? chain.edge.start : chain.edge.end
        /**
         * Keeps original vertices and evaluates only newly created edge splitting vertices on the support surface.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const vertexAt = (parameter) => {
            if (parameter === first) {
                return WorkingPoint.copy(firstVertex, firstVertex.slice())
            }
            if (parameter === last) {
                return WorkingPoint.copy(lastVertex, lastVertex.slice())
            }
            const uv = TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            return WorkingPoint.retain(AnalyticGeometry.evaluateSurface(surface, uv).position, AnalyticGeometry.evaluateSurface(workingSurface, uv).position, scale)
        }
        return cuts.slice(0, -1).map((start, index) => {
            const domain = [start, cuts[index + 1]]
            const ordered = chain.edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
            const edge = {
                ...TransferredEdgeRange.limitEdge(chain.edge, domain),
                id: undefined,
                start: vertexAt(ordered[0]),
                end: vertexAt(ordered[1])
            }
            const segment = ordered.map((parameter) => ({
                parameter,
                position: parameter === ordered[0] ? edge.start : edge.end,
                uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            }))
            return Object.assign(segment, {
                edge,
                sourceEdge: chain.sourceEdge ?? chain.edge,
                domain,
                curve: chain.curve,
                pcurve: chain.pcurve,
                splitBySeam: true
            })
        })
    }
}

const TAU = Math.PI * 2
