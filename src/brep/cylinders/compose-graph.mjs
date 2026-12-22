import { CylinderWireComposition } from './compose-wires.mjs'
import { CylinderPatchIndices } from './patch-indices.mjs'
import { CylinderCutEvents } from './cut-events.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from '../../mesh/sampler/periodic/replacement-range.mjs'
import { CylinderCompositionVertices } from './composition-vertices.mjs'
import { combineOrderedVertices } from '../topology/wires/connected-wire-vertices.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'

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
            const hits = CylinderSplineCuts.resolvePeriodicPcurveIntersections(chain.pcurve, chain.domain, patch[0], period)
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
