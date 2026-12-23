import { PcurveWireOrder } from '../../pcurves/wire-order.mjs'
import { TorusSeamCurve, TorusIsoCircle, TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { WirePcurveSupport, selectLackingPcurveFix } from '../../pcurves/wire-pcurves.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { resolveSpindlePeriodicDomain } from '../../../../brep/topology/spindle-periodic-domain.mjs'
import { TorusStoredWire } from './pcurves/stored-pcurve-wire.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TorusRangeReplay, buildToroidalPolygonSample, buildWorkingToroidalSurface } from './periodic-latitude-band.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { TorusMeridianPcurveContext } from './pcurves/meridian-pcurve-context.mjs'
import { CircularArcApproximation } from './missing-seam.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters, EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

/**
 * Applies missing seam repair's degenerate spindle wire and its generated meridian.
 * Face repair places the companion pole at phi or PI+phi, with
 * phi=acos(-R/r), then shell assembly removes the two degenerate latitude edges.
 * The retained boundary therefore consists of two occurrences of one C1 seam.
 * @param {object} face Transferred degenerate period-open face.
 * @param {object} surface Toroidal support in document coordinates.
 * @param {object} settings Meshing units and edge budget.
 * @returns {object|null} Classifier and frontier, or unsupported wire repair.
 */
function buildSpindleDegenerateWire(face, surface, settings) {
    const domain = resolveSpindlePeriodicDomain(face, surface)
    if (!domain) {
        return null
    }
    const { cut, startV: v0, endV: v1, vShift } = domain
    const scale = Number(settings.lengthUnitScale) || 1
    const working = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const lower = Math.min(v0, v1),
        upper = Math.max(v0, v1)
    const period = 2 * Math.PI
    const cuts = [lower]
    for (let index = Math.floor(lower / period) + 1; index * period < upper; index += 1) {
        const cutV = index * period
        if (cutV - lower > 1e-9 && upper - cutV > 1e-9) {
            cuts.push(cutV)
        }
    }
    cuts.push(upper)
    const parts = []
    for (let index = 1; index < cuts.length; index += 1) {
        const [first, last] = cuts.length > 2
            ? PeriodicReplacementRange.copyEdgeReplacementRange(lower, upper, cuts[index - 1], cuts[index])
            : [cuts[index - 1], cuts[index]]
        const seamU = v0 > v1 ? cut + period : cut
        const curve = TorusSeamCurve.buildMissingSeamCurve(surface, seamU, first, last, false, settings, vShift)
        if (!curve) {
            return null
        }
        let parameters = TangentialDeflection.resolveBsplineParameters(curve, first, last, settings)
        const initialNodeCount = parameters.length
        for (const bank of [cut + period, cut]) {
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings, {
                initialNodeCount,
                evaluation: {
                    /**
                     * Evaluates UV.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                     */
                    evaluateUv: (parameter) => [bank, parameter + vShift] }
            })
        }
        parts.push({ first, last, parameters, transferredCurve: curve.workingUnitCurve })
    }
    const sourceEdge = face.bounds.flatMap((bound) => bound.edges).find((edge) => edge.degeneratePeriodicPcurve)
    const minimumVertexTolerance = 1e-7 / scale
    let healedVertexTolerance = minimumVertexTolerance
    const degenerateParameters = []
    for (const parameter of [lower, upper]) {
        const vertexTolerance = parameter === domain.startV
            ? Math.max(minimumVertexTolerance, ...(sourceEdge?.vertexTolerances ?? [0]))
            : minimumVertexTolerance
        const uvTolerance = 2 * Math.max(
            WirePcurveSupport.resolvePcurveResolution(surface, 0, vertexTolerance, settings),
            WirePcurveSupport.resolvePcurveResolution(surface, 1, vertexTolerance, settings)
        )
        const increaseTolerance = vertexTolerance * (2 * Math.PI) / uvTolerance
        const position = AnalyticGeometry.evaluateSurface(surface, [cut, parameter]).position
        const fix = selectLackingPcurveFix(surface, {
            previous: { uv: [cut, parameter], position },
            current: { uv: [cut + 2 * Math.PI, parameter], position },
            tolerance: vertexTolerance,
            increaseTolerance,
            precision: (Number(settings.workingRepairPrecision) || 1e-7) / scale,
            maximumTolerance: Math.max(1, Number(settings.workingRepairPrecision) || 0) / scale,
            // Wire gap repair does not bend pcurves when either incident edge is closed on the face.
            bendTolerances: null,
            edgeTolerances: null
        }, settings)
        if (fix.operation === 'degenerated') {
            degenerateParameters.push(parameter)
        }
        if (Number.isFinite(fix.increaseTolerance)) {
            healedVertexTolerance = Math.max(healedVertexTolerance, 1.001 * fix.increaseTolerance)
        }
    }
    // Wire gap repair inserts a pole edge at each repaired junction. Wire ordering
    // can rotate or reverse that open chain before meshing registers any nodes.
    const firstBank = v0 < v1 ? 1 : 0
    const secondBank = 1 - firstBank
    const forwardParts = v0 < v1 ? parts : parts.toReversed()
    /**
     * Evaluates a seam bank's translated line pcurve.
     * @param {number} bank Bank used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {unknown} Value produced by the current operation.
     */
    const from = (bank, parameter) => [cut + bank * period, parameter + vShift]
    const occurrences = []
    if (degenerateParameters.includes(v0)) {
        occurrences.push({ kind: 'pole', parameter: v0, begin: from(secondBank, v0), end: from(firstBank, v0) })
    }
    for (const part of forwardParts) {
        const begin = v0 < v1 ? part.first : part.last
        const end = v0 < v1 ? part.last : part.first
        occurrences.push({ kind: 'seam', part, bank: firstBank, begin: from(firstBank, begin), end: from(firstBank, end) })
    }
    if (degenerateParameters.includes(v1)) {
        occurrences.push({ kind: 'pole', parameter: v1, begin: from(firstBank, v1), end: from(secondBank, v1) })
    }
    for (const part of forwardParts.toReversed()) {
        const begin = v0 < v1 ? part.last : part.first
        const end = v0 < v1 ? part.first : part.last
        occurrences.push({ kind: 'seam', part, bank: secondBank, begin: from(secondBank, begin), end: from(secondBank, end) })
    }
    const order = PcurveWireOrder.resolvePcurveWireOrder(occurrences.map((edge) => edge.begin), occurrences.map((edge) => edge.end))
    if (order.length !== occurrences.length) {
        return null
    }
    const ordered = order.map((index) => ({ ...occurrences[Math.abs(index) - 1], reversed: index < 0 }))
    const frontierLoop = []
    const constraintEdges = []
    const banks = [[], []]
    const bankNodes = [new Map(), new Map()]
    const originalVertex = sourceEdge?.start
    /**
     * Registers one boundary node, retaining exact shared vertex coordinates.
     * @param {number} bank Bank used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {null} [part=null] Input part supplying `transferredCurve`.
     * @param {boolean} [endpoint=true] Whether to endpoint.
     * @returns {unknown} Value produced by the current operation.
     */
    const registerNode = (bank, parameter, part = null, endpoint = true) => {
        let node = bankNodes[bank].get(parameter)
        if (node !== undefined) {
            return node
        }
        const workingPoint = endpoint
            ? (parameter === domain.startV && Array.isArray(originalVertex)
                ? originalVertex.map((value) => value * scale)
                : AnalyticGeometry.evaluateSurface(working, [cut, parameter]).position)
            : BsplineCurve.evaluateAdaptorPoint(part.transferredCurve, parameter)
        const position = workingPoint.map((value) => value / scale)
        WorkingPoint.retain(position, workingPoint, scale)
        node = frontierLoop.length
        frontierLoop.push({ position, uv: from(bank, parameter) })
        bankNodes[bank].set(parameter, node)
        banks[bank].push(node)
        return node
    }
    const registered = new Set()
    for (const edge of ordered) {
        if (edge.kind === 'pole') {
            const fromBank = edge.begin[0] === cut ? 0 : 1
            const toBank = 1 - fromBank
            const first = registerNode(fromBank, edge.parameter)
            const last = registerNode(toBank, edge.parameter)
            constraintEdges.push(edge.reversed ? [last, first] : [first, last])
            continue
        }
        if (registered.has(edge.part)) {
            continue
        }
        registered.add(edge.part)
        // The first occurrence causes mesh generation to register every pcurve of
        // the physical edge in the order added by shape traversal.
        for (const occurrence of ordered.filter((other) => other.kind === 'seam' && other.part === edge.part)) {
            const indices = occurrence.part.parameters.map((parameter, index, values) =>
                registerNode(occurrence.bank, parameter, occurrence.part, index === 0 || index === values.length - 1))
            for (let index = 1; index < indices.length; index += 1) {
                constraintEdges.push(occurrence.bank === 0 ? [indices[index], indices[index - 1]] : [indices[index - 1], indices[index]])
            }
        }
    }
    for (const bank of banks) {
        bank.sort((a, b) => frontierLoop[a].uv[1] - frontierLoop[b].uv[1])
    }
    const classifierLoop = [...banks[1].slice(0, -1), ...banks[0].toReversed().slice(0, -1)].map((index) => frontierLoop[index])
    classifierLoop.parameterSamples = frontierLoop
    return {
        healedVertexTolerance,
        frontierLoop,
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        constraintEdges,
        boundaryConstraintEdges: constraintEdges.map((edge) => edge.slice())
    }
}

/** Recognizes a full toroidal vertex-loop face and samples its periodic domain. */
export class FullTorus {
    /**
     * Applies face construction's natural torus rectangle and Delaunay insertion.
     * The two physical isocircles each retain two pcurves. Their circular polygon
     * parameters precede the interior toroidal samples; connectivity is
     * determined in the range metric rather than prescribed for grid cells.
     * @param {object} face Source face and orientation.
     * @param {object} surface Toroidal support.
     * @param {object} settings Working units, edge and face deflections.
     * @returns {object} Mesh, or an empty unsupported sample.
     */
    static sample(face, surface, settings) {
        if (!FullTorus.#isVertexLoop(face, surface)) {
            return PlanarGeometry.createEmptySample()
        }
        const repaired = resolveSpindlePeriodicDomain(face, surface)
        // Surface parameter subdivision rejects a range no wider than parameter tolerance.
        if (repaired && repaired.vMax - repaired.vMin <= 1e-9) {
            return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
        }
        const wire = buildSpindleDegenerateWire(face, surface, settings) ?? FullTorus.#buildFullToroidalNaturalWire(surface, settings)
        const scale = TorusRangeReplay.buildRangeScale(wire.classifierLoop, surface, settings)
        const faceSettings = wire.healedVertexTolerance
            ? { ...settings, faceChordTolerance: Math.max(settings.faceChordTolerance ?? settings.linearDeflection, 2 * wire.healedVertexTolerance) }
            : settings
        const seeds = TorusRangeReplay.resolveInteriorUvs(wire.classifierLoop, wire.classifierBoundaryUvs, surface, faceSettings)
        const traceFace = String(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ?? '')
        const trace = traceFace === '*' || traceFace === String(face.id)
        const triangulation = TorusStoredWire.triangulateWire(wire, scale, seeds, {
            collectReplayOutcomes: trace,
            collectReplayDetails: trace,
            retainReplayState: trace
        })
        if (trace) {
            globalThis.__torusReplayDebugResult = {
                face,
                surface,
                settings,
                wire,
                geometryScale: scale,
                seedUvs: seeds,
                triangulation,
                frontier: TorusStoredWire.triangulateWire(wire, scale)
            }
        }
        return {
            ...buildToroidalPolygonSample(surface, face.sameSense, wire.frontierLoop, triangulation, settings, {
                triangleOrientation: 'face-winding'
            }),
            retainedBoundaryVertexCount: wire.frontierLoop.length
        }
    }

    /**
     * Reports the STEP vertex-loop representation of an untrimmed toroidal face.
     * @param {object} face Transferred face or face occurrence being processed with `bounds`, `computedNaturalBoundary`.
     * @param {object} surface Support surface descriptor for this operation.
     * @returns {boolean} Whether the input meets the full toroidal vertex loop face condition.
     */
    static #isVertexLoop(face, surface) {
        const bounds = face?.bounds ?? []
        return (
            surface?.type === 'torus' &&
            (face?.computedNaturalBoundary === true ||
                (bounds.length > 0 && bounds.every((bound) => bound.loopType === 'vertex' && !bound.edges?.length)))
        )
    }

    /**
     * Registers the two pcurve occurrences of each natural physical isocircle.
     * @param {object} surface Support surface descriptor for this operation with `xAxis`, `minorRadius`, `origin`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @returns {{ frontierLoop: { uv: (number|boolean)[], position: number[] }[], classifierLoop: unknown[], classifierBoundaryUvs: unknown[], constraintEdges: unknown[][], boundaryConstraintEdges: unknown[][] }} Full toroidal natural wire.
     */
    static #buildFullToroidalNaturalWire(surface, settings) {
        const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const workingScale = Number(settings.lengthUnitScale) || 1
        const workingSurface = buildWorkingToroidalSurface(surface, workingScale)
        const meridian = {
            type: 'circle',
            radius: surface.minorRadius,
            origin: surface.origin.map((value, axis) => value + surface.majorRadius * surface.xAxis[axis]),
            xAxis: surface.xAxis,
            yAxis: surface.zAxis
        }
        const latitude = {
            type: 'circle',
            radius: surface.majorRadius + surface.minorRadius,
            origin: surface.origin,
            xAxis: surface.xAxis,
            yAxis: surface.yAxis
        }
        const workingMeridian = {
            ...meridian,
            radius: workingSurface.minorRadius,
            origin: workingSurface.origin.map((value, axis) => value + workingSurface.majorRadius * workingSurface.xAxis[axis])
        }
        const workingLatitude = {
            ...latitude,
            radius: workingSurface.majorRadius + workingSurface.minorRadius,
            origin: workingSurface.origin
        }
        const frontierLoop = []
        const corners = new Map()
        const polygons = []
        const constraintEdges = []
        const boundaryConstraintEdges = []
        const corner = AnalyticGeometry.evaluateSurface(surface, [0, 0]).position
        const workingCorner = AnalyticGeometry.evaluateSurface(workingSurface, [0, 0]).position
        for (const [circle, workingCircle, axis] of [
            [meridian, workingMeridian, 1],
            [latitude, workingLatitude, 0]
        ]) {
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, FULL_TURN, edgeSettings)
            const parameters = [0]
            const step = FULL_TURN / count
            let parameter = 0
            for (let index = 1; index < count; index += 1) {
                parameter += step
                parameters.push(parameter)
            }
            parameters.push(FULL_TURN)
            for (const [fixed, reversed] of [
                [0, axis === 1],
                [FULL_TURN, axis === 0]
            ]) {
                const polygon = []
                for (const [index, parameter] of parameters.entries()) {
                    const uv = axis === 1 ? [fixed, parameter] : [parameter, fixed]
                    const endpoint = index === 0 || index === parameters.length - 1
                    const key = endpoint ? `${uv[0]}:${uv[1]}` : null
                    let node = endpoint ? corners.get(key) : undefined
                    if (node === undefined) {
                        node = frontierLoop.length
                        // Face construction constructs natural isocircles after STEP
                        // has transferred the surface origin and radii to working units.
                        const position = endpoint ? corner.slice() : AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                        WorkingPoint.retain(
                            position,
                            endpoint ? workingCorner : AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter),
                            workingScale
                        )
                        frontierLoop.push({ uv, position })
                        if (endpoint) {
                            corners.set(key, node)
                        }
                    }
                    polygon.push(node)
                }
                polygons.push(polygon)
                for (let index = 1; index < polygon.length; index += 1) {
                    const pair = [polygon[index - 1], polygon[index]]
                    constraintEdges.push(pair)
                    boundaryConstraintEdges.push(reversed ? pair.toReversed() : pair)
                }
            }
        }
        const [left, right, bottom, top] = polygons
        const cycle = [...left.toReversed().slice(0, -1), ...bottom.slice(0, -1), ...right.slice(0, -1), ...top.toReversed().slice(0, -1)]
        const classifierLoop = cycle.map((index) => frontierLoop[index])
        classifierLoop.parameterSamples = frontierLoop
        return {
            frontierLoop,
            classifierLoop,
            classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
            constraintEdges,
            boundaryConstraintEdges
        }
    }
}

const FULL_TURN = Math.PI * 2

const TAU = Math.PI * 2

/**
 * Applies face repair's missing latitude seam between two closed meridian wires.
 * The original edges and inserted shared seam are allocated in curve order, then the
 * torus range splitter and constrained Delaunay build the mesh from the retained pcurves.
 * @param {object} face Original topological face.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @returns {object} Sampled geometry, or an empty sample for another wire structure.
 */
export function sampleSeparateToroidalMeridianBoundsPatch(face, surface, settings) {
    const wire = buildToroidalMeridianWire(face, surface, settings)
    if (!wire) {
        return PlanarGeometry.createEmptySample()
    }
    const geometryScale = TorusRangeReplay.buildRangeScale(wire.classifierLoop, surface, settings, wire.computedSurfaceBounds)
    const seedUvs = TorusRangeReplay.resolveInteriorUvs(
        wire.classifierLoop,
        wire.classifierBoundaryUvs,
        surface,
        settings,
        [],
        wire.computedSurfaceBounds
    )
    const traceReplay = String(globalThis.process?.env?.DEBUG_TORUS_MERIDIAN_FACE_ID ?? '') === String(face.id)
    const triangulation = TorusStoredWire.triangulateWire(wire, geometryScale, seedUvs, {
        collectReplayOutcomes: traceReplay,
        retainReplayState: traceReplay
    })
    const sample = {
        ...buildToroidalPolygonSample(surface, face.sameSense, wire.frontierLoop, triangulation, settings),
        retainedBoundaryVertexCount: wire.frontierLoop.length
    }
    if (traceReplay) {
        globalThis.__torusMeridianReplayDebugResult = {
            face,
            surface,
            settings,
            wire,
            geometryScale,
            seedUvs,
            triangulation,
            sample,
            frontier: TorusStoredWire.triangulateWire(wire, geometryScale)
        }
    }
    return sample
}

/**
 * Composes the two periodic wires and registers both pcurves of the inserted seam.
 * @param {object} face Original face.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @returns {object|null} Classifier and allocated frontier.
 */
function buildToroidalMeridianWire(face, surface, settings) {
    const placement = TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, settings)
    if (!placement) {
        return null
    }
    const { context, uRange, seamV, composed, rawRange, seamOriginalOrigin } = placement
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const curve = buildLatitudeSeamCurve(surface, seamOriginalOrigin, ...rawRange, settings)
    if (!curve) {
        return null
    }
    let parameters = TangentialDeflection.resolveBsplineParameters(curve, ...rawRange, edgeSettings)
    // Pcurve deflection refinement visits both pcurves of the shared
    // missing seam, retaining the node count recorded before either owner refines it.
    const initialNodeCount = parameters.length
    for (const chain of composed.filter((entry) => entry.seam)) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, edgeSettings, {
            initialNodeCount,
            evaluation: {
                /**
                 * Evaluates the raw retained line used by the midpoint test.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    return TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
                }
            }
        })
    }
    const ordered = composed.map((chain) => {
        if (!chain.seam) {
            return { ...sampleMeridian(chain.source, surface, settings), reversed: chain.reversed }
        }
        return {
            seam: true,
            reversed: chain.reversed,
            samples: parameters.map((parameter) => ({
                parameter,
                // Curve tessellation evaluates the adaptor in transferred units.
                // Keep its working-coordinate cache point evaluation before source conversion.
                position: WorkingPoint.retain(
                    BsplineCurve.evaluatePoint(curve, parameter),
                    BsplineCurve.evaluatePoint(curve.workingUnitCurve ?? curve, parameter),
                    curve.workingCurveScale ?? 1
                ),
                uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter)
            }))
        }
    })
    // Shell assembly's new seam shares the neighboring meridian vertices.
    // 3D edge sampling retains vertex position at both ends, even
    // when 3D edge curve reconstruction's approximation has a slightly different endpoint.
    for (const [index, chain] of ordered.entries()) {
        if (!chain.seam) {
            continue
        }
        const previous = ordered[(index + ordered.length - 1) % ordered.length]
        const next = ordered[(index + 1) % ordered.length]
        const previousEnd = previous.samples[previous.reversed ? 0 : previous.samples.length - 1]
        const nextStart = next.samples[next.reversed ? next.samples.length - 1 : 0]
        const first = chain.reversed ? nextStart.position : previousEnd.position
        const last = chain.reversed ? previousEnd.position : nextStart.position
        chain.samples[0].position = WorkingPoint.copy(first, first.slice())
        chain.samples.at(-1).position = WorkingPoint.copy(last, last.slice())
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(
        ordered.map((chain) => ({ ...chain, samples: chain.reversed ? chain.samples.toReversed() : chain.samples }))
    )
    const classifierLoop = healed.flatMap((chain) => chain.samples.slice(0, -1))
    const frontierLoop = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const edgePolygons = []
    const edgeParameters = []
    const allocated = new Set()
    /**
     * Registers one pcurve polygon in increasing 3D-curve parameter order.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} chain Ordered samples and parameter range for one edge occurrence with reversed, `samples`.
     * @returns {void}
     */
    const register = (chain) => {
        if (allocated.has(chain)) {
            return
        }
        allocated.add(chain)
        const samples = chain.reversed ? chain.samples.toReversed() : chain.samples
        const nodes = samples.map((sample) => {
            // Mesh generation registers every frontier point before the range splitter
            // resets the vertex inspector's tolerance. Its initial isotropic bound is
            // Linear tolerance^2 (vertex proximity test/mesh vertex index), and the
            // nearest registered UV wins; exact coordinate hashing loses healed joins.
            let node
            let minimumSquaredDistance = 1e-7 * 1e-7
            for (let index = 0; index < frontierLoop.length; index++) {
                const du = sample.uv[0] - frontierLoop[index].uv[0]
                const dv = sample.uv[1] - frontierLoop[index].uv[1]
                const squaredDistance = du * du + dv * dv
                if (squaredDistance < minimumSquaredDistance) {
                    node = index
                    minimumSquaredDistance = squaredDistance
                }
            }
            if (node === undefined) {
                node = frontierLoop.length
                frontierLoop.push(sample)
            }
            return node
        })
        edgePolygons.push(nodes)
        edgeParameters.push(samples.map((sample) => sample.parameter))
        for (let index = 0; index + 1 < nodes.length; index++) {
            constraintEdges.push([nodes[index], nodes[index + 1]])
            boundaryConstraintEdges.push(chain.reversed ? [nodes[index + 1], nodes[index]] : [nodes[index], nodes[index + 1]])
        }
    }
    for (const chain of healed) {
        if (chain.seam && !allocated.has(chain)) {
            // Shape traversal appends both representations in wire traversal order
            // (pcurve registration). Mesh generation consumes that stored list
            // on the first encounter of the physical seam, before the next edge.
            for (const occurrence of healed.filter((entry) => entry.seam)) {
                register(occurrence)
            }
        } else {
            register(chain)
        }
    }
    return {
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        edgePolygons,
        edgeParameters,
        context,
        uRange,
        seamV,
        computedSurfaceBounds: placement.computedSurfaceBounds,
        curve
    }
}

/**
 * Samples one original meridian with its retained circle parameters and pcurve.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with `edge`, `domain`, `curve`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @returns {{ source: unknown, samples: { parameter: number|null, position: number[], uv: unknown[] }[], reversed: boolean }} Meridian, or null when unavailable.
 */
function sampleMeridian(chain, surface, settings) {
    const [first, last] = chain.domain
    // The shared edge polygon includes both parameters even for a closed circle.
    // A second terminal sample changes mesh repair's endpoint ownership.
    const positions = RuledEdgeSampling.sampleEdgePoints(chain.edge, surface, settings)
    const samples = positions
        .map((position, index) => {
            let parameter = CircleSampleParameters.getRetainedParameter(position, chain.curve)
            while (parameter < first - 1e-9) {
                parameter += TAU
            }
            while (parameter > last + 1e-9) {
                parameter -= TAU
            }
            if (index === 0) {
                parameter = chain.edge.curveMatchesEdgeOrientation === false ? last : first
            }
            if (index === positions.length - 1) {
                parameter = chain.edge.curveMatchesEdgeOrientation === false ? first : last
            }
            return { parameter, position, uv: TorusPcurveWire.evaluatePcurve(chain.pcurve, parameter) }
        })
        .sort((a, b) => a.parameter - b.parameter)
    return { source: chain, samples, reversed: chain.edge.curveMatchesEdgeOrientation === false }
}

/**
 * Applies geometric operations's exact isoline conversion and its correspondence acceptance test.
 * @param {object} surface Support surface descriptor for this operation with `origin`, `majorRadius`, `minorRadius`.
 * @param {number[]} origin Origin used by the operation.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
 * @returns {object} Latitude seam curve.
 */
function buildLatitudeSeamCurve(surface, origin, first, last, settings) {
    // Geometric operations converts the transferred isoline. Building source-unit poles and
    // scaling them afterwards changes the seam parameters retained during curve sampling.
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        majorRadius: surface.majorRadius * scale,
        minorRadius: surface.minorRadius * scale
    }
    const circle = TorusIsoCircle.buildVIsoCircle(workingSurface, [0, origin[1]])
    const firstAngle = Math.max(0, first + origin[0])
    const lastAngle = Math.min(TAU, last + origin[0])
    // Geometric operations rejects an isoline outside the original support before its C1 fallback.
    if (lastAngle - firstAngle < 1e-9) {
        return TorusSeamCurve.approximateIsoCurve(surface, origin, 0, first, last, settings)
    }
    const conversion = CircularArcApproximation.buildQuasiAngularCircularArcBspline(firstAngle, lastAngle)
    const curve = {
        type: 'bspline_curve',
        degree: conversion.degree,
        domain: [first, last],
        knotVector: Array(conversion.degree + 1)
            .fill(first)
            .concat(Array(conversion.degree + 1).fill(last)),
        weights: conversion.weights,
        controlPoints: conversion.controlPoints.map(([x, y]) =>
            circle.origin.map((value, axis) => circle.radius * x * circle.xAxis[axis] + circle.radius * y * circle.yAxis[axis] + value)
        )
    }
    for (let index = 0; index <= 23; index++) {
        const parameter = first + ((last - first) * index) / 23
        const point = BsplineCurve.evaluatePoint(curve, parameter)
        const expected = AnalyticGeometry.evaluateSurface(workingSurface, [origin[0] + parameter, origin[1]]).position
        const delta = point.map((value, axis) => value - expected[axis])
        if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > 1e-5) {
            return TorusSeamCurve.approximateIsoCurve(surface, origin, 0, first, last, settings)
        }
    }
    return {
        ...curve,
        workingUnitCurve: curve,
        workingCurveScale: scale,
        controlPoints: curve.controlPoints.map((point) => point.map((value) => value / scale))
    }
}
