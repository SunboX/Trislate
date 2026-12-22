import { PlanarWireExplorer } from '../planar/wires/wire-explorer.mjs'
import { CylinderPatchIndices } from './patch-indices.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CylinderCutEvents } from './cut-events.mjs'
import { CylinderCompositionVertices } from './composition-vertices.mjs'

/** Collects and splits wires for cylindrical surface composition. */
export class CylinderWireComposition {
    static #FORWARD = 0
    static #REVERSED = 1
    static #INTERNAL = 2
    static #EXTERNAL = 3
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Wire splitting cuts the original wire storage sequence wherever an external edge has a physical endpoint.
     * @param {unknown} wires Wires in face traversal order.
     * @param {unknown[]} seams Input seams supplying `flatMap`.
     * @returns {{ chains: unknown[], orientation: number }[]} Value.
     */
    static breakWires(wires, seams) {
        const splitVertices = new Set(seams.flatMap((chain) => chain.samples.map((sample) => CylinderCompositionVertices.replacedVertex(sample.vertex))))
        const segments = []
        for (const wire of wires) {
            let chains = []
            for (const chain of wire.pieces) {
                if (chains.length && splitVertices.has(CylinderCompositionVertices.replacedVertex(CylinderCompositionVertices.occurrenceEndpoint(chain, false).vertex))) {
                    segments.push({ chains, orientation: CylinderWireComposition.#REVERSED })
                    chains = []
                }
                chains.push(chain)
            }
            if (chains.length) {
                segments.push({ chains, orientation: CylinderWireComposition.#REVERSED })
            }
        }
        return segments.concat(seams.map((chain) => ({ chains: [chain], orientation: CylinderWireComposition.#EXTERNAL })))
    }

    /**
     * Finds physical wires in algorithm order and consumes an external meridian once per selected direction.
     * @param {{ chains: unknown[], orientation: number }[]} segments Segments used by the operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} uResolution U resolution used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {{ groups: unknown[], inverted: boolean }} Wires.
     */
    static collectWires(segments, surface, uResolution, period) {
        for (const segment of segments) {
            segment.short = CylinderWireComposition.#shortSegment(segment.chains, surface, uResolution)
            if (segment.short > 0 && (segment.orientation === CylinderWireComposition.#EXTERNAL || (segment.chains.length === 1 && segment.chains[0].edge.degenerated))) {
                segment.orientation = CylinderWireComposition.#INTERNAL
            }
        }
        const wires = []
        let inverted = false
        while (true) {
            const head = segments.find((segment) => segment.orientation <= CylinderWireComposition.#REVERSED && segment.short <= 0)
            if (!head) {
                break
            }
            const chains = CylinderWireComposition.#orientedChains(head.chains, head.orientation === CylinderWireComposition.#FORWARD).slice()
            head.orientation = CylinderWireComposition.#INTERNAL
            let patch = head.chains[0].patch
            const first = chains[0],
                firstVertex = CylinderCompositionVertices.replacedVertex(CylinderCompositionVertices.occurrenceEndpoint(first, false).vertex),
                firstPoint = CylinderCompositionVertices.occurrenceEndpoint(first, false).uv
            let end,
                update = true,
                shift = 0
            while (true) {
                if (update) {
                    const edge = chains.at(-1)
                    const tangent = CylinderWireComposition.#segmentTangent(chains, true)
                    end = {
                        ...tangent,
                        edge,
                        vertex: CylinderCompositionVertices.replacedVertex(CylinderCompositionVertices.occurrenceEndpoint(edge, true).vertex),
                        point: [tangent.point[0] + shift, tangent.point[1]]
                    }
                }
                end.patch = patch
                const canClose = end.vertex === firstVertex
                if (
                    canClose &&
                    end.edge.physical !== first.physical &&
                    CylinderCompositionVertices.coincideAtResolution(end.point, firstPoint, uResolution, 2 * end.vertex.tolerance)
                ) {
                    break
                }
                const best = CylinderWireComposition.#nextSegment(segments, end, canClose, uResolution, period)
                if (!best) {
                    break
                }
                const segment = best.segment
                inverted ||= best.misoriented
                patch = segment.chains[0].patch
                chains.push(...CylinderWireComposition.#orientedChains(segment.chains, best.reverse))
                segment.orientation = segment.orientation === CylinderWireComposition.#EXTERNAL ? (best.reverse ? CylinderWireComposition.#REVERSED : CylinderWireComposition.#FORWARD) : CylinderWireComposition.#INTERNAL
                update = segment.short <= 0
                shift = best.shift
            }
            wires.push({ chains, patch })
        }
        CylinderWireComposition.#attachShortSegments(segments, wires)
        return { groups: wires.map((wire) => wire.chains), inverted }
    }

    /**
     * Changes occurrence orientation while preserving the underlying physical child.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with reversed.
     * @returns {object} Value.
     */
    static #reverseOccurrence(chain) {
        return { ...chain, reversed: !chain.reversed }
    }

    /**
     * Wire reversal also reverses storage order.
     * @param {object[]} chains Ordered edge sample chains for the current wire with `toReversed`.
     * @param {boolean} reverse Whether to reverse.
     * @returns {unknown} Value produced by the current operation.
     */
    static #orientedChains(chains, reverse) {
        return reverse ? chains.toReversed().map(CylinderWireComposition.#reverseOccurrence) : chains
    }

    /**
     * Estimates the 2D endpoint tangent with a parameter step of 1e-3, falling back to a derivative for short chords.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, reversed.
     * @param {unknown} atEnd At end used by the operation.
     * @returns {{ point: number[], direction: unknown }|null} Value, or null when unavailable.
     */
    static #endpointTangent(chain, atEnd) {
        const first = CylinderCompositionVertices.occurrenceEndpoint(chain, false).parameter
        const last = CylinderCompositionVertices.occurrenceEndpoint(chain, true).parameter
        const parameter = atEnd ? last : first
        const point = CylinderCutEvents.valueOnPcurve(chain.pcurve, parameter)
        const delta = (last - first) * 1e-3
        const coincidenceToleranceSquared = CylinderWireComposition.#PARAMETRIC_COINCIDENCE_TOLERANCE * CylinderWireComposition.#PARAMETRIC_COINCIDENCE_TOLERANCE
        if (Math.abs(delta) >= CylinderWireComposition.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
            const next = CylinderCutEvents.valueOnPcurve(chain.pcurve, atEnd ? last - delta : first + delta)
            const direction = atEnd ? [point[0] - next[0], point[1] - next[1]] : [next[0] - point[0], next[1] - point[1]]
            if (direction[0] * direction[0] + direction[1] * direction[1] >= coincidenceToleranceSquared) {
                return { point, direction }
            }
        }
        const derivatives =
            chain.pcurve.type === 'line'
                ? [chain.pcurve.direction]
                : BsplineCurve.evaluateDerivatives(chain.pcurve, parameter, 3, { clampParameter: false }).slice(1)
        const opposite = CylinderCutEvents.valueOnPcurve(chain.pcurve, atEnd ? first : last)
        for (const d of [...derivatives, [opposite[0] - point[0], opposite[1] - point[1]]]) {
            if (d[0] * d[0] + d[1] * d[1] >= coincidenceToleranceSquared) {
                return { point, direction: chain.reversed ? [-d[0], -d[1]] : d }
            }
        }
        return null
    }

    /**
     * Shell wire collection scans past pcurves with vanishing end tangents, keeping the physical vertex of the actual end edge.
     * @param {object[]} chains Ordered edge sample chains for the current wire.
     * @param {boolean} atEnd Whether to at end.
     * @returns {{ tolerance: unknown, point: number[], direction: unknown }|{ point: unknown, direction: number[], tolerance: unknown }} Value.
     */
    static #segmentTangent(chains, atEnd) {
        for (let step = 0; step < chains.length; step++) {
            const chain = chains[atEnd ? chains.length - 1 - step : step]
            const tangent = CylinderWireComposition.#endpointTangent(chain, atEnd)
            if (tangent) {
                return { ...tangent, tolerance: chain.physical.tolerance }
            }
        }
        const chain = chains[atEnd ? chains.length - 1 : 0]
        return { point: CylinderCompositionVertices.occurrenceEndpoint(chain, atEnd).uv, direction: [0, 0], tolerance: chain.physical.tolerance }
    }

    /**
     * Distinguishes a point-like 3D loop from a pcurve that still spans a period.
     * @param {object[]} chains Ordered edge sample chains for the current wire.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} uResolution U resolution used by the operation.
     * @returns {number} Value.
     */
    static #shortSegment(chains, surface, uResolution) {
        const vertex = CylinderCompositionVertices.replacedVertex(CylinderCompositionVertices.occurrenceEndpoint(chains[0], false).vertex)
        if (CylinderCompositionVertices.replacedVertex(CylinderCompositionVertices.occurrenceEndpoint(chains.at(-1), true).vertex) !== vertex) {
            return 0
        }
        let code = 1
        for (const chain of chains) {
            const end = CylinderCompositionVertices.occurrenceEndpoint(chain, true)
            if (CylinderCompositionVertices.replacedVertex(end.vertex) !== vertex) {
                return 0
            }
            const middle = CylinderCutEvents.valueOnPcurve(chain.pcurve, 0.5 * (chain.domain[0] + chain.domain[1]))
            if (!CylinderCompositionVertices.coincideAtResolution(end.uv, middle, uResolution, vertex.tolerance)) {
                code = -1
            }
            if (CylinderCompositionVertices.squaredDistance(AnalyticGeometry.evaluateSurface(surface, middle).position, vertex.point) > vertex.tolerance * vertex.tolerance) {
                return 0
            }
        }
        return code
    }

    /**
     * Ties after shared vertex, patch, physical identity, direction and coincidence use unconnected UV distance followed by turning angle.
     * @param {{ segment: unknown, reverse: boolean, samePatch: boolean, misoriented: boolean, shift: number, connected: boolean, angle: number, distance: number, weight: number }} candidate Input candidate supplying `distance`, `angle`, `connected`.
     * @param {{ segment: unknown, reverse: boolean, samePatch: boolean, misoriented: boolean, connected: boolean, distance: number, angle: number, shift: number, weight: number }} best Input best supplying `distance`, `angle`, `connected`.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #winsPriority(candidate, best) {
        const gain = (!candidate.connected && candidate.distance < best.distance ? 2 : 0) + (candidate.angle > best.angle ? 1 : 0)
        const loss = (!best.connected && candidate.distance > best.distance ? 2 : 0) + (candidate.angle < best.angle ? 1 : 0)
        return candidate.weight + gain > best.weight + loss
    }

    /**
     * Tests both directions of every remaining segment using the weights in shell wire collection.
     * @param {unknown} segments Segments used by the operation.
     * @param {{ edge: unknown, vertex: unknown, point: unknown[], tolerance: unknown, direction: unknown }|undefined} end Input end supplying `point`, `vertex`, `patch`.
     * @param {boolean} canClose Whether to can close.
     * @param {unknown} uResolution U resolution used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {{ segment: unknown, reverse: boolean, samePatch: boolean, misoriented: boolean, connected: boolean, distance: number, angle: number, shift: number, weight: number }|null} Value, or null when unavailable.
     */
    static #nextSegment(segments, end, canClose, uResolution, period) {
        let best = null
        for (const segment of segments) {
            if (segment.orientation === CylinderWireComposition.#INTERNAL) {
                continue
            }
            const samePatch = CylinderPatchIndices.same(segment.chains[0].patch, end.patch)
            if (!samePatch && (canClose || best?.samePatch)) {
                continue
            }
            for (const reverse of [false, true]) {
                const edge = reverse ? segment.chains.at(-1) : segment.chains[0]
                const point = CylinderCompositionVertices.occurrenceEndpoint(edge, reverse)
                if (CylinderCompositionVertices.replacedVertex(point.vertex) !== end.vertex) {
                    continue
                }
                const misoriented = segment.orientation === (reverse ? CylinderWireComposition.#REVERSED : CylinderWireComposition.#FORWARD)
                if (edge.physical === end.edge.physical) {
                    if (!best && !canClose) {
                        best = {
                            segment,
                            reverse,
                            samePatch,
                            misoriented,
                            connected: true,
                            distance: Infinity,
                            angle: -Math.PI,
                            shift: 0,
                            weight: (samePatch ? 16 : 0) + 8 + (misoriented ? 0 : 4)
                        }
                    }
                    continue
                }
                const tangent = CylinderWireComposition.#segmentTangent(CylinderWireComposition.#orientedChains(segment.chains, reverse), false)
                const shift = CylinderCutEvents.periodicShift(tangent.point[0], end.point[0], period)
                const uv = [tangent.point[0] + shift, tangent.point[1]]
                const connected = CylinderCompositionVertices.coincideAtResolution(end.point, uv, uResolution, Math.max(tangent.tolerance, end.vertex.tolerance))
                const dx = uv[0] - end.point[0],
                    dy = uv[1] - end.point[1]
                let angle = Math.PI
                if (segment.short <= 0) {
                    angle = PlanarWireExplorer.wireVectorAngle(end.direction, tangent.direction)
                    if (Math.PI - angle < 1e-12) {
                        angle = 0
                    }
                }
                const candidate = {
                    segment,
                    reverse,
                    samePatch,
                    misoriented,
                    shift,
                    connected,
                    angle,
                    distance: dx * dx + dy * dy,
                    weight: (samePatch ? 16 : 0) + (connected ? 4 : 0) + (misoriented ? 0 : 8)
                }
                if (!best || CylinderWireComposition.#winsPriority(candidate, best)) {
                    best = candidate
                }
            }
        }
        return best
    }

    /**
     * Attaches point-like residual edges at the closest occurrence of the same physical vertex on a compatible patch.
     * @param {unknown} segments Segments used by the operation.
     * @param {{ chains: unknown, patch: unknown }[]} wires Wires in face traversal order.
     * @returns {void}
     */
    static #attachShortSegments(segments, wires) {
        for (const segment of segments) {
            if (segment.short !== 1 || segment.orientation === CylinderWireComposition.#INTERNAL || segment.orientation === CylinderWireComposition.#EXTERNAL) {
                continue
            }
            const first = CylinderCompositionVertices.occurrenceEndpoint(segment.chains[0], false)
            let best = null
            for (const wire of wires) {
                const samePatch = CylinderPatchIndices.same(wire.patch, segment.chains[0].patch)
                if (!samePatch && best?.samePatch) {
                    continue
                }
                for (const [index, chain] of wire.chains.entries()) {
                    const point = CylinderCompositionVertices.occurrenceEndpoint(chain, false)
                    if (CylinderCompositionVertices.replacedVertex(point.vertex) !== CylinderCompositionVertices.replacedVertex(first.vertex)) {
                        continue
                    }
                    const dx = point.uv[0] - first.uv[0],
                        dy = point.uv[1] - first.uv[1]
                    const distance = dx * dx + dy * dy
                    if (!best || (samePatch && !best.samePatch) || distance < best.distance) {
                        best = { wire, index, samePatch, distance }
                    }
                }
            }
            if (best) {
                best.wire.chains.splice(best.index, 0, ...segment.chains)
            } else {
                wires.push({ chains: segment.chains.slice(), patch: segment.chains[0].patch })
            }
        }
    }
}
