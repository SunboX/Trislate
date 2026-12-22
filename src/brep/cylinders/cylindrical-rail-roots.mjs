import { SharedCylinderBand } from './shared-band.mjs'
import { PeriodicWireTopology } from '../../mesh/sampler/periodic/wire-topology.mjs'
import { CylinderCompositionGraph } from './compose-graph.mjs'
import { CylinderPatchPcurves } from './patch-pcurves.mjs'
import { WirePcurveSupport } from '../../mesh/sampler/pcurves/wire-support.mjs'
import { CylinderCutEvents } from './cut-events.mjs'
import { CylinderCompositionVertices } from './composition-vertices.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { PeriodicSeam } from '../../mesh/sampler/periodic/missing-seam.mjs'
import { repairCylindricalWireNotches } from './wire-notches.mjs'
import { resolveFaceWireOrientations } from '../topology/faces/face-wire-orientation.mjs'
import { adjustPeriodicParameterRange } from '../curves/periodic-parameter-range.mjs'
import { buildClassifierWire, classifyAllWireRoots } from './patch-roots.mjs'
import { StepMeshingScope } from '../transfer/private-step-meshing-scope.mjs'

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
