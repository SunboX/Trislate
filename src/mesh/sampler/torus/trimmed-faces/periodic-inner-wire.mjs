import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { EdgeSampleChainUtils, CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { CircularTorusPcurve, ComposedTorusPcurves, TorusPcurveWire, TorusSeamCurve } from './pcurves/periodic-pcurve-wire.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { TorusSeamPlacement, selectToroidalMissingSeam, sampleSplitToroidalCircle } from './missing-seam.mjs'
import { PeriodicReplacementRange, PeriodicCircleSeam } from '../../periodic/seam-edge-sampling.mjs'
import { RuledEdgeSampling, RuledWireLoops } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { sampleProjectedLineEdge } from '../../sampling/projected-line-samples.mjs'
import { ClosedCircleSurfaceSegments } from '../../geometry/closed-circles.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TorusRangeReplay, buildWorkingToroidalSurface } from './periodic-latitude-band.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { collectTriangulationNodes } from '../../triangulation/frontier.mjs'
import { PlanarMesher } from '../../planar-mesher.mjs'
import { BoundaryRangeSplitter } from '../../bands/boundary-params-range-splitter.mjs'
import { SphericalCaps } from '../../sphere/patches/single-circle-caps.mjs'
import { TorusStoredWire } from './pcurves/stored-pcurve-wire.mjs'
import { AnalyticWireReplay } from '../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { BsplineSurfaceWire } from '../../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { SphericalSeam } from '../../sphere/patches/boundaries/periodic-seams.mjs'
import { SphericalTriangles } from '../../sphere/patches/triangles.mjs'
import { BsplineRangeScale } from '../../bspline/refinement/range-scale.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { createUvNodeRegistry } from '../../triangulation/mutable-triangle-edge-index.mjs'
import { sampleRevolutionTrimFrontier } from '../../bands/revolution-frontier.mjs'
import { sampleBsplineTrimControlReplay, sampleTrimmedSurfaceUvGrid } from '../../bspline/trim-control-replay.mjs'
import { sampleMixedBoundarySphericalCapPatch } from '../../sphere/patches/wire-pcurves.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Evaluates periodic torus samples and places them in the working chart. */
class TorusPeriodicSampling {
    /**
     * Normalizes a torus U parameter into the primary full period.
     *
     * @param {number} value Raw U parameter.
     * @returns {number} Normalized U parameter.
     * @internal
     */
    static normalizeUToFullPeriod(value) {
        let normalized = value % TAU
        if (normalized < 0) {
            normalized += TAU
        }
        return normalized
    }

    /**
     * Builds one evaluated torus sample.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} uv Surface UV parameter.
     * @returns {{position: number[], uv: number[]}} Surface sample.
     * @internal
     */
    static buildSample(surface, uv) {
        return {
            uv,
            position: AnalyticGeometry.evaluateSurface(surface, uv).position
        }
    }

    /**
     * Reads the V extent of a fixed frontier once for every node projected onto its chart.
     * The extent depends only on the frontier, so callers projecting many triangulation
     * nodes reuse it instead of rescanning every boundary UV per node.
     *
     * @param {number[][]} boundaryUvs Frontier UVs in the working chart.
     * @returns {[number, number]} Minimum and maximum V; an empty frontier yields [Infinity, -Infinity].
     * @internal
     */
    static resolveBoundaryVRange(boundaryUvs) {
        const allVValues = boundaryUvs.map((candidate) => candidate[1])
        return [LongLists.minimum(allVValues), LongLists.maximum(allVValues)]
    }

    /**
     * Resolves a stable UV for a triangulated torus position against a precomputed frontier V extent.
     * The principal V branch is preferred, then one period above and one below, matching the
     * first candidate that lies within the frontier extent widened by 1e-8 radians.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} position Surface position.
     * @param {[number, number]} vRange Frontier V extent from `resolveBoundaryVRange`.
     * @returns {number[]} Surface UV parameter.
     * @internal
     */
    static projectPositionToUvInVRange(surface, position, vRange) {
        const uv = TorusPeriodicSampling.#projectPointToUv(surface, position)
        const u = TorusPeriodicSampling.normalizeUToFullPeriod(uv[0])
        const [vMin, vMax] = vRange
        const vCandidates = [uv[1], uv[1] + TAU, uv[1] - TAU]
        const v = vCandidates.find((candidate) => candidate >= vMin - 1e-8 && candidate <= vMax + 1e-8) ?? uv[1]
        return [u, v]
    }

    /**
     * Projects a world point to torus UV parameters.
     *
     * @param {object} surface Toroidal surface descriptor.
     * @param {number[]} position Surface position.
     * @returns {number[]} Surface UV parameter.
     * @private
     */
    static #projectPointToUv(surface, position) {
        const relative = [position[0] - surface.origin[0], position[1] - surface.origin[1], position[2] - surface.origin[2]]
        const x = relative[0] * surface.xAxis[0] + relative[1] * surface.xAxis[1] + relative[2] * surface.xAxis[2]
        const y = relative[0] * surface.yAxis[0] + relative[1] * surface.yAxis[1] + relative[2] * surface.yAxis[2]
        const z = relative[0] * surface.zAxis[0] + relative[1] * surface.zAxis[1] + relative[2] * surface.zAxis[2]
        const u = Math.atan2(y, x)
        const radial = Math.hypot(x, y) - surface.majorRadius
        return [u < 0 ? u + TAU : u, Math.atan2(z, radial)]
    }
}

const TAU = Math.PI * 2

/**
 * Allocates physical torus polygons after shape traversal ordering and mesh repair.
 * Material chains are oriented with the face interior on their left; numeric
 * parameters retain each underlying 3D curve's independent storage direction.
 * @param {{samples: object[], identity: object}[]} occurrences Physical pcurve occurrences.
 * @returns {object} Classifier, allocated frontier, and directed constraints.
 */
function buildComposedToroidalWire(occurrences) {
    const chains = occurrences.map((entry) => entry.samples)
    const ordered = EdgeSampleChainUtils.orderConnectedWire(chains)
    if (ordered.length !== chains.length) {
        return { classifierLoop: [], frontierLoop: [], constraintEdges: [], boundaryConstraintEdges: [] }
    }
    const order = ordered.map((entry) => entry.sourceIndex)
    const reversedBySource = new Map(
        ordered.map((entry) => [entry.sourceIndex, entry.samples[0].parameter > entry.samples.at(-1).parameter])
    )
    // Curve tessellation stores every pcurve polygon in 3D curve parameter order,
    // independently of the wire occurrence orientation used by wire order check.
    const stored = ordered.map((entry) => ({
        ...entry,
        samples: reversedBySource.get(entry.sourceIndex) ? entry.samples.toReversed() : entry.samples
    }))
    const healed = EdgeSampleChainUtils.healOrderedWire(stored)
    const bySource = new Map(healed.map((entry) => [entry.sourceIndex, entry.samples]))
    const classifierLoop = healed.flatMap((entry) =>
        (reversedBySource.get(entry.sourceIndex) ? entry.samples.toReversed() : entry.samples).slice(0, -1)
    )
    const frontierLoop = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const registry = createUvNodeRegistry(PARAMETRIC_COINCIDENCE_TOLERANCE, PARAMETRIC_COINCIDENCE_TOLERANCE)
    // Mesh generation visits both pcurves of a shared seam together.
    for (const indexes of LongLists.group(order, (index) => occurrences[index].identity).values()) {
        for (const index of indexes) {
            const reversed = reversedBySource.get(index)
            const nodes = bySource.get(index).map((sample) => {
                const node = registry.register(sample.uv)
                if (node === frontierLoop.length) {
                    frontierLoop.push(sample)
                }
                return node
            })
            for (let offset = 1; offset < nodes.length; offset += 1) {
                const link = [nodes[offset - 1], nodes[offset]]
                constraintEdges.push(link)
                boundaryConstraintEdges.push(reversed ? link.toReversed() : link)
            }
        }
    }
    return {
        classifierLoop,
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        ...(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ? { debugWorkingChains: stored.map((entry) => entry.samples) } : {})
    }
}

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
// Line-line intersection's determinant threshold.
const LINE_ANGULAR_TOLERANCE = 1e-15

/**
 * Resolves a toroidal face bounded by a U-open complete latitude and a companion wire.
 * The domain comes from STEP's oriented working pcurves before tessellation.
 * @param {object} face Face descriptor.
 * @param {object} surface Toroidal surface.
 * @param {object} settings Working units and shared owner records.
 * @returns {object|null} Oriented physical occurrences and the curve used by the two seam pcurves.
 */
export function resolveFullPeriodToroidalBandWithInnerLoopConfig(face, surface, settings) {
    if (surface?.type !== 'torus' || face?.bounds?.length !== 2) {
        return null
    }
    const wires = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings)
    const selection = selectToroidalMissingSeam(wires)
    if (!selection) {
        return null
    }
    const vBounds = wires.map((wire) => TorusFacePcurveContext.wireBounds(wire.chains)[1])
    const placement = TorusSeamPlacement.resolveTorusWirePlacement(wires, vBounds)
    if (!placement) {
        return null
    }
    const { fullWireIndex, companionWireIndex, seamU } = selection
    const full = wires[fullWireIndex].chains[0]
    const companion = wires[companionWireIndex].chains
    const fullShift = placement.shifts[fullWireIndex]
    const companionShift = placement.shifts[companionWireIndex]
    const companionBounds = vBounds[companionWireIndex]
    const fullV = TorusPcurveWire.intersectLatitudeAtSeam(full, seamU, fullShift)
    const fullIsUpper = fullV > 0.5 * (companionBounds[0] + companionBounds[1]) + companionShift
    const outerV = companionBounds[fullIsUpper ? 0 : 1] + companionShift
    let companionV = resolveToroidalClosingRailV(companion, seamU, companionShift) ?? outerV
    if (selection.sourceWireIndex === companionWireIndex || selection.foundCommonU) {
        companionV = clipSeamToToroidalCompanion(companion, seamU, companionV, companionShift, fullIsUpper)
    }
    const first = Math.min(companionV, fullV)
    const last = Math.max(companionV, fullV)
    if (!(last > first)) {
        return null
    }
    const seamRange = PeriodicReplacementRange.copyEdgeReplacementRange(first, last, first, last)
    const contacts = fullWireIndex === 0 ? [fullV, companionV] : [companionV, fullV]
    const patch = ComposedTorusPcurves.composeToroidalPcurves(wires, seamU, seamRange, contacts, placement)
    if (!patch) {
        return null
    }
    return { ...patch, seamU, seamRange, seamCurveU: patch.curveOrigin[0] }
}

/**
 * Clips the inserted seam to the companion wire. Wire splitting along a line retains the end
 * of a coincident segment in its intersection events. The line intersection routine averages
 * the incident pcurve representatives only for an ordinary junction on the cut.
 * @param {object[]} chains Ordered companion wire in its projected parameter chart.
 * @param {number} seamU Longitude of the cutting line.
 * @param {number} lowerV Start of the band.
 * @param {number} shiftV Translation applied by missing seam repair.
 * @param {boolean} fullIsUpper Whether material lies above the companion.
 * @returns {number} First V of the created seam segment.
 */
function clipSeamToToroidalCompanion(chains, seamU, lowerV, shiftV, fullIsUpper) {
    let lower
    for (let index = 0; index < chains.length; index += 1) {
        const previous = chains[(index + chains.length - 1) % chains.length]
        const current = chains[index]
        let junctionV
        for (const [chain, sample, otherEnd] of [[previous, previous.at(-1), previous[0]], [current, current[0], current.at(-1)]]) {
            const cutU = seamU + TAU * Math.round((sample.uv[0] - seamU) / TAU)
            if (Math.abs(sample.uv[0] - cutU) >= PARAMETRIC_COINCIDENCE_TOLERANCE) {
                continue
            }
            const pcurve = chain.pcurve
            const v =
                shiftV && pcurve.origin ? pcurve.origin[1] + shiftV + sample.parameter * pcurve.direction[1] : sample.uv[1] + shiftV
            if (pcurve.direction) {
                // Use the parameter tolerance as a lower bound for intersections. Parallel
                // lines compare origins. Otherwise test both trim ends
                // against the same cutting line.
                const overlap =
                    Math.abs(pcurve.direction[0]) < LINE_ANGULAR_TOLERANCE
                        ? Math.abs(pcurve.origin[0] - cutU) <= PARAMETRIC_COINCIDENCE_TOLERANCE
                        : Math.abs(otherEnd.uv[0] - cutU) < PARAMETRIC_COINCIDENCE_TOLERANCE
                if (overlap) {
                    junctionV = v
                    break
                }
            }
            junctionV = junctionV === undefined ? v : 0.5 * (junctionV + v)
        }
        if (junctionV !== undefined) {
            lower = lower === undefined ? junctionV : (fullIsUpper ? Math.max : Math.min)(lower, junctionV)
        }
    }
    return lower ?? lowerV
}

/**
 * Resolves the seam intersection latitude from its stored circle pcurve rather than XYZ reprojection.
 * @param {object[]} chains Retained companion pcurve chains after wire repair.
 * @param {number} seamU Retained full-circle origin.
 * @param {number} shiftV Translation applied to this pcurve before intersection.
 * @returns {number|null} Exact closing rail latitude in the requested V period.
 */
function resolveToroidalClosingRailV(chains, seamU, shiftV) {
    for (const chain of chains) {
        if (chain.curve?.type !== 'circle') {
            continue
        }
        const range = chain.circleRange
        const pcurve = chain.pcurve
        if (!pcurve?.direction || Math.abs(pcurve.direction[1]) > 1e-12) {
            continue
        }
        const firstU = seamU + TorusPeriodicSampling.normalizeUToFullPeriod(CircularTorusPcurve.evaluate(pcurve, range.startParameter)[0] - seamU)
        const lastU = seamU + TorusPeriodicSampling.normalizeUToFullPeriod(CircularTorusPcurve.evaluate(pcurve, range.endParameter)[0] - seamU)
        if (lastU >= firstU) {
            continue
        }
        let parameter = (seamU - pcurve.origin[0]) / pcurve.direction[0]
        while (parameter < Math.min(range.startParameter, range.endParameter)) {
            parameter += TAU
        }
        while (parameter > Math.max(range.startParameter, range.endParameter)) {
            parameter -= TAU
        }
        // Shell assembly intersects the shifted line, before translating the split support.
        // Translating a previously evaluated point discards the line's small V slope.
        return CircularTorusPcurve.evaluate({ ...pcurve, origin: [pcurve.origin[0], pcurve.origin[1] + shiftV] }, parameter)[1]
    }
    return null
}

/**
 * Tessellates one retained shell assembly occurrence. Topology replacement child polygons stay in
 * storage order within the parent, while each child inherits the parent's orientation.
 * @param {object[]} part Oriented endpoints and detached pcurve of the physical edge.
 * @param {object} surface Toroidal surface.
 * @param {object} settings Imported owner records and the current meshing budget.
 * @param {Map} circleCuts Circle splits shared by physical occurrences in this wire.
 * @returns {object[][]} Per-edge sampled poles in oriented occurrence order.
 */
function sampleComposedToroidalEdge(part, surface, settings, circleCuts) {
    const { source, pcurve, meshDomain } = part
    const { edge, curve } = source
    let polygons
    if (curve.type === 'circle') {
        if (!circleCuts.has(source)) {
            circleCuts.set(source, PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings))
        }
        const shared = circleCuts.get(source)
        polygons = shared?.cuts.length || source.replacementChains
            ? sampleSplitToroidalCircle(part, settings, shared)
            : [sampleUncutCircle(part, surface, settings)]
    } else {
        const samples = curve.type === 'line'
            ? sampleProjectedLineEdge(edge, surface, settings, pcurve, { domain: meshDomain,
                /**
                 * Computes evaluator for companion edge sampling.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {unknown} Value produced by the current operation.
                 */
                evaluator: (parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter) })
            : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, { retainedEvaluation: source.evaluation })
        polygons = [samples.map((sample) => ({ ...sample, uv: TorusPcurveWire.evaluatePcurve(pcurve, sample.parameter) }))]
    }
    const reversed = part[0].parameter > part.at(-1).parameter
    return polygons.filter((polygon) => polygon.length >= 2).map((polygon) =>
        reversed === (polygon[0].parameter > polygon.at(-1).parameter) ? polygon : polygon.toReversed()
    )
}

/**
 * Retains edge discretization's original curve parameters and both topological endpoints of a closed circle.
 * @param {unknown} part Part used by the operation.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @returns {{ position: number[], parameter: unknown, uv: unknown[] }[]} Uncut circle.
 */
function sampleUncutCircle(part, surface, settings) {
    const { source, pcurve, meshDomain } = part
    const { edge, curve } = source
    const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).slice()
    if (!points.length) {
        return []
    }
    const isClosed = Math.abs(source.domain[1] - source.domain[0] - TAU) < PARAMETRIC_COINCIDENCE_TOLERANCE
    if (isClosed && !points.at(-1).every((value, axis) => value === edge.end[axis])) {
        points.push(WorkingPoint.copy(edge.end, edge.end.slice()))
    }
    const reversed = source.circleRange.sweep < 0
    const midpoint = 0.5 * (meshDomain[0] + meshDomain[1])
    return points.map((position, index) => {
        let parameter
        if (index === 0) {
            parameter = meshDomain[reversed ? 1 : 0]
        } else if (index === points.length - 1) {
            parameter = meshDomain[reversed ? 0 : 1]
        } else {
            const retained = CircleSampleParameters.getRetainedParameter(position, curve)
            parameter = retained + TAU * Math.round((midpoint - retained) / TAU)
        }
        return { position, parameter, uv: TorusPcurveWire.evaluatePcurve(pcurve, parameter) }
    })
}

/** Samples a full-period toroidal band with an interior trim wire. */
export class TorusBandWithHole {
    /**
     * Samples the rectangular material patch formed when topology repair closes two U-open toroidal wires.
     * @param {object} face Face descriptor.
     * @param {object} surface Toroidal surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled torus band.
     */
    static sample(face, surface, settings) {
        const config = resolveFullPeriodToroidalBandWithInnerLoopConfig(face, surface, settings)
        if (!config) {
            return PlanarGeometry.createEmptySample()
        }

        const wire = TorusBandWithHole.#buildToroidalClassifierWire(config, surface, settings)
        const boundaryLoop = wire.classifierLoop
        if (boundaryLoop.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryUvs = wire.frontierLoop.map((sample) => sample.uv)
        const interiorSamples = TorusBandWithHole.#buildFullPeriodToroidalInteriorSamples(boundaryLoop, surface, settings)
        const geometryScale = TorusRangeReplay.buildRangeScale({ parameterSamples: boundaryLoop }, surface, settings)
        const traceFace = String(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ?? '')
        const traceReplay = traceFace === '*' || traceFace === String(face.id)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            boundaryUvs,
            interiorSamples.map((sample) => sample.uv),
            {
                boundaryInsertionOrder: 'sum',
                constraintEdges: wire.boundaryConstraintEdges,
                constraintBoundaryEdges: wire.boundaryConstraintEdges,
                interiorInsertionOrder: 'sum',
                constraintMode: 'replay',
                retainReplayState: traceReplay,
                collectReplayOutcomes: traceReplay || globalThis.process?.env?.TRACE_CAD_TORUS_INNER_BAND === '1',
                geometryScale
            }
        )
        if (traceReplay) {
            // Preserve the real owner/placement context for the same stage comparison
            // already exposed by the single-wire torus replay.
            globalThis.__torusReplayDebugResult = {
                faceId: face.id,
                face,
                surface,
                settings,
                wire,
                geometryScale,
                seedUvs: interiorSamples.map((sample) => sample.uv),
                frontier: StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, [], {
                    boundaryInsertionOrder: 'sum',
                    constraintEdges: wire.boundaryConstraintEdges,
                    constraintBoundaryEdges: wire.boundaryConstraintEdges,
                    constraintMode: 'replay',
                    geometryScale
                }),
                triangulation
            }
        }
        let positions = [...wire.frontierLoop.map((sample) => sample.position), ...interiorSamples.map((sample) => sample.position)]
        if (globalThis.process?.env?.TRACE_CAD_TORUS_INNER_BAND === '1') {
            console.error(
                'TRACE_TORUS_INNER_BAND',
                JSON.stringify({
                    faceId: face.id,
                    seamRange: config.seamRange,
                    seamCurveOrigin: config.curveOrigin,
                    meshingInputs: {
                        linearDeflection: settings.linearDeflection,
                        angularDeflection: settings.angularDeflection,
                        minimumCurveLength: settings.minimumCurveLength,
                        lengthUnitScale: settings.lengthUnitScale,
                        workingLinearDeflection: settings.workingLinearDeflection,
                        workingDeflectionSource: settings.workingDeflectionSource,
                        workingMinimumCurveLength: settings.workingMinimumCurveLength,
                        workingMinimumCurveLengthSource: settings.workingMinimumCurveLengthSource,
                        edgeGate: EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings),
                        supportTransform: settings.supportTransform,
                        workingSurfaceTransform: settings.workingSurfaceTransform
                    },
                    boundaryCount: boundaryLoop.length,
                    boundaryUvs,
                    geometryScale,
                    constraintEdges: wire.constraintEdges,
                    boundaryConstraintEdges: wire.boundaryConstraintEdges,
                    interiorUvs: interiorSamples.map((sample) => sample.uv),
                    interiorCount: interiorSamples.length,
                    triangulationPositions: positions.length,
                    triangulationTriangles: triangulation.indices.length / 3,
                    replayOutcomes: triangulation.replayOutcomes
                })
            )
        }
        if (triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        // Bind retained frontier slots and then interior nodes in triangle traversal order.
        const committed = collectTriangulationNodes(
            triangulation.indices,
            wire.frontierLoop.map((_, index) => index)
        )
        positions = committed.sourceIndices.map((index) => positions[index])
        // The frontier is fixed once triangulated; read its V extent on first use, not per node.
        let boundaryVRange = null
        const normals = positions.map((position) => {
            boundaryVRange ??= TorusPeriodicSampling.resolveBoundaryVRange(boundaryUvs)
            const evaluation = AnalyticGeometry.evaluateSurface(surface, TorusPeriodicSampling.projectPositionToUvInVRange(surface, position, boundaryVRange))
            return face.sameSense ? evaluation.normal : evaluation.normal.map((value) => -value)
        })
        // Mesh generation commits the UV mesh's winding. Face triangle export
        // reverses all triangles together when the owning face is reversed.
        if (!face.sameSense) {
            const { indices } = committed
            for (let index = 0; index < indices.length; index += 3) {
                ;[indices[index + 1], indices[index + 2]] = [indices[index + 2], indices[index + 1]]
            }
        }

        return {
            positions,
            normals,
            indices: committed.indices,
            // Mesh generation registers each UV frontier identity before collecting triangles.
            // Periodic seam nodes can share XYZ and surface normals without sharing a node.
            retainedBoundaryVertexCount: boundaryUvs.length
        }
    }

    /**
     * Allocates the curve polygons of a composed torus face in topology replacement occurrence order.
     * @param {object} config Original support seam and placed pcurves on the trimmed support.
     * @param {object} surface Toroidal surface.
     * @param {object} settings Edge owner tolerances and working units.
     * @returns {object} Ordered frontier nodes, constraints and normalized classifier loop.
     */
    static #buildToroidalClassifierWire(config, surface, settings) {
        const { ordered, seams, curveOrigin, seamRange } = config
        const circleCuts = new Map()
        const polygons = ordered.map((part) => part.source ? sampleComposedToroidalEdge(part, surface, settings, circleCuts) : null)
        const seamCurve = TorusSeamCurve.buildMissingSeamCurve(surface, curveOrigin[0], ...seamRange, false, settings, curveOrigin[1])
        const parameters = TorusBandWithHole.#sampleToroidalSeamParameters(seamCurve, seams, surface, settings)
        if (parameters.length < 2 || polygons.some((pieces) => pieces?.length === 0)) {
            return buildComposedToroidalWire([])
        }

        const seamIdentity = {}
        const occurrences = []
        for (const [index, part] of ordered.entries()) {
            if (part.source) {
                for (const samples of polygons[index]) {
                    occurrences.push({ samples, identity: {} })
                }
                continue
            }
            const previous = (index + ordered.length - 1) % ordered.length
            const next = (index + 1) % ordered.length
            // Topology replacement expands children in storage order. The two topological endpoints
            // of the parent still follow its own orientation at the seam junction.
            const previousChildren = polygons[previous]
            const nextChildren = polygons[next]
            const start = (TorusBandWithHole.#isReversed(ordered[previous]) ? previousChildren[0] : previousChildren.at(-1)).at(-1)
            const end = (TorusBandWithHole.#isReversed(ordered[next]) ? nextChildren.at(-1) : nextChildren[0])[0]
            const samples = (TorusBandWithHole.#isReversed(part) ? parameters.toReversed() : parameters).map((parameter) => {
                const uv = TorusPcurveWire.evaluatePcurve(part.pcurve, parameter)
                return TorusBandWithHole.#buildFullPeriodToroidalSideSample(surface, uv[0], uv[1], seamCurve, parameter, settings)
            })
            samples[0].position = start.position
            samples.at(-1).position = end.position
            occurrences.push({ samples, identity: seamIdentity })
        }
        const wire = buildComposedToroidalWire(occurrences)
        if (globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID) {
            Object.assign(wire, { debugSeamCurve: seamCurve, debugSeamCurveU: curveOrigin[0], debugSeamU: config.seamU })
        }
        return wire
    }

    /**
     * Reports the topological traversal relative to the 3D curve storage direction.
     * @param {unknown[]} part Part used by the operation.
     * @returns {boolean} Whether the input meets the reversed condition.
     */
    static #isReversed(part) {
        return part[0].parameter > part.at(-1).parameter
    }

    /**
     * Discretizes the single 3D seam curve, retaining its translated pcurve parameters.
     * @param {object|null} seamCurve Curve constructed once for both seam pcurves.
     * @param {object} settings Shared edge-owner mesh settings.
     * @param {object[][]} seams The two pcurve representations of the same seam.
     * @param {object} surface Source toroidal support.
     * @returns {number[]} Physical 3D curve parameters including both endpoints.
     */
    static #sampleToroidalSeamParameters(seamCurve, seams, surface, settings) {
        if (!seamCurve) {
            return []
        }
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        let parameters = TangentialDeflection.resolveBsplineParameters(seamCurve, seamCurve.domain[0], seamCurve.domain[1], edgeSettings)
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const deflection =
            Number(edgeSettings.workingDeflectionSource) === edgeSettings.linearDeflection
                ? edgeSettings.workingLinearDeflection
                : edgeSettings.linearDeflection * scale
        const minimumSize =
            Number(edgeSettings.workingMinimumCurveLengthSource) === edgeSettings.minimumCurveLength
                ? edgeSettings.workingMinimumCurveLength
                : edgeSettings.minimumCurveLength * scale
        const sourceParameterCount = parameters.length
        // Pcurve deflection refinement checks both retained pcurve occurrences
        // after curve sampling samples the approximated 3D seam. Its interval prefix size is
        // captured once before either owner inserts new midpoint parameters.
        for (const { pcurve } of seams) {
            parameters = ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
                parameters,
                (parameter) => TorusPcurveWire.evaluatePcurve(pcurve, parameter),
                (uv) => AnalyticGeometry.evaluateSurface(workingSurface, uv).position,
                deflection,
                minimumSize,
                sourceParameterCount
            )
        }
        return parameters
    }

    /**
     * Retains the 3D curve position and distinct UV identity of one seam occurrence.
     * @param {object} surface Toroidal support.
     * @param {number} seamU U coefficient of this seam occurrence.
     * @param {number} vValue Healed V parameter.
     * @param {object|null} seamCurve 3D seam curve shared by both occurrences.
     * @param {number} parameter Original curve parameter before pcurve translation.
     * @param {object} settings Working units and meshing tolerances.
     * @returns {object} Frontier sample with curve-owned position.
     */
    static #buildFullPeriodToroidalSideSample(surface, seamU, vValue, seamCurve, parameter, settings) {
        const scale = Number(settings.lengthUnitScale) || 1
        const position = seamCurve ? BsplineCurve.evaluatePoint(seamCurve, parameter) : AnalyticGeometry.evaluateSurface(surface, [seamU, vValue]).position
        const working = seamCurve?.workingUnitCurve
            ? BsplineCurve.evaluatePoint(seamCurve.workingUnitCurve, parameter)
            : AnalyticGeometry.evaluateSurface(buildWorkingToroidalSurface(surface, scale), [seamU, vValue]).position
        return {
            position: WorkingPoint.retain(position, working, scale),
            uv: [seamU, vValue],
            parameter
        }
    }

    /**
     * Builds ordered interior torus samples for one full-period classifier wire.
     *
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Classifier wire samples.
     * @param {object} surface Toroidal surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Interior samples.
     * @private
     */
    static #buildFullPeriodToroidalInteriorSamples(boundaryLoop, surface, settings) {
        const boundaryUvs = boundaryLoop.map((sample) => sample.uv)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = buildWorkingToroidalSurface(surface, scale)
        // The range replay returns only nodes strictly inside `boundaryUvs`.
        const interiorUvs = TorusRangeReplay.resolveInteriorUvs({ parameterSamples: boundaryLoop }, boundaryUvs, surface, settings)
        return interiorUvs.map((uv) => {
            const sample = TorusPeriodicSampling.buildSample(surface, uv)
            WorkingPoint.retain(sample.position, AnalyticGeometry.evaluateSurface(workingSurface, uv).position, scale)
            return sample
        })
    }
}

/** Samples trimmed toroidal loops, rectangular patches, and boundary polygons. */
export class TrimmedTorusPatches {
    /**
     * Samples the trimmed surface loop.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation with `sourceKind`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `supportTransform`.
     * @returns {unknown} Value produced by the current trimmed surface loop.
     */
    static sampleTrimmedSurfaceLoop(face, surface, settings) {
        if (surface?.type === 'sphere') {
            const singleCircleCapSample = SphericalCaps.sampleSingleCircleCap(face, surface, settings)
            if (singleCircleCapSample.indices.length > 0) {
                return singleCircleCapSample
            }
        }

        if (surface?.type === 'bspline_surface') {
            const bsplineSample = sampleBsplineTrimControlReplay(face, surface, settings)
            if (bsplineSample.indices.length > 0 || bsplineSample.replayComplete === true) {
                return bsplineSample
            }
        }

        // A straight 3D curve trim can have a curved pcurve enclosing material on a
        // revolution. Transfer that pcurve before testing the 3D curve polygon size.
        const computedRevolutionSample = TrimmedTorusPatches.#sampleBoundaryParamsRangeRevolutionPatch(face, surface, [], settings)
        if (computedRevolutionSample.indices.length > 0 || computedRevolutionSample.replayComplete === true) {
            return computedRevolutionSample
        }

        const bsplineWireReplay = BsplineSurfaceWire.sampleWireReplay(face.bounds[0], surface, settings)
        const loopSamples = bsplineWireReplay?.classifierLoop ?? RuledWireLoops.sampleLoop(face.bounds[0], surface, settings)
        if (loopSamples.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const loopUvs = PeriodicUv.unwrapLoopUvs(surface, loopSamples)
        const orientedLoop = PlanarGeometry.orientLoopSamples(
            loopSamples.map((sample, index) => ({
                position: sample.position,
                uv: loopUvs[index]
            })),
            1
        )

        const revolutionBoundaryGridSample = TrimmedTorusPatches.#sampleBoundaryParamsRangeRevolutionPatch(face, surface, orientedLoop, settings)
        if (revolutionBoundaryGridSample.indices.length > 0) {
            return revolutionBoundaryGridSample
        }

        if (surface?.type === 'torus') {
            const toroidalSample = TrimmedTorusPatches.sampleRectangularPatch(face, surface, settings)
            if (toroidalSample.indices.length > 0) {
                return toroidalSample
            }
        }

        if (surface?.type === 'sphere') {
            const mixedBoundarySphereCapSample = sampleMixedBoundarySphericalCapPatch(face, surface, settings)
            if (mixedBoundarySphereCapSample.indices.length > 0) {
                return mixedBoundarySphereCapSample
            }

            const sphericalSeamSample = SphericalSeam.sampleSeamPatch(face, surface, settings)
            if (sphericalSeamSample.indices.length > 0) {
                return sphericalSeamSample
            }

            const sphericalTriangleSample = SphericalTriangles.sampleTriangularPatch(face, surface, orientedLoop, settings)
            if (sphericalTriangleSample.indices.length > 0) {
                return sphericalTriangleSample
            }
        }

        if (surface?.type === 'torus' || surface?.type === 'sphere') {
            const uvGridSample = sampleTrimmedSurfaceUvGrid(surface, face.sameSense, orientedLoop, settings)
            if (uvGridSample.indices.length > 0) {
                return uvGridSample
            }
        }

        const orientedLoopUvs = orientedLoop.map((sample) => sample.uv)
        const indices = PlanarMesher.triangulate(orientedLoopUvs.map((uv) => [uv[0], uv[1], 0])).indices
        if (indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const sample = TriangleRefinement.refineTrimmedSurfaceTriangles(
            surface,
            face.sameSense,
            orientedLoop,
            orientedLoopUvs,
            indices,
            settings
        )
        // No step above divides the triangles of a turned profile that the exact sampler does not know. They run from wire to wire as chords.
        return surface?.type === 'surface_of_revolution' ? { ...sample, isUnrefined: true } : sample
    }

    /**
     * Samples a torus wire through stored pcurves and range-node insertion.
     * @param {object} face Face descriptor.
     * @param {object} surface Toroidal support surface.
     * @param {object} settings Meshing settings.
     * @returns {object} Sampled geometry, or an empty sample for unsupported pcurves.
     */
    static sampleRectangularPatch(face, surface, settings) {
        return TorusStoredWire.sampleStoredPcurveTorusWire(face, surface, settings) ?? PlanarGeometry.createEmptySample()
    }

    /**
     * Samples a non-canonical surface of revolution with the boundary-parameter range splitter.
     *
     * boundary parameter subdivision registers every discretized frontier U/V coordinate,
     * applies the NURBS analytical filter to both series, and inserts the retained Cartesian product.
     * This applies to the general surface class regardless of the basis-curve shape; canonical cones,
     * cylinders, spheres, and tori are described separately and keep their dedicated splitters.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Projected trim frontier.
     * @param {{linearDeflection: number, minimumCurveLength?: number, angularDeflection?: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[], replayComplete?: boolean}} Ordered sampled patch. An empty
     *     complete one tells that the wire is a ring around the axis, which other samplers for a single wire cannot mesh either.
     * @private
     */
    static #sampleBoundaryParamsRangeRevolutionPatch(face, surface, boundaryLoop, settings) {
        if (surface?.type !== 'surface_of_revolution' || (face?.bounds?.length ?? 0) !== 1) {
            return PlanarGeometry.createEmptySample()
        }

        if (['line', 'circle', 'bspline_curve'].includes(surface.basisCurve?.type)) {
            const replay = AnalyticWireReplay.buildWireReplay(face.bounds[0], surface, settings, face.sameSense, { polygonsOnly: true })
            const revolvedMesh = replay && sampleRevolutionTrimFrontier(face, surface, settings, replay)
            if (revolvedMesh?.indices.length || revolvedMesh?.replayComplete) {
                return revolvedMesh
            }
        }

        if (boundaryLoop.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        const normalizedLoop = PlanarGeometry.orientLoopSamples(BoundaryRangeSplitter.normalizeLoop(surface, boundaryLoop), 1)
        if (normalizedLoop.length !== boundaryLoop.length) {
            return PlanarGeometry.createEmptySample()
        }

        const interiorUvs = BoundaryRangeSplitter.collectInteriorUvs(surface, settings, normalizedLoop)
        if (!Array.isArray(interiorUvs) || interiorUvs.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryUvs = normalizedLoop.map((sample) => sample.uv)
        const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(surface, boundaryUvs, settings)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, {
            computedCircleSelection: true,
            ...(rangeScale
                ? {
                      geometryScale: {
                          rangeU: rangeScale.rangeU,
                          rangeV: rangeScale.rangeV,
                          deltaU: rangeScale.gridStepU,
                          deltaV: rangeScale.gridStepV
                      }
                  }
                : {})
        })
        if (triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        // The grid follows the nodes of the wire. Nothing here measures how far the triangles between them are from the surface.
        return {
            ...DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, normalizedLoop, triangulation),
            isUnrefined: true
        }
    }
}
