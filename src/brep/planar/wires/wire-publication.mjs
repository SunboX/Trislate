import { ValidatedCylinderFace } from '../../../mesh/sampler/cylinder/validated-face.mjs'
import { BsplineWireShifts } from '../../../mesh/sampler/bspline/wires/shifts.mjs'
import { BsplineOwnerTolerance, BsplineWireOrientation } from '../../../mesh/sampler/bspline/owner-seams.mjs'
import { PcurveWireHealing } from '../../../mesh/sampler/pcurves/wire-healing.mjs'
import { AdjacentPlanarWireHealing } from '../healing/adjacent-wire-healing.mjs'
import { TorusBsplineOwners } from '../../../mesh/sampler/torus/trimmed-faces/periodic-latitude-band.mjs'
import { isToroidalWireReversed } from '../../../mesh/sampler/torus/trimmed-faces/natural-boundary.mjs'
import { RetainedOwnerPcurve } from '../../pcurves/retained-owner-pcurve.mjs'
import { SphericalWirePcurves } from '../../../mesh/sampler/sphere/patches/wire-pcurves.mjs'
import { BsplineWireTolerances } from '../../../mesh/sampler/bspline/wires/tolerances.mjs'
import { ConeRange } from '../../../mesh/sampler/bands/conical/cone-range.mjs'
import { DenseExtrusionStrips } from '../../../mesh/sampler/extrusion/dense-strips.mjs'
import { MeshingProgress, StepMeshingScope } from '../../transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { NaturalRange } from '../../../mesh/sampler/geometry/bounds/natural-bound-intervals.mjs'
import { EdgePointAccess } from '../../../mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { PeriodicReplacementRange } from '../../../mesh/sampler/periodic/seam-edge-sampling.mjs'
import { publishCylindricalShellReplacements } from '../../cylinders/patch-cuts.mjs'
import { composeCylindricalRailRoots } from '../../cylinders/rail-roots.mjs'
import {
    healCurvedAdjacentWireTolerances,
    replayAnalyticVertexToleranceCopies,
    transferBsplineFaceWires
} from '../../topology/wires/edge-curves.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'
import { transferPlanarFaceWires, transferPlanarDegenerateEdges } from './wire-transfer.mjs'
import {
    transferConicalFaceWires,
    resolvePeriodOpenWireOrientations,
    buildPeriodicConicalApexBound,
    splitSphericalSingularEdges
} from '../../topology/wires/singular-wire-transfer.mjs'
import { resolveFaceRepairSettings } from '../../../mesh/sampler/wires/shape-tolerances.mjs'
import { snapshotLackingPcurveTolerances } from '../../../mesh/sampler/pcurves/wire-pcurves.mjs'
import { buildStoredPcurveEvaluation } from '../../../mesh/sampler/pcurves/stored/boundary.mjs'
import { resolveFaceWireOrientations } from '../../topology/faces/face-bounds.mjs'
import { resolvePeriodicShellEdgeOrientations } from '../../topology/shells.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../../../mesh/sampler/wires/degenerated-surface-wire-edges.mjs'

/** Publishes planar wire orientations and transferred vertex tolerance updates. */
export class PlanarWirePublication {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    // STEP edge transfer and vertex tolerance check use different
    // enlargement factors; their comparison decides whether topology repair rebuilds a wire.
    static #TRANSFER_ENLARGEMENT = 1.000001
    static #CHECK_ENLARGEMENT = 1.0000001

    /**
     * Publishes planar wires rebuilt by vertex tolerance correction.
     *
     * Prepend occurrences from a reversed wire. The repaired wire
     * publishes that working order only after a repair; a successful no-op retains
     * the original wire and its stored edge order. Initial vertex tolerances include
     * every transferred owner before the first face's repair starts.
     * @param {object[]} faces Faces in original shape-transfer order.
     * @param {object} [options={}] Transfer units and precision.
     * @returns {object[]} Faces retaining the rebuilt or original wires.
     */
    static publishVertexToleranceWires(faces, options = {}) {
        const transferred = faces
        faces = splitSphericalSingularEdges(transferred, options, () =>
            PlanarWirePublication.#collectTransferredVertices(transferred, options)
        )
        faces = transferPlanarDegenerateEdges(faces, options)
        const scale = options.lengthUnitScale ?? 1
        const vertices = PlanarWirePublication.#collectTransferredVertices(faces, options)
        const state = {
            scale,
            generatedShapeIds: options.generatedShapeIds ?? { nextId: 0 },
            replacedVertexIds: new Set(),
            vertexReplacementOrderById: new Map(),
            edgeReplacementOrderById: new Map(),
            edgeToleranceById: new Map(
                faces.flatMap((face) => face.bounds.flatMap((bound) => bound.edges.map((edge) => [edge.id, PlanarWirePublication.#LINEAR_COINCIDENCE_TOLERANCE / scale])))
            ),
            vertexToleranceById: new Map([...vertices].map(([id, vertex]) => [id, vertex.tolerance / scale]))
        }
        const settings = {
            ...options,
            lengthUnitScale: scale,
            workingLengthScale: scale,
            // Planar vertex tolerance correction and adjacent intersections read their own
            // 3D curve/2D curve and vertices directly. Only curved transfer queries co-owners.
            edgeOwnerSamplingInputs: faces.some((face) => AnalyticGeometry.describeSurface(face.surface?.entity)?.type !== 'plane')
                ? EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
                : undefined,
            ...state
        }
        // Edge loop pcurve validation runs before face repair. Successful
        // validation updates the shared edge and
        // both vertices in place, without recording topology replacement vertex replacements.
        const transferPcurveSettings = { ...settings, edgeToleranceById: undefined }
        for (const face of faces) {
            MeshingProgress.advance(0.1)
            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
            if (surface?.type !== 'bspline_surface') {
                continue
            }
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    const accepted = edge.pcurve && buildStoredPcurveEvaluation(edge, surface, transferPcurveSettings)
                    if (globalThis.process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(edge.id)) {
                        console.error(
                            'DEBUG_TRANSFER_STORED_PCURVE',
                            JSON.stringify({ faceId: face.id, accepted: Boolean(accepted), pcurveId: edge.pcurve?.curve?.id })
                        )
                    }
                    if (!accepted) {
                        continue
                    }
                    const tolerance = BsplineOwnerTolerance.resolve(edge, surface, transferPcurveSettings)
                    if (!(tolerance > 0)) {
                        continue
                    }
                    state.edgeToleranceById.set(edge.id, Math.max(state.edgeToleranceById.get(edge.id) ?? 0, tolerance))
                    for (const id of [edge.startVertexId, edge.endVertexId]) {
                        state.vertexToleranceById.set(id, Math.max(state.vertexToleranceById.get(id) ?? 0, tolerance))
                        const vertex = vertices.get(id)
                        if (vertex) {
                            vertex.tolerance = Math.max(vertex.tolerance, tolerance * scale)
                        }
                    }
                }
            }
        }
        const curved = new Map()
        const cylinderRoots = new Map()
        const cylinderReplacedVertices = new Set()
        const replacementRanges = new Map()
        const analyticPcurves = new Map()
        /**
         * Reads the first topology replacement copy recorded for an edge as of the current face visit.
         * @param {object} edge Oriented edge occurrence in this shell.
         * @returns {import('./types.mjs').CopiedEdgeRange|undefined} Copied interval or undefined until a relevant replacement.
         */
        const resolveCopiedRange = (edge) =>
            PlanarWirePublication.#resolveCopiedRange(edge, state, options, scale, cylinderReplacedVertices, replacementRanges)

        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
            if (surface?.type === 'cone') {
                const local = resolveFaceRepairSettings(face, settings)
                const wires = transferConicalFaceWires(face, surface, local)
                if (wires) {
                    curved.set(face, { surface, settings: local, wires, pcurves: new Map() })
                }
            }
        }
        const published = faces.map((face, faceIndex) => {
            MeshingProgress.advance(0.6)
            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
            if (surface?.type === 'bspline_surface') {
                const owner = PlanarWirePublication.#transferBsplineFace(face, faceIndex, surface, settings, scale, resolveCopiedRange)
                if (owner) {
                    curved.set(face, owner)
                }
            }
            const transferred = curved.get(face)
            let periodOpen = new Map()
            if (transferred) {
                const prepared = transferred.wires.map((wire, index) => {
                    const before = new Map(
                        wire.edges.flatMap((edge) =>
                            [edge.startVertexId, edge.endVertexId].map((id) => [id, state.vertexToleranceById.get(id)])
                        )
                    )
                    const reverse = (face.sameSense !== false) !== (face.bounds[index].sameSense !== false)
                    const shifted =
                        surface.type === 'bspline_surface'
                            ? BsplineWireShifts.fix(wire.edges, wire.chains, surface, transferred.settings, reverse)
                            : wire.chains
                    const shiftedChanged = shifted !== wire.chains
                    wire.firstTransferWireShifted = shiftedChanged
                    const degenerated = insertDegeneratedSurfaceWireEdges(wire.edges, shifted, surface, transferred.settings)
                    PlanarWirePublication.#updateCurvedVertexTolerances(degenerated.edges, degenerated.chains, surface, transferred.settings, state)
                    wire.edges = degenerated.edges
                    wire.chains = degenerated.chains
                    // Wire repair records adjacent intersection tolerances on the transferred support
                    // before shared parameterization measures the resulting stored curves.
                    const privateState = StepMeshingScope.getUnobservedGeometryState(surface)
                    healCurvedAdjacentWireTolerances(wire, surface, transferred.settings, state, reverse, privateState)
                    return { before, shiftedChanged, insertedCount: degenerated.insertedCount }
                })
                // Face repair calls missing seam repair between its two wire
                // passes. The first pass leaves gaps unchanged, so the original
                // endpoints of a period-open wire must not be connected in UV here.
                periodOpen = resolvePeriodOpenWireOrientations(face, transferred.wires, surface, transferred.settings)
                for (const [index, wire] of transferred.wires.entries()) {
                    const { before, shiftedChanged, insertedCount } = prepared[index]
                    // Wire gap repair runs before later owners and shared parameterization enlarge
                    // shared tolerances. A meshing replay must retain this chronology.
                    // The conical replay reads just the original edge and vertex tolerance maps.
                    // The B-spline replay also checks whether shared range cuts changed the pcurves.
                    const replayChains = surface.type === 'cone' && StepMeshingScope.hasPrivateStepGeometryInput(surface) ? null : wire.chains
                    wire.lackingTolerances = snapshotLackingPcurveTolerances(wire.edges, state, replayChains)
                    const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(wire.chains, wire.edges, surface, {
                        ...transferred.settings,
                        periodOpenWire: periodOpen.has(index)
                    })
                    if (globalThis.process?.env?.TRACE_CAD_TRANSFER_WIRE_FACE_ID === String(face.id)) {
                        console.error(
                            'TRACE_TRANSFER_WIRE_REPAIR',
                            JSON.stringify({
                                faceId: face.id,
                                boundIndex: index,
                                edges: wire.edges.map((edge) => edge.id),
                                before: wire.chains.map((chain) => [chain[0].uv, chain.at(-1).uv]),
                                after: fixed.chains.map((chain) => [chain[0].uv, chain.at(-1).uv]),
                                inserted: insertedCount,
                                fixed: fixed.fixedJunctionCount,
                                tolerances: [...before]
                            })
                        )
                    }
                    PlanarWirePublication.#updateCurvedVertexTolerances(fixed.edges, fixed.chains, surface, transferred.settings, state)
                    if (surface.type === 'cone' && (fixed.fixedJunctionCount || fixed.insertedJunctionCount)) {
                        wire.conicalLackingBounds = { scale, periodOpen: periodOpen.has(index) }
                    }
                    wire.chains = fixed.chains
                    wire.edges = fixed.edges
                    wire.rebuilt =
                        shiftedChanged ||
                        insertedCount > 0 ||
                        fixed.fixedJunctionCount > 0 ||
                        fixed.insertedJunctionCount > 0 ||
                        [...before].some(([id, tolerance]) => state.vertexToleranceById.get(id) > tolerance)
                }
            }
            if (surface?.type !== 'plane') {
                const analyticSettings = ['cylinder', 'sphere'].includes(surface?.type) ? resolveFaceRepairSettings(face, settings) : null
                if (surface?.type === 'sphere') {
                    const pcurves = SphericalWirePcurves.retainWireOwnerPcurves(face, surface, analyticSettings)
                    if (pcurves) {
                        analyticPcurves.set(face, pcurves)
                    }
                } else if (surface?.type === 'torus') {
                    const pcurves = TorusBsplineOwners.retainBsplineOwnerPcurves(face, surface, settings)
                    if (pcurves) {
                        analyticPcurves.set(face, pcurves)
                    }
                }
                const analyticContext = analyticSettings ? replayAnalyticVertexToleranceCopies(face, surface, analyticSettings, state) : null
                if (surface?.type === 'cylinder' && face.bounds.length > 1) {
                    const roots = composeCylindricalRailRoots(face, surface, analyticSettings, analyticContext)
                    if (roots) {
                        cylinderRoots.set(face, roots)
                        // Topology replacement copies all edges incident to a replaced vertex.
                        // Record the original support interval before coordinates change.
                        for (const id of roots.vertexReplacements.keys()) {
                            cylinderReplacedVertices.add(id)
                            state.replacedVertexIds.add(id)
                        }
                    }
                }
                const owner = { faceSameSense: face.sameSense, faceBoundSameSenses: face.bounds.map((bound) => bound.sameSense) }
                // Missing seam repair has already joined period-open latitude wires into
                // one outer frontier before wire orientation correction. Their original separate
                // pcurves are not independent closed wires for relative classification.
                const analyticPeriodic = resolvePeriodicShellEdgeOrientations(face)
                // The analytic shell adaptor already supplies final cumulative edge
                // orientations. Do not apply its same wire reversal a second time.
                const periodic = transferred && analyticPeriodic.size === 0 ? periodOpen : new Map()
                const periodicSeam = periodic.size > 0 || analyticPeriodic.size > 0
                if (periodicSeam) {
                    // Wire assignment to surface patches copies every edge before assigning
                    // its retained pcurve to the patch, including uncut shared edges.
                    for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                        if (!state.edgeReplacementOrderById.has(edge.id)) {
                            state.edgeReplacementOrderById.set(edge.id, faceIndex)
                        }
                    }
                }
                // Wire orientation correction precedes shell repair's shared-edge traversal. Keep
                // the original projected pcurves for the later edge and face discretizers.
                const extrusion =
                    surface?.type === 'linear_extrusion'
                        ? DenseExtrusionStrips.transferExtrusionWireOrientation(face, surface, resolveFaceRepairSettings(face, settings))
                        : null
                if (extrusion) {
                    analyticPcurves.set(face, RetainedOwnerPcurve.retainTransferredOwnerPcurves([extrusion], scale, surface))
                }
                const classified =
                    transferred && !periodicSeam
                        ? BsplineWireOrientation.resolveMultiwireOrientations(
                              transferred.wires.map((wire, index) => ({
                                  ...wire,
                                  owner,
                                  boundIndex: index
                              })),
                              surface.type === 'bspline_surface' ? { faceId: face.id, surface } : null
                          )
                        : // A single wire bounds the outside when it has positive orientation.
                          analyticContext && surface?.type === 'cylinder' && face.bounds.length === 1 && !periodicSeam
                          ? BsplineWireOrientation.resolveMultiwireOrientations(
                                face.bounds.map((bound, index) => ({
                                    owner,
                                    boundIndex: index,
                                    chains: analyticContext.entries
                                        .filter((entry) => bound.edges.includes(entry.edge))
                                        .map((entry) => entry.samples)
                                }))
                            )
                          : null
                const isTrusted =
                    transferred &&
                    classified?.includes(true) &&
                    NaturalRange.exceedsWires(face, transferred.wires, surface, transferred.settings)
                const reversals = isTrusted ? null : classified
                const toroidalReversed =
                    surface?.type === 'torus' && isToroidalWireReversed(face, surface, resolveFaceRepairSettings(face, settings))
                const apexBound = transferred
                    ? buildPeriodicConicalApexBound(face, transferred.wires, surface, transferred.settings)
                    : null
                const singleWireClassified =
                    extrusion !== null ||
                    (surface?.type === 'cylinder' && face.bounds.length === 1 && !periodicSeam && analyticContext && reversals !== null)
                if (singleWireClassified && surface.type === 'cylinder') {
                    // This wire passed orientation correction without entering shell assembly. Its
                    // later tolerance pass can reuse the same pcurve through successive topology replacements.
                    ValidatedCylinderFace.retainTransferredWire(face, surface, analyticSettings, analyticContext)
                }
                PlanarWirePublication.#recordCopiedVertexOrder(state, faceIndex)
                return {
                    ...face,
                    ...(singleWireClassified ? { wireOrientationHealed: true } : {}),
                    bounds: [
                        ...face.bounds.map((bound, index) => ({
                            ...bound,
                            ...(transferred?.wires[index]?.removedNotches ? { edges: transferred.wires[index].edges } : {}),
                            // Missing pcurve construction rebuilds STEP EDGE_CURVE wires when their owner
                            // pcurve is missing. POLY_LOOP edges already have their 2D curve.
                            shellWireRebuilt:
                                transferred?.wires[index]?.rebuilt === true ||
                                bound.edges.some((edge) => edge.sourceCurveType && edge.sourceCurveType !== 'POLY_LOOP' && !edge.pcurve),
                            shellWireReversed:
                                extrusion?.reversed ?? periodic.get(index) ?? (toroidalReversed || reversals?.[index] === true),
                            firstTransferWireShifted: transferred?.wires[index]?.firstTransferWireShifted === true,
                            ...(transferred?.wires[index]?.conicalLackingBounds
                                ? { conicalLackingBounds: transferred.wires[index].conicalLackingBounds }
                                : {}),
                            ...(transferred?.wires[index]?.lackingTolerances
                                ? { lackingTolerances: transferred.wires[index].lackingTolerances }
                                : {})
                        })),
                        ...(apexBound ? [apexBound] : [])
                    ]
                }
            }
            for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                for (const id of [edge.startVertexId, edge.endVertexId]) {
                    const vertex = vertices.get(id)
                    if (vertex) {
                        vertex.tolerance = Math.max(vertex.tolerance, (state.vertexToleranceById.get(id) ?? 0) * scale)
                    }
                }
            }
            const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale) }
            const wires = transferPlanarFaceWires(face, { ...options, transferVertices: vertices })
            const repairedBounds = new Set()
            for (const [index, wire] of wires.entries()) {
                for (const edge of wire) {
                    let replaced = false
                    for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                        const vertex = edge.vertices[edge.reversed ? 1 - endpoint : endpoint]
                        const parameter = edge.range[endpoint]
                        const point = edge.value3d(parameter)
                        const projected = AnalyticGeometry.evaluateSurface(workingSurface, edge.value2d(parameter))?.position
                        if (!projected?.every(Number.isFinite)) {
                            continue
                        }
                        const distanceSquared = Math.max(PlanarWirePublication.#squaredDistance(vertex.point, point), PlanarWirePublication.#squaredDistance(vertex.point, projected))
                        const tolerance = Math.max(PlanarWirePublication.#LINEAR_COINCIDENCE_TOLERANCE, PlanarWirePublication.#CHECK_ENLARGEMENT * Math.sqrt(distanceSquared))
                        if (tolerance > vertex.tolerance) {
                            if (globalThis.process?.env?.TRACE_CAD_PLANAR_WIRE_REPAIRS === '1') {
                                console.error(
                                    'TRACE_PLANAR_WIRE_REPAIR',
                                    JSON.stringify({
                                        faceId: face.id,
                                        bound: index,
                                        edgeId: edge.id,
                                        vertexId: vertex.id,
                                        oldTolerance: vertex.tolerance,
                                        tolerance,
                                        parameter,
                                        point,
                                        projected,
                                        vertexPoint: vertex.point
                                    })
                                )
                            }
                            vertex.tolerance = tolerance
                            state.vertexToleranceById.set(vertex.id, tolerance / scale)
                            repairedBounds.add(index)
                            replaced = true
                        }
                    }
                    // Vertex tolerance correction copies both vertices when either endpoint
                    // needs repair. Replacing the vertex later rebuilds every incident edge.
                    if (replaced) {
                        for (const vertex of edge.vertices) {
                            state.replacedVertexIds.add(vertex.id)
                        }
                    }
                }
            }
            const working =
                face.sameSense === false
                    ? wires.map((wire) =>
                          wire.toReversed().map((edge) => ({
                              ...edge,
                              reversed: !edge.reversed,
                              vertices: edge.vertices.toReversed()
                          }))
                      )
                    : wires
            const adjacent = AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(working, resolveFaceRepairSettings(face, settings), state)
            for (const index of adjacent) {
                repairedBounds.add(index)
            }
            const bounds = face.bounds.map((bound, index) => {
                if (!repairedBounds.has(index)) {
                    return bound
                }
                const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
                return {
                    ...bound,
                    sameSense: face.sameSense !== false,
                    edges: reverse ? bound.edges.toReversed().map(PlanarWirePublication.#reverseOccurrence) : bound.edges
                }
            })
            PlanarWirePublication.#recordCopiedVertexOrder(state, faceIndex)
            return repairedBounds.size ? { ...face, bounds } : face
        })
        // Topology replacement edge tolerance changes are visible through every owner after all
        // face repairs, including the faces visited before the repair that enlarged it.
        if (globalThis.process?.env?.TRACE_CAD_TRANSFER_HEALING_TOLERANCES === '1') {
            console.error(
                'TRACE_TRANSFER_HEALING_TOLERANCES',
                JSON.stringify({
                    scale,
                    edges: [...state.edgeToleranceById],
                    vertices: [...state.vertexToleranceById]
                })
            )
        }
        // Publish each edge's final shared range, including copies introduced by the last face.
        for (const face of published) {
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    resolveCopiedRange(edge)
                }
            }
        }
        const repaired = published.map((face, faceIndex) => {
            const originalFace = faces[faceIndex]
            const transfer = curved.get(originalFace)
            const changedProjectionContext = face.bounds.some((bound) =>
                bound.edges.some((edge) => faceIndex > (replacementRanges.get(edge.id)?.rangeCopyOrder ?? Infinity))
            )
            // The B-spline owner projected on the actual interval at its topology repair visit.
            // Other prepared owners still need their endpoint history rebuilt after a copy.
            const pcurves = transfer?.surface.type === 'bspline_surface' || !changedProjectionContext
                ? transfer?.pcurves ?? analyticPcurves.get(originalFace)
                : null
            /**
             * Carries the retained 2D curve through the shared topology replacement edge copies.
             * @param {object} edge Topological edge occurrence, including its retained orientation and curve.
             * @returns {unknown} Value produced by the current operation.
             */
            function retainPcurve(edge) {
                const retained = pcurves?.get(edge)
                return retained ? { ...edge, transferredOwnerPcurve: retained } : edge
            }
            return {
                ...face,
                // Earlier owners retain their stored basis; later owners project using
                // the ranges already copied by the shared topology replacement context.
                ...(AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'bspline_surface' &&
                face.bounds.some((bound) => bound.edges.some((edge) => replacementRanges.has(edge.id)))
                    ? {
                          pcurveTransferBounds: (face.pcurveTransferBounds ?? face.bounds).map((bound) => ({
                              ...bound,
                              edges: bound.edges.map((edge) =>
                                  faceIndex > (replacementRanges.get(edge.id)?.rangeCopyOrder ?? Infinity)
                                      ? { ...retainPcurve(edge), ...replacementRanges.get(edge.id) }
                                      : retainPcurve(edge)
                              )
                          }))
                      }
                    : {}),
                bounds: face.bounds.map((bound, index) => ({
                    ...bound,
                    edges: bound.edges.map((edge, edgeIndex) => ({
                        ...retainPcurve(edge),
                        ...replacementRanges.get(edge.id),
                        ...(replacementRanges.has(edge.id)
                            ? {
                                  // The first owner projected before wire assignment to surface patches copied its
                                  // range. Later owners project on the already copied interval.
                                  pcurveProjectionWorkingRange:
                                      faceIndex > replacementRanges.get(edge.id).rangeCopyOrder
                                          ? replacementRanges.get(edge.id).workingParameterRange
                                          : replacementRanges.get(edge.id).beforeCopyWorkingRange,
                                  pcurveProjectionScale: scale
                              }
                            : {}),
                        healedEdgeTolerance: state.edgeToleranceById.get(edge.id),
                        vertexTolerances: [edge.startVertexId, edge.endVertexId].map((id) => state.vertexToleranceById.get(id))
                    }))
                }))
            }
        })
        return cylinderRoots.size ? publishCylindricalShellReplacements(faces, repaired, cylinderRoots, scale) : repaired
    }

    /**
     * Applies topology replacement and edge range copy to the first edge/vertex
     * replacement affecting this occurrence. The effective 3D curve interval can move by a few ULPs.
     * @param {object} edge Edge in a shell face, including its source id and both vertex ids.
     * @param {{edgeReplacementOrderById: Map<number, number>, vertexReplacementOrderById: Map<number, number>}} state Replacements recorded so far.
     * @param {object} options Original STEP transfer settings for the source interval.
     * @param {number} scale Source length unit in working units.
     * @param {Set<number>} cylinderReplacedVertices Cylinder copies that must publish even an unchanged interval.
     * @param {Map<number, import('./types.mjs').CopiedEdgeRange>} replacements Shell-owned copy history, updated on first use.
     * @returns {import('./types.mjs').CopiedEdgeRange|undefined} Working and source intervals or undefined if no copy is needed.
     */
    static #resolveCopiedRange(edge, state, options, scale, cylinderReplacedVertices, replacements) {
        const existing = replacements.get(edge.id)
        if (existing) {
            return existing
        }
        const order = Math.min(
            state.edgeReplacementOrderById.get(edge.id) ?? Infinity,
            state.vertexReplacementOrderById.get(edge.startVertexId) ?? Infinity,
            state.vertexReplacementOrderById.get(edge.endVertexId) ?? Infinity
        )
        if (order === Infinity) {
            return undefined
        }
        const { curve, range } = transferParametricEdge(edge, options)
        if (!curve || !range.every(Number.isFinite) || !(range[1] > range[0])) {
            return undefined
        }
        const copied = ['circle', 'ellipse'].includes(curve.type)
            ? PeriodicReplacementRange.copyRange(...range, ...range, Math.PI * 2)
            : PeriodicReplacementRange.copyEdgeReplacementRange(...range, ...range)
        if (
            copied.every((value, index) => value === range[index]) &&
            !cylinderReplacedVertices.has(edge.startVertexId) && !cylinderReplacedVertices.has(edge.endVertexId)
        ) {
            return undefined
        }
        const parameterScale = ['line', 'parabola'].includes(curve.type) ? scale : 1
        const entry = {
            transferredParameterRange: copied.map((value) => value / parameterScale),
            workingParameterRange: copied,
            workingParameterScale: scale,
            beforeCopyWorkingRange: range,
            rangeCopyOrder: order
        }
        replacements.set(edge.id, entry)
        return entry
    }

    /**
     * Projects missing B-spline pcurves when topology repair visits their face. Each preceding
     * replacement updates the 3D curve range before this face records its endpoint history.
     * Earlier owners retain the distinct 2D curve that was attached before that range changed.
     * @param {object} face Original STEP face and its oriented wire occurrences.
     * @param {number} faceIndex Current shell visit in traversal order.
     * @param {object} surface B-spline support in document units.
     * @param {object} settings Original shell owners and the current shared tolerances.
     * @param {number} scale Source length unit in working units.
     * @param {(edge: object) => import('./types.mjs').CopiedEdgeRange|undefined} resolveCopiedRange Reads preceding shell replacements.
     * @returns {{surface: object, settings: object, wires: object[], pcurves: Map<object, object>}|null} Generated owner curves and working wires, or null for an unsupported wire.
     */
    static #transferBsplineFace(face, faceIndex, surface, settings, scale, resolveCopiedRange) {
        const occurrences = new Map()
        const bounds = face.bounds.map((bound) => ({
            ...bound,
            edges: bound.edges.map((edge) => {
                const replacement = resolveCopiedRange(edge)
                if (!replacement || faceIndex <= replacement.rangeCopyOrder) {
                    return edge
                }
                const copy = {
                    ...edge,
                    ...replacement,
                    pcurveProjectionWorkingRange: replacement.workingParameterRange,
                    pcurveProjectionScale: scale
                }
                occurrences.set(copy, edge)
                return copy
            })
        }))
        const visit = occurrences.size ? { ...face, bounds } : face
        const local = resolveFaceRepairSettings(visit, settings)
        if (occurrences.size) {
            // The endpoint continuation for an unchanged successor can depend on a copied predecessor.
            // Replace the whole face's traversal in the local owner table and preserve other supports.
            const owners = new Map(settings.edgeOwnerSamplingInputs)
            for (const [edgeId, records] of EdgePointAccess.buildEdgeOwnerSamplingInputs([visit])) {
                const otherOwners = (owners.get(edgeId) ?? []).filter((record) => record.faceId !== face.id)
                owners.set(edgeId, [...otherOwners, ...records])
            }
            local.edgeOwnerSamplingInputs = owners
        }
        const generatedCopies = StepMeshingScope.getUnobservedGeometryState(surface) ? new WeakMap() : null
        const wires = transferBsplineFaceWires(visit, surface, local, { generatedCopies })
        if (!wires) {
            return null
        }
        const pcurves = RetainedOwnerPcurve.retainTransferredOwnerPcurves(wires, scale, surface, generatedCopies)
        // Published bounds can still contain the original occurrence. Both identities refer
        // to the 2D curve built on this face's working copy, independent of later shared 3D curve changes.
        for (const [copy, original] of occurrences) {
            if (pcurves.has(copy)) {
                pcurves.set(original, pcurves.get(copy))
            }
        }
        return { surface, settings: local, wires, pcurves }
    }

    /**
     * Classifies final planar wires after intersection, loop splitting and shared replacements.
     * @param {object} face Transferred face or face occurrence being processed with `sameSense`, `bounds`, surface.
     * @param {{ fixPlanarIntersections?: boolean, topologyDocumentInputs?: object, lengthUnitScale: unknown, diagnostics: unknown, modelPrecision: unknown }} [options={}] Optional overrides for this operation with `transferVertices`.
     * @returns {object} Value.
     */
    static publishShellWireOrientation(face, options = {}) {
        // Wire orientation correction is one face repair stage. Repeating it after the repaired
        // wire set was already classified can invert an overlapping inner wire again.
        if (face.surface?.type !== 'PLANE' || face.wireOrientationHealed) {
            return face
        }
        const adaptors = transferPlanarFaceWires(face, options, face.bounds.length === 1 && !options.transferVertices)
        const reversals = resolveFaceWireOrientations(
            face.sameSense === false
                ? adaptors.map((wire) => wire.toReversed().map((edge) => ({ ...edge, reversed: !edge.reversed })))
                : adaptors
        )
        const bounds = face.bounds.map((bound, index) => {
            if (!bound.reorderedPolyloop) {
                return { ...bound, shellWireReversed: reversals[index] }
            }
            // A successful wire reordering publishes wire reconstruction as a
            // forward wire. Orientation correction reverses its children before shell repair.
            const sourceReversed = (face.sameSense === false) !== (bound.sameSense === false)
            const reversed = sourceReversed !== reversals[index]
            return {
                ...bound,
                sameSense: face.sameSense,
                edges: reversed ? bound.edges.toReversed().map(PlanarWirePublication.#reverseOccurrence) : bound.edges,
                localWireOrientation: 'forward',
                shellWireReversed: false
            }
        })
        return { ...face, bounds }
    }

    /**
     * Shares each curved owner's first/second-pass vertex tolerances with later planar owners.
     * @param {Map<unknown, unknown>} edges Edges used by the operation.
     * @param {object[]} chains Ordered edge sample chains for the current wire.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {object} state Working state shared by this operation with `vertexToleranceById`, `scale`, `edgeToleranceById`.
     * @returns {void} Updates the supplied edges.
     */
    static #updateCurvedVertexTolerances(edges, chains, surface, settings, state) {
        if (surface.type === 'bspline_surface') {
            BsplineWireTolerances.updateWireVertexTolerances(edges, chains, surface, settings, state)
            return
        }
        const scale = state.scale
        const working = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        for (const [index, edge] of edges.entries()) {
            const samples = [chains[index][0], chains[index].at(-1)]
            for (const [endpoint, id] of [edge.startVertexId, edge.endVertexId].entries()) {
                const point = (endpoint === 0 ? edge.start : edge.end).map((value) => value * scale)
                const projected = ConeRange.evaluatePoint(working, samples[endpoint].uv)
                const tolerance = Math.max(
                    state.edgeToleranceById.get(edge.id) ?? PlanarWirePublication.#LINEAR_COINCIDENCE_TOLERANCE / scale,
                    (PlanarWirePublication.#CHECK_ENLARGEMENT * Math.sqrt(PlanarWirePublication.#squaredDistance(point, projected))) / scale
                )
                if (Number.isFinite(id) && tolerance > (state.vertexToleranceById.get(id) ?? 0)) {
                    state.vertexToleranceById.set(id, tolerance)
                }
            }
        }
    }

    /**
     * Applies STEP vertex transfer's floor and STEP edge transfer's shared endpoint-tolerance updates.
     * @param {unknown} faces Faces used by the operation.
     * @param {object} options Optional overrides for this operation with `lengthUnitScale`.
     * @returns {Map<unknown, unknown>} Transferred vertices.
     */
    static #collectTransferredVertices(faces, options) {
        const scale = options.lengthUnitScale ?? 1
        const vertices = new Map()
        const visited = new Set()
        // One call per face keeps the face loop the only loop of this method. The nested bound and
        // edge loops then live in a function that optimizes by its call count, instead of in an
        // on-stack-replaced inner loop that deoptimizes every time it returns to the face loop.
        for (const face of faces) {
            PlanarWirePublication.#collectFaceTransferredVertices(face, options, scale, vertices, visited)
        }
        return vertices
    }

    /**
     * Applies STEP vertex transfer and STEP edge transfer to the not yet visited edges of one face, in wire order.
     * @param {object} face Face whose `bounds` hold the edge occurrences.
     * @param {object} options Transfer options passed to `transferParametricEdge`.
     * @param {number} scale Working length units per document unit.
     * @param {Map<unknown, {id: unknown, point: number[], tolerance: number}>} vertices Transferred vertices by
     * identity; new vertices are added and existing tolerances enlarged in place.
     * @param {Set<unknown>} visited Physical edge identities already transferred; this face's edges are added.
     * @returns {void}
     */
    static #collectFaceTransferredVertices(face, options, scale, vertices, visited) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (visited.has(edge.id) || ![edge.startVertexId, edge.endVertexId].every(Number.isFinite)) {
                    continue
                }
                visited.add(edge.id)
                const transfer = transferParametricEdge(edge, options)
                const ids =
                    edge.curveMatchesEdgeOrientation === false
                        ? [edge.endVertexId, edge.startVertexId]
                        : [edge.startVertexId, edge.endVertexId]
                const points = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                    if (!vertices.has(ids[endpoint])) {
                        vertices.set(ids[endpoint], {
                            id: ids[endpoint],
                            point: points[endpoint].map((value) => value * scale),
                            tolerance: PlanarWirePublication.#LINEAR_COINCIDENCE_TOLERANCE
                        })
                    }
                    const vertex = vertices.get(ids[endpoint])
                    const point = transfer.value3d(transfer.range[endpoint])
                    const tolerance =
                        PlanarWirePublication.#TRANSFER_ENLARGEMENT * Math.sqrt(PlanarWirePublication.#squaredDistance(vertex.point, point))
                    if (Number.isFinite(tolerance)) {
                        vertex.tolerance = Math.max(vertex.tolerance, tolerance)
                    }
                }
            }
        }
    }

    /**
     * Reverses the occurrence stored in the forward wire without changing its 3D curve.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseOccurrence(edge) {
        return {
            ...edge,
            sameSense: !edge.sameSense,
            curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
            startVertexId: edge.endVertexId,
            endVertexId: edge.startVertexId,
            start: edge.end,
            end: edge.start,
            ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
            ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
        }
    }

    /**
     * Computes squared point distance by accumulating X, Y and Z in that order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }

    /**
     * Records the first owner that caused each shared topological vertex copy.
     * @param {object} state Working state shared by this operation with `replacedVertexIds`, `vertexReplacementOrderById`.
     * @param {number} faceIndex Index or identity for face.
     * @returns {void} Updates the supplied state.
     */
    static #recordCopiedVertexOrder(state, faceIndex) {
        for (const id of state.replacedVertexIds) {
            if (!state.vertexReplacementOrderById.has(id)) {
                state.vertexReplacementOrderById.set(id, faceIndex)
            }
        }
        // Topology replacement retains the first replacement for the whole shell. The next
        // face only needs to publish the vertices copied during its own wire pass.
        state.replacedVertexIds.clear()
    }
}
