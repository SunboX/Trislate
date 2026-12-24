import {
    PeriodicOwnerWalk,
    PeriodicCircleSeam,
    PeriodicReplacementRange,
    PeriodicWireTopology
} from '../../mesh/sampler/periodic/seam-edge-sampling.mjs'
import { resolvePeriodicMissingSeamEllipseCuts } from '../../mesh/sampler/periodic/seam-cuts.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CylinderCutEvents, CylinderPatchPcurves, buildClassifierWire, classifyAllWireRoots } from './patch-cuts.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { reverseSharedEdgeOccurrence } from '../placement/shared-edge-replacements.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { describeLineNotch } from '../pcurves/pcurve-wire-repair.mjs'
import { combineOrderedVertices } from '../topology/wires/wire-vertices.mjs'
import { CylinderCompositionGraph, CylinderCompositionVertices } from './wire-composition.mjs'
import { WirePcurveSupport } from '../../mesh/sampler/pcurves/wire-pcurves.mjs'
import { PeriodicSeam } from '../../mesh/sampler/periodic/missing-seam.mjs'
import { resolveFaceWireOrientations } from '../topology/faces/face-bounds.mjs'
import { adjustPeriodicParameterRange } from '../curves/curve-transfer.mjs'
import { StepMeshingScope } from '../transfer/step-meshing-scope.mjs'

/** Identifies shared edge replacements that the current cylindrical patch cannot publish. */
class SharedCylinderBand {
    /**
     * Checks whether a single-patch composition still depends on a shell-wide edge replacement.
     * Topology replacement presents each physical child on all of its incident faces. A local cut
     * on a shared edge must reach the other owners with their own pcurves and polygon allocation order.
     * @param {{id: number, surface: object}} face Owner of the current cylindrical patch.
     * @param {{split: {pieces: {edge: object, curve: object, physical: object, pcurve: object}[]}[]}} graph Physical intervals from shell assembly.
     * @param {object} settings Transfer units, tolerances and the ordered owner schedule for these shared edges.
     * @returns {boolean} Whether the shared-edge schedule must complete before this patch can be discretized.
     */
    static hasDeferredSharedCylinderCuts(face, graph, settings) {
        const seen = new Set()
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        const options = { includeStages: true, preparedOwners: PeriodicOwnerWalk.begin(surface, settings) }
        for (const { pieces } of graph.split) {
            for (const chain of pieces) {
                const { edge, curve, physical } = chain
                if (seen.has(edge.id) || !SharedCylinderBand.#isShared(edge, face, settings)) {
                    continue
                }
                seen.add(edge.id)
                const localCut = physical.id !== edge.id
                if (curve.type === 'circle') {
                    const schedule = PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings, options)
                    if (schedule?.stages.some((stage) => stage.cuts.length && (localCut || stage.faceId !== face.id))) {
                        return true
                    }
                } else if (curve.type === 'ellipse') {
                    const { cuts } = resolvePeriodicMissingSeamEllipseCuts(edge, curve, settings)
                    if (cuts.some((cut) => localCut || cut.faceId !== face.id)) {
                        return true
                    }
                } else if (curve.type === 'bspline_curve' || (curve.type === 'line' && chain.pcurve.type === 'bspline_curve')) {
                    const cuts = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, physical.sourceDomain, settings)
                    if (cuts.some((cut) => localCut || cut.faceId !== face.id)) {
                        return true
                    }
                } else if (curve.type === 'line' && chain.pcurve.type === 'line' && localCut) {
                    // splitPeriodicCylinderWires handles this exact straight 2D curve intersection.
                    return true
                }
            }
        }
        return false
    }

    /**
     * Compares the original signed physical edge incidence, independent of wire or shape order.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `sourceEdgeId`, `id`.
     * @param {object} face Transferred face or face occurrence being processed with `id`.
     * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
     * @returns {boolean} Whether the input meets the shared condition.
     */
    static #isShared(edge, face, settings) {
        return settings.edgeOwnerSamplingInputs?.get(edge.sourceEdgeId ?? edge.id)?.some((owner) => owner.faceId !== face.id) === true
    }
}

/**
 * Suppresses a retracing 2D curve notch before missing seam repair chooses either winding wire.
 * @param {unknown} wires Wires in face traversal order.
 * @param {unknown} frame Frame used by the operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `workingRepairPrecision`, `lengthUnitScale`.
 * @param {object[]} registry Input registry supplying `fresh`, `original`, `allocateId`.
 * @returns {Map<unknown, unknown>} Value.
 */
function repairCylindricalWireNotches(wires, frame, settings, registry) {
    const minTolerance = Math.min(1e-7, settings.workingRepairPrecision ?? Infinity)
    const representations = new Map()
    const scale = settings.lengthUnitScale
    for (const wire of wires) {
        for (let index = 0; index < wire.chains.length && wire.chains.length > 2; index++) {
            const previous = (index + wire.chains.length - 1) % wire.chains.length
            const first = wire.chains[previous]
            const second = wire.chains[index]
            if (first.pcurve.type !== 'line' || second.pcurve.type !== 'line') {
                continue
            }
            const left = describe(first)
            const right = describe(second)
            const found = describeLineNotch(left, right, minTolerance)
            if (!found) {
                continue
            }
            const kept = found.shortSecond ? first : second
            const removed = found.shortSecond ? second : first
            const physical = found.shortSecond ? left : right
            const discarded = found.shortSecond ? right : left
            const from = physical.range[kept.reversed ? 1 : 0]
            const to = physical.range[kept.reversed ? 0 : 1]
            const cut = found.parameter
            if (Math.abs((found.shortSecond ? to : from) - cut) <= 1e-9) {
                continue
            }
            if (Math.abs((found.shortSecond ? from : to) - cut) <= 1e-9) {
                const a = left.vertices[0],
                    b = right.vertices[1]
                const shared = combine(a, b)
                const survivor = copyDummySeamEdge(second, right, shared)
                record(first, [reverseSharedEdgeOccurrence(survivor)])
                record(second, [survivor])
                wire.chains = wire.chains.filter((_, i) => i !== index && i !== previous)
                index = -1
                continue
            }
            const fresh = registry.fresh(AnalyticGeometry.evaluateSurface(frame, CylinderCutEvents.valueOnPcurve(kept.pcurve, cut)).position, 1e-7)
            const endpoint = discarded.vertices[found.shortSecond ? 1 : 0]
            const shared = found.shortSecond ? combine(fresh, endpoint) : combine(endpoint, fresh)
            const retained = found.shortSecond
                ? piece(kept, [from, cut], [physical.vertices[0], shared])
                : piece(kept, [cut, to], [shared, physical.vertices[1]])
            const overlap = found.shortSecond
                ? piece(kept, [cut, to], [shared, physical.vertices[1]])
                : piece(kept, [from, cut], [physical.vertices[0], shared])
            // Spurious seam repair copies its second edge with the combined end
            // vertex. The first edge is replaced by that same topology record reversed.
            const overlapForLong = found.shortSecond
                ? reverseSharedEdgeOccurrence(copyDummySeamEdge(removed, discarded, shared))
                : overlap.edge
            record(kept, found.shortSecond ? [retained.edge, overlapForLong] : [overlapForLong, retained.edge])
            record(removed, [reverseSharedEdgeOccurrence(overlapForLong)])
            const removeIndex = found.shortSecond ? index : previous
            const retainIndex = found.shortSecond ? previous : index
            wire.chains = wire.chains.map((chain, i) => (i === retainIndex ? retained : chain)).filter((_, i) => i !== removeIndex)
            index = -1
        }
    }
    return representations

    /**
     * Normalizes the replacement wire to the forward parent before topology replacement records it.
     * @param {object} source Input source supplying `edge`, reversed.
     * @param {unknown[]} pieces Input pieces supplying `toReversed`.
     * @returns {void}
     */
    function record(source, pieces) {
        representations.set(source.edge.id, {
            forward: true,
            physicalWire: true,
            pieces: source.reversed ? pieces.toReversed().map(reverseSharedEdgeOccurrence) : pieces
        })
    }

    /**
     * Copies the actual second curve and range of the coincident pair, including its transferred 3D curve interval.
     * @param {object} second Second operand with `domain`, reversed.
     * @param {{ id: unknown, curve: unknown, range: unknown, reversed: unknown, vertices: unknown[], value2d: (p: unknown) => number[] }} descriptor Input descriptor supplying `vertices`.
     * @param {unknown} merged Merged used by the operation.
     * @returns {unknown} Value produced by the current dummy seam edge.
     */
    function copyDummySeamEdge(second, descriptor, merged) {
        const vertices = descriptor.vertices
        const first = vertices[0].replacement ?? vertices[0]
        const orientedRange = second.reversed ? second.domain.toReversed() : second.domain
        return piece(second, orientedRange, [first, merged]).edge
    }

    /**
     * Supplies the existing planar UV notch projector with the occurrence and vertex data of this support.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with pcurve, reversed, `edge`.
     * @returns {{ id: unknown, curve: unknown, range: unknown, reversed: unknown, vertices: unknown[], value2d: (p: unknown) => number[] }} Value.
     */
    function describe(chain) {
        const edge = chain.edge
        const ends =
            edge.curveMatchesEdgeOrientation === false
                ? [
                      [edge.endVertexId, edge.end],
                      [edge.startVertexId, edge.start]
                  ]
                : [
                      [edge.startVertexId, edge.start],
                      [edge.endVertexId, edge.end]
                  ]
        const vertices = ends.map(([id, point]) => registry.original(id, point))
        return {
            id: edge.id,
            curve: chain.pcurve,
            range: chain.domain,
            reversed: chain.reversed,
            vertices: chain.reversed ? vertices.toReversed() : vertices,
            /**
             * Computes value2d for wire notches.
             * @param {unknown} p P used by the operation.
             * @returns {number[]} UV coordinates at the requested curve parameter.
             */
            value2d: (p) => CylinderCutEvents.valueOnPcurve(chain.pcurve, p)
        }
    }
    /**
     * Merges the two free vertices using the same rule as spurious seam repair.
     * @param {object} first First operand with `point`, `replacement`.
     * @param {object} second Second operand with `point`, `replacement`.
     * @returns {unknown} Value produced by the current operation.
     */
    function combine(first, second) {
        const d = first.point.map((v, i) => v - second.point[i])
        const info = combineOrderedVertices(first, second, Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]))
        const merged = registry.fresh(info.point, info.tolerance)
        first.replacement = second.replacement = merged
        return merged
    }
    /**
     * Retains the 3D curve and current 2D curve of a subinterval and its signed physical vertices.
     * @param {object} chain Ordered samples and parameter range for one edge occurrence with `curve`, `domain`, `edge`.
     * @param {number[]} orientedRange Input oriented range supplying `toReversed`.
     * @param {object[]} vertices Input vertices supplying `toReversed`.
     * @returns {object} Value.
     */
    function piece(chain, orientedRange, vertices) {
        const reversed = orientedRange[1] < orientedRange[0]
        const range = reversed ? orientedRange.toReversed() : orientedRange
        const fraction = range.map((u) => (u - chain.domain[0]) / (chain.domain[1] - chain.domain[0]))
        const spatial = transferParametricEdge(chain.edge, settings, chain.curve).range
        const domain = fraction.map((a) => chain.domain[0] + a * (chain.domain[1] - chain.domain[0]))
        let curveDomain = fraction.map((a) => spatial[0] + a * (spatial[1] - spatial[0]))
        if (chain.curve.type === 'circle' || chain.curve.type === 'ellipse') {
            curveDomain = PeriodicReplacementRange.placeRange(curveDomain, [0, 2 * Math.PI])
        } else if (chain.curve.type === 'bspline_curve' && chain.curve.periodic) {
            curveDomain = PeriodicReplacementRange.placeRange(curveDomain, chain.curve.domain)
        }
        const end = reversed ? vertices.toReversed() : vertices
        const parameterScale = ['line', 'parabola'].includes(chain.curve.type) ? scale : 1
        const edge = {
            ...chain.edge,
            id: registry.allocateId(),
            sourceEdgeId: chain.edge.sourceEdgeId ?? chain.edge.id,
            start: vertices[0].position,
            end: vertices[1].position,
            startVertexId: vertices[0].id,
            endVertexId: vertices[1].id,
            curveMatchesEdgeOrientation: !reversed,
            vertexTolerances: vertices.map((v) => v.tolerance / scale),
            workingParameterScale: scale,
            workingParameterRange: curveDomain,
            transferredParameterRange: curveDomain.map((v) => v / parameterScale)
        }
        WorkingPoint.retainEdgeVertices(
            edge,
            vertices.map((v) => v.point),
            scale
        )
        return {
            ...chain,
            edge,
            reversed,
            domain,
            samples: domain.map((parameter, i) => ({
                parameter,
                pcurve: chain.pcurve,
                uv: CylinderCutEvents.valueOnPcurve(chain.pcurve, parameter),
                position: end[i].position,
                computedVertexId: end[i].id,
                vertex: end[i]
            }))
        }
    }
}

const PERIOD = 2 * Math.PI

/**
 * Trims the cylinder to a single patch at its missing seam, then repairs its wires.
 * @param {object} face Transferred face with oriented edge occurrences in each bound.
 * @param {object} surface Cylinder in source units with its origin, frame and radius.
 * @param {object} settings Working-unit scale, tolerances and transferred edge ownership for this face.
 * @param {{entries: {edge: object, pcurve: import('./types.mjs').WorkingPcurve, domain: number[]}[]}|null} analyticContext Ordered stored pcurves from vertex tolerance repair.
 * @returns {object|null} Root-to-wire assignments, repaired pcurves, patch bounds and physical edge/vertex replacements, or null when this face needs no supported composition.
 */
export function composeCylindricalRailRoots(face, surface, settings, analyticContext) {
    if (surface?.type !== 'cylinder' || face.bounds.length < 2) {
        return null
    }
    const scale = settings.lengthUnitScale
    const uResolution = WirePcurveSupport.resolvePcurveResolution(surface, 0, 1 / scale, settings)
    const retained = PeriodicSeam.preparePeriodicMissingSeam(face, surface, PERIOD, { ...settings, includeSingleClosedRail: true })
    if (!Number.isFinite(retained.anchor)) {
        return null
    }
    const representationsByEdge = new Map()
    for(const entry of analyticContext?.entries ?? []) {
        const existing=representationsByEdge.get(entry.edge)
        if(existing) {
            existing.push(entry)
        } else {
            representationsByEdge.set(entry.edge,[entry])
        }
    }
    const wires = face.bounds.map((bound) => readComposedWire(bound, face, representationsByEdge))
    if (wires.some((wire) => !wire)) {
        return null
    }
    const workingSurface = { ...surface, radius: surface.radius * scale, origin: surface.origin.map((value) => value * scale) }
    const patch = adjustPeriodicParameterRange([retained.anchor, retained.anchor + PERIOD], [0, PERIOD])
    const registry = CylinderCompositionVertices.createCylindricalCompositionRegistry(settings)
    CylinderCompositionGraph.connectWires(wires, settings, registry)
    const notchReplacements = repairCylindricalWireNotches(wires, workingSurface, settings, registry)
    if (!PeriodicWireTopology.repairWireOrientations(wires, settings)) {
        return null
    }
    const surfaceBounds = CylinderPatchPcurves.rectangularBounds(wires, patch)
    const graph = CylinderCompositionGraph.collectCylindricalComposition(wires, workingSurface, uResolution, patch, settings, registry)
    const groups = graph.groups.map((chains) =>
        CylinderPatchPcurves.assign(
            chains.map((chain) => {
                if (!chain.physical.seam) {
                    return chain
                }
                const pcurve = { ...chain.pcurve, origin: [patch[chain.reversed ? 0 : 1], 0, 0] }
                return {
                    ...chain,
                    pcurve,
                    samples: chain.samples.map((sample) => ({ ...sample, pcurve, uv: CylinderCutEvents.valueOnPcurve(pcurve, sample.parameter) }))
                }
            }),
            patch
        )
    )
    for (const chain of graph.seams) {
        chain.physical.buildU = patch[1]
    }
    CylinderCompositionGraph.copyDispatchedCylinderRanges(groups)
    if (graph.inverted && groups.length === 1 && resolveFaceWireOrientations([buildClassifierWire(groups[0])])[0]) {
        groups[0] = reverseOccurrenceWire(groups[0])
    }
    const roots = classifyAllWireRoots(groups, Boolean(StepMeshingScope.getUnobservedGeometryState(surface)))
    if (
        roots.length === 1 &&
        !graph.snapped &&
        !graph.vertexReplacements.size &&
        !notchReplacements.size &&
        SharedCylinderBand.hasDeferredSharedCylinderCuts(face, graph, settings)
    ) {
        return null
    }

    // Each face in the resulting topology replacement shell receives its own second wire repair pass
    // before wire orientation correction determines the orientation of all of that face's stored wires.
    const repaired = []
    for (const root of roots) {
        const resident = new Map()
        for (const index of root) {
            for (const edge of groups[index]) {
                const orientations = resident.get(edge.physical) ?? 0
                resident.set(edge.physical, orientations | (edge.reversed ? 1 : 2))
            }
        }
        const closedPcurveEdgeIds = new Set(
            [...resident].filter(([physical, orientations]) => physical.seam && orientations === 3).map(([physical]) => physical.id)
        )
        const rootGroups = root.map((index) => CylinderPatchPcurves.repairWire(groups[index], surface, { ...settings, closedPcurveEdgeIds }))
        if (rootGroups.some((wire) => !wire?.length)) {
            return null
        }
        const reversed = resolveFaceWireOrientations(rootGroups.map(buildClassifierWire))
        for (const [local, index] of root.entries()) {
            const wire = rootGroups[local]
            repaired[index] = reversed[local] ? reverseOccurrenceWire(wire) : wire
        }
    }
    return { surface, settings, surfaceBounds, groups: repaired, roots, vertexReplacements: graph.vertexReplacements, splitReplacements: graph.split.flatMap((wire) => [...wire.replacements]), notchReplacements }
}

/**
 * Reads the chronological working 2D curve recorded for each signed source occurrence before seam selection.
 * @param {object} bound Input bound supplying `edges`, `sameSense`.
 * @param {object} face Transferred face or face occurrence being processed with `sameSense`.
 * @param {Map<unknown, unknown>} representationsByEdge Representations by edge used by the operation.
 * @returns {{ bound: unknown, chains: { edge: unknown, curve: unknown, pcurve: unknown, domain: unknown, reversed: boolean, samples: unknown }[], delta: number, row: number }|null} Composed wire, or null when unavailable.
 */
function readComposedWire(bound, face, representationsByEdge) {
    const reverse = (face.sameSense !== false) !== (bound.sameSense !== false),
        chains = []
    for (const edge of reverse ? bound.edges.toReversed() : bound.edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve),
            entries = representationsByEdge.get(edge)
        if (!curve || !entries?.length) {
            return null
        }
        for (const e of entries) {
            const domain = e.domain,
                pcurve = e.pcurve
            if (!pcurve || !['line', 'bspline_curve'].includes(pcurve.type)) {
                return null
            }
            const samples = domain.map((parameter, i) => ({
                parameter,
                pcurve,
                uv: CylinderCutEvents.valueOnPcurve(pcurve, parameter),
                position: (i === 0) !== (edge.curveMatchesEdgeOrientation === false) ? edge.start : edge.end
            }))
            chains.push({ edge, curve, pcurve, domain, reversed: (edge.curveMatchesEdgeOrientation === false) !== reverse, samples })
        }
    }
    let delta = 0
    let lower = Infinity
    let upper = -Infinity
    for (const { reversed, samples: [first, last] } of chains) {
        delta += (reversed ? -1 : 1) * (last.uv[0] - first.uv[0])
        lower = Math.min(lower, first.uv[1], last.uv[1])
        upper = Math.max(upper, first.uv[1], last.uv[1])
    }
    return { bound, chains, delta, row: 0.5 * (lower + upper) }
}

/**
 * Reverses a physical wire while its increasing pcurve and 3D curve intervals remain unchanged.
 * @param {object[]} chains Ordered edge sample chains for the current wire with `toReversed`.
 * @returns {unknown} Value produced by the current operation.
 */
function reverseOccurrenceWire(chains) {
    return chains.toReversed().map((chain) => ({ ...chain, reversed: !chain.reversed }))
}
