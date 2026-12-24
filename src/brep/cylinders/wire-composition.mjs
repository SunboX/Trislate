import { CylinderCutEvents, CylinderPatchIndices } from './patch-cuts.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { PlanarWireExplorer } from '../planar/wires/wire-explorer.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from '../../mesh/sampler/periodic/seam-edge-sampling.mjs'
import { combineOrderedVertices } from '../topology/wires/wire-vertices.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'

/** Allocates and reuses working vertices while composing cylindrical wires. */
export class CylinderCompositionVertices {
    static #COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Resolves the last topology replacement copy of a physical vertex without conflating points at identical UVs.
     * @param {object} node Input node supplying `replacement`.
     * @returns {unknown} Value produced by the current operation.
     */
    static replacedVertex(node) {
        while (node.replacement) {
            node = node.replacement
        }
        return node
    }

    /**
     * Reads the oriented first or last endpoint of an increasing-range 2D curve.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `samples`, reversed.
     * @param {boolean} last Last flag in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static occurrenceEndpoint(chain, last) {
        const reversed = chain.reversed
        return reversed === Boolean(last) ? chain.samples[0] : chain.samples.at(-1)
    }

    /**
     * Applies squared 3D distance in component order.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static squaredDistance(a, b) {
        const dx = a[0] - b[0]
        const dy = a[1] - b[1]
        const dz = a[2] - b[2]
        return dx * dx + dy * dy + dz * dz
    }

    /**
     * The coincidence test floors both resolution products at the 2D intersection tolerance.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @param {number} uResolution U resolution used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {boolean} Whether the operation succeeds.
     */
    static coincideAtResolution(a, b, uResolution, tolerance) {
        return Math.abs(a[0] - b[0]) <= Math.max(1e-10, uResolution * tolerance) && Math.abs(a[1] - b[1]) <= Math.max(1e-10, tolerance)
    }

    /**
     * Allocates cut children and shared vertices once per physical source edge inside this shell assembly patch.
     * @param {object} settings Meshing settings for the current face or occurrence with `vertexToleranceById`, `edgeToleranceById`, `lengthUnitScale`.
     * @returns {object[]} Cylindrical composition registry.
     */
    static createCylindricalCompositionRegistry(settings) {
        const nodes = new Map(),
            curves = new Map(),
            scale = settings.lengthUnitScale
        const scope = settings.generatedShapeIds ?? { nextId: 0 }
        if (!scope.initialized || scope.lastVertices !== settings.vertexToleranceById) {
            for (const id of settings.vertexToleranceById.keys()) {
                scope.nextId = Math.min(scope.nextId, id)
            }
            for (const id of settings.edgeToleranceById.keys()) {
                scope.nextId = Math.min(scope.nextId, id)
            }
            scope.initialized = true
            scope.lastVertices = settings.vertexToleranceById
        }
        /**
         * Creates a shared vertex in the working coordinates used for comparison and edge discretization.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @param {number} tolerance Comparison tolerance in the same space as the tested values.
         * @returns {{ id: number, point: unknown, position: number[], tolerance: unknown }} Value.
         */
        function fresh(point, tolerance) {
            const position = WorkingPoint.retain(
                point.map((v) => v / scale),
                point,
                scale
            )
            return { id: --scope.nextId, point, position, tolerance }
        }
        return {
            fresh,
            nodes,
            /**
             * Reserves an identity below the current topology transfer’s source and generated IDs.
             * @returns {number} Value.
             */
            allocateId() {
                return --scope.nextId
            },
            /**
             * Returns a shared physical source endpoint in working units, or the vertex that it has been joined with.
             * @param {number} id Vertex ID.
             * @param {number[]} xyz Position in document units.
             * @returns {{id: number, point: number[], position: number[], tolerance: number}} Vertex.
             */
            original(id, xyz) {
                if (!nodes.has(id)) {
                    nodes.set(id, {
                        id,
                        point: WorkingPoint.read(xyz, scale) ?? xyz.map((v) => v * scale),
                        position: xyz,
                        tolerance: Math.max(CylinderCompositionVertices.#COINCIDENCE_TOLERANCE, (settings.vertexToleranceById.get(id) ?? 0) * scale)
                    })
                }
                return CylinderCompositionVertices.replacedVertex(nodes.get(id))
            },
            /**
             * Shares a child for each actual source edge and physical 3D curve interval.
             * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
             * @param {unknown} sourceDomain Source domain used by the operation.
             * @param {number[]} domain Admissible parameter range for the operation.
             * @param {unknown} endpoints Endpoints used by the operation.
             * @param {unknown} cut Cut used by the operation.
             * @returns {unknown} Value produced by the current operation.
             */
            physical(edge, sourceDomain, domain, endpoints, cut) {
                let pieces = curves.get(edge.id)
                if (!pieces) {
                    curves.set(edge.id, (pieces = []))
                }
                let piece = pieces.find((p) => p.domain.every((v, i) => v === domain[i]))
                if (!piece) {
                    piece = {
                        id: cut ? --scope.nextId : edge.id,
                        sourceEdge: edge,
                        sourceDomain,
                        domain,
                        endpoints,
                        tolerance: Math.max(CylinderCompositionVertices.#COINCIDENCE_TOLERANCE, (settings.edgeToleranceById.get(edge.id) ?? 0) * scale)
                    }
                    pieces.push(piece)
                }
                return piece
            },
            /**
             * Creates two stored pcurve banks on a single physical meridian topology record.
             * @param {object} a First operand with `v`, `vertex`.
             * @param {object} b Second operand with `v`, `vertex`.
             * @param {unknown[]} patch Patch used by the operation.
             * @returns {object[]} Value.
             */
            seam(a, b, patch) {
                const domain = [a.v, b.v],
                    pcurve = { type: 'line', origin: [patch[0], 0, 0], direction: [0, 1, 0], domain }
                const physical = {
                    id: --scope.nextId,
                    seam: true,
                    domain,
                    tolerance: CylinderCompositionVertices.#COINCIDENCE_TOLERANCE,
                    endpoints: [CylinderCompositionVertices.replacedVertex(a.vertex), CylinderCompositionVertices.replacedVertex(b.vertex)]
                }
                const edge = {
                    id: physical.id,
                    physicalEdgeIdentity: physical,
                    curveMatchesEdgeOrientation: true,
                    startVertexId: physical.endpoints[0].id,
                    endVertexId: physical.endpoints[1].id
                }
                const samples = domain.map((p, i) => ({
                    pcurve,
                    parameter: p,
                    uv: CylinderCutEvents.valueOnPcurve(pcurve, p),
                    vertex: physical.endpoints[i],
                    computedVertexId: physical.endpoints[i].id,
                    position: physical.endpoints[i].position
                }))
                return { edge, physical, pcurve, domain, patch: [1, 1], reversed: false, samples }
            }
        }
    }
}

/** Collects and splits wires for cylindrical surface composition. */
class CylinderWireComposition {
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

/** Collects compatible cylindrical wires and tracks dispatched parameter ranges. */
export class CylinderCompositionGraph {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
    static #COINCIDENCE_TOLERANCE = 1e-7

    /**
     * Compares the squared point-to-vertex distance directly to avoid rounding the square root.
     * @param {unknown} curvePoint Curve point used by the operation.
     * @param {unknown} vertexPoint Vertex point used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {boolean} Whether the operation succeeds.
     */
    static curveWithinTolerance(curvePoint, vertexPoint, tolerance) {
        return CylinderCompositionVertices.squaredDistance(curvePoint, vertexPoint) <= tolerance * tolerance
    }

    /**
     * Copies each complete curve representation onto its trimmed patch.
     * Each physical edge has one copy. The copy operation recomputes both
     * bounds, even with the default fractions 0 and 1, independently on each 3D curve and 2D curve.
     * @param {object[][]} groups Forward patch wires with their assigned pcurves.
     * @returns {void}
     */
    static copyDispatchedCylinderRanges(groups) {
        const copiedEdges = new Set()
        for (const wire of groups) {
            for (const chain of wire) {
                const { physical, pcurve } = chain
                if (!copiedEdges.has(physical)) {
                    // An iso seam has only a pcurve here. Its 3D curve is built on that copied range.
                    physical.domain = CylinderCompositionGraph.#copyWholeRange(chain.curve ?? pcurve, physical.domain, physical)
                    copiedEdges.add(physical)
                }
                const domain = CylinderCompositionGraph.#copyWholeRange(pcurve.workingUnitPcurve ?? pcurve, chain.domain, physical)
                if (domain === chain.domain) {
                    continue
                }
                chain.domain = domain
                chain.samples = chain.samples.map((sample, index) => ({
                    ...sample,
                    parameter: domain[index],
                    uv: CylinderCutEvents.valueOnPcurve(pcurve, domain[index])
                }))
            }
        }
    }

    /**
     * Gives the ends of neighboring edges one vertex. A file can state separate vertices for them, and only wires that share their
     * vertices with the seam can be collected.
     * @param {{chains: {edge: object, reversed: boolean}[]}[]} wires Wires with their edges in traversal order.
     * @param {{modelPrecision?: number, lengthUnitScale: number}} settings Precision of the model and working units per document unit.
     * @param {{original: Function, fresh: Function}} registry Vertices of this composition. Joined vertices refer to their common one.
     * @returns {void}
     */
    static connectWires(wires, settings, registry) {
        const maximum = Math.max(1, (settings.modelPrecision ?? 0) * settings.lengthUnitScale)
        /**
         * Finds the vertex at one end of an edge.
         * @param {{edge: object, reversed: boolean}} chain Edge in the direction of its wire.
         * @param {boolean} last Whether the end is meant instead of the start.
         * @returns {{id: number, point: number[], tolerance: number}} Vertex in working units.
         */
        const readVertex = ({ edge, reversed }, last) => {
            const endpoints = CylinderCompositionGraph.#sourceEndpoints(edge)
            return registry.original(...endpoints[reversed === last ? 0 : 1])
        }
        for (const { chains } of wires) {
            for (let index = chains.length - 1; index >= 0; index -= 1) {
                const first = readVertex(chains.at(index - 1), true)
                const second = readVertex(chains[index], false)
                if (first === second) {
                    continue
                }
                const gap = Math.sqrt(CylinderCompositionVertices.squaredDistance(first.point, second.point))
                if (gap === 0) {
                    // The file repeats the vertex. A closed edge keeps its own one.
                    if (second === readVertex(chains[index], true)) {
                        first.replacement = second
                    } else {
                        second.replacement = first
                    }
                } else if (gap <= maximum) {
                    const { point, tolerance } = combineOrderedVertices(first, second, gap)
                    first.replacement = second.replacement = registry.fresh(point, tolerance)
                }
            }
        }
    }

    /**
     * Applies grid splitting, wire splitting and shell wire collection before any polygon discretization.
     * @param {object[]} wires Wires in face traversal order.
     * @param {unknown} frame Frame used by the operation.
     * @param {number} uResolution U resolution used by the operation.
     * @param {number[]} patch Patch used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {object[]} registry Input registry supplying `nodes`.
     * @returns {{ groups: unknown[], inverted: boolean, snapped: unknown, seams: unknown[], split: unknown, vertexReplacements: Map<unknown, unknown> }} Cylindrical composition.
     */
    static collectCylindricalComposition(wires, frame, uResolution, patch, settings, registry) {
        const split = wires.map((wire) => CylinderCompositionGraph.#splitWire(wire, patch, frame, uResolution, registry, settings))
        const seams = CylinderCompositionGraph.#buildCuttingSeams(split, patch, settings, registry)
        const { groups, inverted } = CylinderWireComposition.collectWires(CylinderWireComposition.breakWires(split, seams), frame, uResolution, patch[1] - patch[0])
        for (const group of groups) {
            for (const chain of group) {
                for (const sample of chain.samples) {
                    const vertex = CylinderCompositionVertices.replacedVertex(sample.vertex)
                    sample.computedVertexId = vertex.id
                    sample.position = vertex.position
                    sample.workingPosition = vertex.point
                }
                chain.physical.endpoints = chain.physical.endpoints.map(CylinderCompositionVertices.replacedVertex)
            }
        }
        const vertexReplacements = new Map([...registry.nodes].filter(([, v]) => v.replacement).map(([id, v]) => [id, CylinderCompositionVertices.replacedVertex(v)]))
        return { groups, inverted, snapped: split.some((wire) => wire.snapped), seams, split, vertexReplacements }
    }

    /**
     * Collects source vertices in the increasing parameter direction of the physical STEP curve.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `startVertexId`, `start`, `endVertexId`.
     * @returns {unknown[][]} Value.
     */
    static #sourceEndpoints(edge) {
        const endpoints = [
            [edge.startVertexId, edge.start],
            [edge.endVertexId, edge.end]
        ]
        return edge.curveMatchesEdgeOrientation === false ? endpoints.reverse() : endpoints
    }

    /**
     * Tests the two different 3D predicates and the midpoint before the final UV-coincidence test.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve.
     * @param {object} candidate Input candidate supplying `vertex`, `uv`, `parameter`.
     * @param {{ parameter: unknown, uv: number[], point: number[] }} cut Input cut supplying `point`, `parameter`, `uv`.
     * @param {unknown} curvePoint Curve point used by the operation.
     * @param {unknown} frame Frame used by the operation.
     * @param {{ period: number, uResolution: unknown, maxTolerance: number }} context Context retained across evaluations of this operation.
     * @returns {{ vertex: unknown, sameUv: boolean }|null} Value, or null when unavailable.
     */
    static #checkCutAtEndpoint(chain, candidate, cut, curvePoint, frame, context) {
        const tolerance = Math.min(context.maxTolerance, candidate.vertex.tolerance)
        if (Math.sqrt(CylinderCompositionVertices.squaredDistance(cut.point, candidate.vertex.point)) > tolerance) {
            return null
        }
        // The curve check compares squared distances. Surface checks on either side compare distances after taking the square root.
        const curveTolerance = tolerance + 2 * CylinderCompositionGraph.#COINCIDENCE_TOLERANCE
        if (!CylinderCompositionGraph.curveWithinTolerance(curvePoint, candidate.vertex.point, curveTolerance)) {
            return null
        }
        const middle = CylinderCutEvents.valueOnPcurve(chain.pcurve, 0.5 * (cut.parameter + candidate.parameter))
        if (Math.sqrt(CylinderCompositionVertices.squaredDistance(candidate.point, AnalyticGeometry.evaluateSurface(frame, middle).position)) > tolerance) {
            return null
        }
        const uResolution = Math.min(context.uResolution, context.period / 3 / tolerance)
        const sameUv =
            CylinderCompositionVertices.coincideAtResolution(candidate.uv, cut.uv, uResolution, tolerance) &&
            CylinderCompositionVertices.coincideAtResolution(candidate.uv, middle, uResolution, tolerance)
        return { vertex: candidate.vertex, sameUv }
    }

    /**
     * Recovers the periodic basis range independently for each representation of the edge.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `periodic`.
     * @param {unknown} range Parameter interval used by the evaluation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #placeCopiedCurveRange(curve, range) {
        if (curve.type === 'circle' || curve.type === 'ellipse') {
            return PeriodicReplacementRange.placeRange(range, [0, PERIOD])
        }
        if (curve.type !== 'bspline_curve' || curve.periodic !== true) {
            return range
        }
        const { degree, knotVector } = curve
        return PeriodicReplacementRange.placeRange(range, [knotVector[degree], knotVector[knotVector.length - degree - 1]])
    }

    /**
     * Copies the full parameter interval without changing the underlying curve's basis or knots.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {unknown} domain Admissible parameter range for the operation.
     * @param {object} physical Input physical supplying `sharedParameter`.
     * @returns {unknown} Value produced by the current whole range.
     */
    static #copyWholeRange(curve, domain, physical) {
        const [first, last] = domain
        const length = last - first
        const copied = [first + 0 * length, first + length]
        const placed = CylinderCompositionGraph.#placeCopiedCurveRange(curve, copied)
        if (placed !== copied) {
            physical.sharedParameter = false
        }
        return Object.is(placed[0], first) && Object.is(placed[1], last) ? domain : placed
    }

    /**
     * Stores one oriented child. The 2D curve can retain a different periodic origin until edge range alignment.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, reversed, `domain`.
     * @param {unknown} from From used by the operation.
     * @param {{ vertex: unknown, parameter: unknown, uv: number[], point: number[] }|undefined} to To used by the operation.
     * @param {unknown} side Side used by the operation.
     * @param {number[]} initial Initial used by the operation.
     * @param {object} wire Wire with edge occurrences in traversal order with `bound`.
     * @param {object} registry Input registry supplying `physical`.
     * @param {boolean} cut Whether to cut.
     * @returns {object} Occurrence.
     */
    static #copyOccurrence(chain, from, to, side, initial, wire, registry, cut) {
        const [low, high] = chain.reversed ? [to, from] : [from, to]
        const parent = chain.domain
        const transferred = chain.transfer.range
        let domain = parent
        let physicalDomain = transferred
        let placed = false
        if (cut) {
            const span = parent[1] - parent[0]
            const fractions = [(low.parameter - parent[0]) / span, (high.parameter - parent[0]) / span]
            const copied2d = fractions.map((alpha) => parent[0] + alpha * span)
            const copied3d = fractions.map((alpha) => transferred[0] + alpha * (transferred[1] - transferred[0]))
            domain = CylinderCompositionGraph.#placeCopiedCurveRange(chain.pcurve.workingUnitPcurve ?? chain.pcurve, copied2d)
            physicalDomain = CylinderCompositionGraph.#placeCopiedCurveRange(chain.curve, copied3d)
            placed = domain !== copied2d || physicalDomain !== copied3d
        }
        const physical = registry.physical(chain.edge, transferred, physicalDomain, [low.vertex, high.vertex], cut)
        // Edge range copy clears both flags when a range is placed on a periodic basis.
        if (placed) {
            physical.sharedParameter = false
        }
        const samples = [low, high].map(({ vertex }, index) => {
            const parameter = domain[index]
            return {
                pcurve: chain.pcurve,
                parameter,
                uv: CylinderCutEvents.valueOnPcurve(chain.pcurve, parameter),
                vertex,
                computedVertexId: vertex.id,
                position: vertex.position
            }
        })
        return { ...chain, physical, domain, samples, sourceBound: wire.bound, patch: CylinderPatchIndices.isOnCutSide(initial, side) }
    }

    /**
     * Finds original junctions and interior intersections in occurrence order before replacing topology.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`.
     * @param {unknown[]} patch Patch used by the operation.
     * @returns {{ index: unknown, parameter: unknown, v: unknown }[]} Value.
     */
    static #intersectionsOnWire(wire, patch) {
        const events = []
        const period = patch[1] - patch[0]
        for (const [index, chain] of wire.chains.entries()) {
            const start = CylinderCompositionVertices.occurrenceEndpoint(chain, false)
            const end = CylinderCompositionVertices.occurrenceEndpoint(chain, true)
            if (index > 0) {
                const previous = CylinderCompositionVertices.occurrenceEndpoint(wire.chains[index - 1], true)
                const v = CylinderCutEvents.junctionEvent(start.uv, previous.uv, patch[0], period)
                if (v !== null) {
                    events.push({ index, parameter: start.parameter, v })
                }
            }
            // An edge that starts or ends on the seam meets it in a junction. Without such an end, each crossing counts, however close to
            // an end it is.
            const isDetached = ![start, end].some(({ uv }) => CylinderCutEvents.isOnSeam(uv, patch[0], period))
            const hits = CylinderSplineCuts.resolvePeriodicPcurveIntersections(chain.pcurve, chain.domain, patch[0], period, isDetached)
            hits.sort((a, b) => (chain.reversed ? b.parameter - a.parameter : a.parameter - b.parameter))
            for (const hit of hits) {
                events.push({ index, parameter: Math.min(chain.domain[1], Math.max(chain.domain[0], hit.parameter)), v: hit.lineParameter })
            }
            if (index === wire.chains.length - 1) {
                const first = CylinderCompositionVertices.occurrenceEndpoint(wire.chains[0], false)
                const v = CylinderCutEvents.junctionEvent(end.uv, first.uv, patch[0], period)
                if (v !== null) {
                    events.push({ index, parameter: end.parameter, v })
                }
            }
        }
        // Wire splitting along a line removes the later duplicate at the identical source parameter or at an adjacent physical junction.
        for (let cursor = 0; cursor < events.length && events.length > 1;) {
            const event = events[cursor],
                previous = events.at(cursor - 1)
            const sameEdge = event.index === previous.index && Math.abs(event.parameter - previous.parameter) < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE
            const consecutive = wire.chains.length === 1 || event.index === (previous.index + 1) % wire.chains.length
            const atJoin =
                consecutive &&
                Math.abs(previous.parameter - CylinderCompositionVertices.occurrenceEndpoint(wire.chains[previous.index], true).parameter) < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE &&
                Math.abs(event.parameter - CylinderCompositionVertices.occurrenceEndpoint(wire.chains[event.index], false).parameter) < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE
            if (sameEdge || atJoin) {
                events.splice(cursor, 1)
            } else {
                cursor++
            }
        }
        return events
    }

    /**
     * Runs wire splitting in source-edge order, retaining the previous actual cut vertex, its tolerance, and the sequence of segment side codes.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`.
     * @param {unknown[]} patch Patch used by the operation.
     * @param {unknown} frame Frame used by the operation.
     * @param {unknown} uResolution U resolution used by the operation.
     * @param {object} registry Input registry supplying `original`, `fresh`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `modelPrecision`, `edgeToleranceById`.
     * @returns {{ events: unknown, pieces: unknown[], snapped: boolean, replacements: Map<unknown, unknown> }} Value.
     */
    static #splitWire(wire, patch, frame, uResolution, registry, settings) {
        const context = {
            period: patch[1] - patch[0],
            uResolution,
            maxTolerance: Math.max(1, (settings.modelPrecision ?? 0) * settings.lengthUnitScale)
        }
        for (const chain of wire.chains) {
            chain.transfer = transferParametricEdge(chain.edge, settings, chain.curve)
            const ends = CylinderCompositionGraph.#sourceEndpoints(chain.edge)
            chain.samples = chain.samples.map((sample, index) => {
                const [id, position] = ends[index]
                const vertex = registry.original(id, position)
                return { ...sample, vertex, computedVertexId: id, position, point: AnalyticGeometry.evaluateSurface(frame, sample.uv).position }
            })
        }
        const events = CylinderCutEvents.classify(CylinderCompositionGraph.#intersectionsOnWire(wire, patch), wire, patch, uResolution, settings)
        const codes = []
        for (const [index, event] of events.entries()) {
            codes.push(event.after)
            if (event.index === events.at(index - 1).index) {
                codes.push(event.before)
            }
        }
        const initial = CylinderPatchIndices.forWire(wire.chains, patch)
        const pieces = []
        const replacements = new Map()
        let cursor = 0,
            snapped = false
        for (const [index, chain] of wire.chains.entries()) {
            const firstPiece = pieces.length
            const start = cursor
            while (cursor < events.length && events[cursor].index === index) {
                cursor++
            }
            const from = CylinderCompositionVertices.occurrenceEndpoint(chain, false),
                last = CylinderCompositionVertices.occurrenceEndpoint(chain, true)
            const [first3d, last3d] = chain.reversed ? chain.transfer.range.toReversed() : chain.transfer.range
            let previous = from,
                side = codes.at(start - 1),
                cut = false
            for (let j = start; j < cursor; j++) {
                const event = events[j]
                const parameter = event.parameter
                const atEnd = Math.abs(parameter - last.parameter) < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE
                if (!atEnd && Math.abs(parameter - previous.parameter) < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    event.vertex = previous.vertex
                    side = codes[j]
                    continue
                }
                let next,
                    sameEnd = atEnd
                if (!atEnd) {
                    const uv = CylinderCutEvents.valueOnPcurve(chain.pcurve, parameter)
                    const point = AnalyticGeometry.evaluateSurface(frame, uv).position
                    const candidate = { parameter, uv, point }
                    const projected = chain.transfer.value3d(
                        first3d + ((parameter - from.parameter) * (last3d - first3d)) / (last.parameter - from.parameter)
                    )
                    const endTest = CylinderCompositionGraph.#checkCutAtEndpoint(chain, last, candidate, projected, frame, context)
                    const adjacent = endTest ?? CylinderCompositionGraph.#checkCutAtEndpoint(chain, previous, candidate, projected, frame, context)
                    if (adjacent?.sameUv) {
                        snapped = true
                        if (!endTest) {
                            event.vertex = previous.vertex
                            side = codes[j]
                            continue
                        }
                        sameEnd = true
                    }
                    if (!sameEnd) {
                        const edgeTolerance = Math.max(
                            CylinderCompositionGraph.#COINCIDENCE_TOLERANCE,
                            (settings.edgeToleranceById.get(chain.edge.id) ?? 0) * settings.lengthUnitScale
                        )
                        const vertex = adjacent?.vertex ?? registry.fresh(point, edgeTolerance)
                        next = { ...candidate, vertex }
                    }
                }
                if (j > start) {
                    side = codes[j - 1]
                }
                if (sameEnd) {
                    for (let k = j; k < cursor; k++) {
                        events[k].vertex = last.vertex
                    }
                    break
                }
                event.vertex = next.vertex
                pieces.push(CylinderCompositionGraph.#copyOccurrence(chain, previous, next, side, initial, wire, registry, true))
                cut = true
                previous = next
                side = codes[j]
            }
            pieces.push(CylinderCompositionGraph.#copyOccurrence(chain, previous, last, side, initial, wire, registry, cut))
            if (cut) {
                // Register the child wire in the topology replacement map
                // using the forward order of the parent.
                const children = pieces.slice(firstPiece)
                replacements.set(chain.edge.id, chain.reversed ? children.reverse() : children)
            }
        }
        return { events, pieces, snapped, replacements }
    }

    /**
     * Forms external segments in V parameter order, combining coincident physical vertices when the parity loop allows it.
     * @param {object[]} wires Wires in face traversal order with `flatMap`.
     * @param {unknown} patch Patch used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `modelPrecision`, `lengthUnitScale`.
     * @param {object} registry Input registry supplying `seam`, `fresh`.
     * @returns {unknown} Value produced by the current cutting seams.
     */
    static #buildCuttingSeams(wires, patch, settings, registry) {
        const seams = []
        const maxTolerance = Math.max(1, (settings.modelPrecision ?? 0) * settings.lengthUnitScale)
        for (const { previous, current, mayMerge } of CylinderCutEvents.intervals(wires.flatMap((wire) => wire.events))) {
            const first = CylinderCompositionVertices.replacedVertex(previous.vertex),
                second = CylinderCompositionVertices.replacedVertex(current.vertex)
            const distanceSquared = CylinderCompositionVertices.squaredDistance(first.point, second.point)
            const firstTolerance = Math.min(first.tolerance, maxTolerance),
                secondTolerance = Math.min(second.tolerance, maxTolerance)
            const merge =
                current.v - previous.v < CylinderCompositionGraph.#PARAMETRIC_COINCIDENCE_TOLERANCE ||
                (mayMerge && (distanceSquared <= firstTolerance * firstTolerance || distanceSquared <= secondTolerance * secondTolerance))
            if (!merge) {
                seams.push(registry.seam(previous, current, patch))
            } else if (first !== second) {
                const combined = combineOrderedVertices(first, second, Math.sqrt(distanceSquared))
                const vertex = registry.fresh(combined.point, combined.tolerance)
                first.replacement = second.replacement = vertex
            }
        }
        return seams
    }
}

const PERIOD = 2 * Math.PI
