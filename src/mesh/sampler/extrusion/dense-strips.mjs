import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { EllipseSampleParameters, CircleSampleParameters, EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/wire-domain.mjs'
import { BsplineWireShifts } from '../bspline/wires/shifts.mjs'
import { WorkingExtrusionGeometry } from './working-geometry.mjs'
import { BsplineWireOrientation } from '../bspline/owner-seams.mjs'
import { BsplineRangeScale } from '../bspline/refinement/range-scale.mjs'
import { BsplineSurfaceExtrema } from '../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { resolveStoredPcurveCurveEndpoints, projectBsplineEdgePcurve } from '../bspline/rails/rail-pcurves.mjs'
import { ExtrusionPolygonBoundary } from './boundaries/complex-polygon.mjs'
import { EdgePointAccess, resolveBsplineEdgeParameterOverride } from '../sampling/overrides/edge-point-access.mjs'
import { WorkingUv } from '../geometry/working-point.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PlanarGeometry, buildPlanarBsplinePcurveSamplingSettings } from '../planar/geometry-utils.mjs'
import { buildInterpolatedProjectedLinearExtrusionCurveOnSurface } from '../bspline/projected-pcurves/extrusion-projection.mjs'
import { allocateSurfaceFrontier } from '../triangulation/mutable-triangle-edge-index.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../bspline/refinement/refinement-control-loop.mjs'
import { collectTriangulationNodes } from '../triangulation/frontier.mjs'

/**
 * Evaluates an analytic extrusion pcurve at the shared 3D polygon's retained parameters.
 * @param {object} edge Circle or ellipse boundary occurrence.
 * @param {object} surface Hosting extrusion.
 * @param {object} settings Meshing and projection settings.
 * @param {object} [options={}] Endpoint projection-cache seeds and optional transfer-only endpoint sampling.
 * @returns {object[]} Parameterized source-unit samples from the first to the last vertex, or an empty list when
 *     unsupported. A closed edge names its vertex twice, with the parameters of both ends.
 */
export function sampleAnalyticExtrusionEdge(edge, surface, settings, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (!['circle', 'ellipse'].includes(curve?.type)) {
        return []
    }
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
    let pcurve = domain ? RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface) : null
    if (domain && !pcurve) {
        pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...domain, {
            ...settings,
            ...options,
            modelPrecision: settings.repairPrecision ?? settings.modelPrecision,
            endpointProjectionSeeds:
                edge.curveMatchesEdgeOrientation === false ? options.endpointProjectionSeeds?.toReversed() : options.endpointProjectionSeeds
        })
    }
    if (options.endpointsOnly) {
        if (!domain || !pcurve) {
            return []
        }
        const parameters = edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
        return parameters.map((parameter, index) => ({
            position: index ? edge.end : edge.start,
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        }))
    }
    const samples = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).map((position) => {
        const parameter =
            curve.type === 'ellipse'
                ? EllipseSampleParameters.getRetainedParameter(position, curve)
                : CircleSampleParameters.getRetainedParameter(position, curve)
        return {
            position,
            parameter,
            pcurve,
            uv:
                pcurve && parameter !== null
                    ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                    : AnalyticGeometry.projectToSurface(surface, position)
        }
    })
    // Loop sampling omits the closing vertex of an ellipse. Its pcurve ends there one period away from its first point,
    // so that the vertex needs a sample of its own with the last parameter.
    const [first, last] = [samples[0], samples.at(-1)]
    const isOpen = samples.length > 1 && !PlanarGeometry.pointsEqual(first.position, last.position)
    if (isOpen && pcurve?.domain && Number.isFinite(first.parameter) && PlanarGeometry.pointsEqual(edge.start, edge.end)) {
        const parameter = pcurve.domain[last.parameter > first.parameter ? 1 : 0]
        samples.push({ position: edge.end.slice(), parameter, pcurve, uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) })
    }
    return samples
}

/** Builds dense sample strips for supported linear extrusions. */
export class DenseExtrusionStrips {
    static #boundaryAllocations = new WeakMap()

    /**
     * Samples a trimmed linear extrusion from analytic or B-spline edge pcurves.
     *
     * The mesher keeps these thin strips on the face-local pcurve rows for both B-spline rails, then inserts
     * surface control nodes into that classifier polygon. The generic ruled-strip zipper samples one
     * rail with a lower edge-level budget and can create long diagonals across the trim. Replaying the
     * dense rail rows before the control-node pass preserves the strip structure without using
     * model identifiers or stored coordinate templates.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered sample or an empty sample.
     */
    static sampleDenseLinearExtrusionBsplineStrip(face, surface, settings) {
        const replay = DenseExtrusionStrips.buildLinearExtrusionStripTriangulation(face, surface, settings)
        return replay ? DenseExtrusionStrips.#buildLinearExtrusionDenseStripSample(face, replay) : PlanarGeometry.createEmptySample()
    }

    /**
     * Applies a trimmed B-spline extrusion using the wire and deflection controller.
     * @param {object} face Trimmed face.
     * @param {object} surface Extrusion surface.
     * @param {object} settings Meshing settings in the active occurrence.
     * @returns {{boundaryLoop: {position: number[], uv: number[]}[], triangulation: object}|null} Replay.
     */
    static buildLinearExtrusionStripTriangulation(face, surface, settings) {
        if (!DenseExtrusionStrips.#shouldSampleDenseLinearExtrusionBsplineStrip(face, surface)) {
            return null
        }

        const boundaryLoop = DenseExtrusionStrips.buildLinearExtrusionBoundaryLoop(face, surface, settings)
        if (boundaryLoop.length < 3) {
            return null
        }

        // The splitter, analytical filter and Delaunay metric all consume
        // transferred geometry. Retain V before its document-unit division and
        // scale poles before evaluating chords or surface derivatives.
        const { workingSurface, workingBoundary, workingSettings, scale } = WorkingExtrusionGeometry.buildExtrusion(surface, boundaryLoop, settings)
        // NURBS parameter subdivision and deflection control consume the healed face budget;
        // Curve tessellation has already discretized the boundary with the edge budget.
        workingSettings.linearDeflection = Math.max(
            workingSettings.linearDeflection,
            settings.workingFaceLinearDeflection ?? (settings.faceChordTolerance ?? settings.linearDeflection) * scale
        )
        const allocation = DenseExtrusionStrips.#boundaryAllocations.get(boundaryLoop)
        const classifierUvs = workingBoundary.map((sample) => sample.uv)
        const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(workingSurface, classifierUvs, workingSettings)
        if (!rangeScale || !allocation?.chains) {
            return null
        }
        const frontier = allocateSurfaceFrontier(
            allocation.chains.map((chain) => ({
                ...chain,
                samples: WorkingExtrusionGeometry.buildExtrusionBoundary(chain.samples, scale)
            })),
            {
                ...rangeScale,
                deltaU: rangeScale.gridStepU,
                deltaV: rangeScale.gridStepV,
                toleranceU: rangeScale.computedTolerances[0],
                toleranceV: rangeScale.computedTolerances[1]
            }
        )
        if (!frontier) {
            return null
        }
        const storedWorkingBoundary = frontier.samples
        const computedBoundaryLoop = frontier.samples.map((sample) => ({
            ...sample,
            position: sample.position.map((v) => v / scale),
            uv: WorkingUv.retain([sample.uv[0], sample.uv[1] / scale], sample.uv, [1, scale])
        }))
        const boundaryUvs = storedWorkingBoundary.map((sample) => sample.uv)
        const constraintEdges = frontier.links
        const { uParams, vParams } = ExtrusionPolygonBoundary.resolveParamSets(workingSurface, face, workingSettings, workingBoundary)
        // NURBS parameter subdivision can return an empty surface-node batch for a trimmed interval.
        // Postprocessing after node insertion still commits the existing frontier;
        // a missing interior grid must not discard the independently discretized edge polygons.
        const acceptedSurfaceNodeUvs = ExtrusionPolygonBoundary.resolveAcceptedSurfaceNodeUvs(
            workingSurface,
            classifierUvs,
            uParams,
            vParams,
            workingSettings
        )
        const traceReplay = globalThis.__linearExtrusionBoundaryDebugResult?.face === face
        // Meshing inserts the complete range-splitter batch into the constrained frontier,
        // then checks deflection. Node rejection and diagonals come from that live topology.
        const triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(
            workingSurface,
            boundaryUvs,
            acceptedSurfaceNodeUvs,
            workingSettings,
            {
                targetInteriorCount: Infinity,
                allowPartial: true,
                triangulationMode: 'bowyer_watson',
                constraintMode: 'replay',
                constraintEdges,
                constraintBoundaryEdges: constraintEdges,
                // Deflection-controlled Delaunay refinement measures stored 3D curve frontier points,
                // which need not lie exactly on the surface at their retained pcurves.
                boundaryNodePositions: storedWorkingBoundary.map((sample) => sample.position),
                domainBoundaryUvs: classifierUvs,
                rangeScale,
                initialPreControlReplayFrontierAdjust: true,
                finalizePreControlReplayFrontierAdjust: false,
                preserveReplayTriangleOrder: true,
                // Deflection control allocates its map of examined links once for all passes.
                persistProcessedEdgesAcrossIterations: true,
                collectDiagnostics: traceReplay,
                debugPreControlSnapshots: traceReplay,
                debugControlReplayOutcomes: traceReplay
            }
        )
        if (globalThis.__linearExtrusionBoundaryDebugResult?.face === face) {
            Object.assign(globalThis.__linearExtrusionBoundaryDebugResult, {
                workingSurface,
                workingSettings,
                workingBoundary,
                storedWorkingBoundary,
                computedBoundaryLoop,
                constraintEdges,
                uParams,
                vParams,
                acceptedSurfaceNodeUvs,
                triangulation
            })
        }
        if (!triangulation || triangulation.positions.length < boundaryLoop.length) {
            return null
        }

        DenseExtrusionStrips.#boundaryAllocations.set(computedBoundaryLoop, { nodeOrder: computedBoundaryLoop.map((_, i) => i) })
        return {
            boundaryLoop: computedBoundaryLoop,
            workingSurface,
            workingBoundary: storedWorkingBoundary,
            workingScale: scale,
            triangulation: { ...triangulation, positions: triangulation.positions.map(([u, v]) => [u, v / scale]) }
        }
    }

    /**
     * Builds the dense pcurve-driven classifier boundary for one linear-extrusion strip.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Ordered boundary samples.
     * @internal
     */
    static buildLinearExtrusionBoundaryLoop(face, surface, settings) {
        const prepared = DenseExtrusionStrips.prepareLinearExtrusionCheckerChains(face, surface, settings)
        if (!prepared) {
            return []
        }
        const { edges, edgeSamplesByEdge, healed } = prepared
        const samples = []
        for (const chain of healed) {
            const oriented = chain.reversed ? chain.samples.toReversed() : chain.samples
            samples.push(...oriented.slice(0, -1))
        }
        // Mesh initialization allocates every pcurve on the current face
        // when it visits a physical edge. Both seam sides therefore precede the next rail.
        const pcurvesByEdge = new Map()
        for (const chain of healed) {
            const identity = chain.edge.physicalEdgeIdentity ?? chain.edge.id ?? chain.edge
            const pcurves = pcurvesByEdge.get(identity)
            if (pcurves) {
                pcurves.push(chain)
            } else {
                pcurvesByEdge.set(identity, [chain])
            }
        }
        const chains = pcurvesByEdge.size === healed.length ? healed : [...pcurvesByEdge.values()].flat()
        DenseExtrusionStrips.#boundaryAllocations.set(samples, { chains })
        const traceFace = String(globalThis.process?.env?.DEBUG_EXTRUSION_FACE_ID ?? '')
        if (traceFace === '*' || traceFace === String(face.id)) {
            globalThis.__linearExtrusionBoundaryDebugResult = {
                faceId: face.id,
                face,
                surface,
                settings,
                edgeSamples: edges.map((edge) => ({ edge, samples: edgeSamplesByEdge.get(edge) })),
                computedFrontierChains: healed,
                boundaryLoop: samples
            }
        }
        return samples
    }

    /**
     * Samples an extrusion connector's stored pcurve.
     *
     * A B-spline support can require a cubic pcurve even for a 3D line. When the
     * endpoint chord passes line fitting, shape healing projects both 3D line endpoints with point projection, then normalizes their UV chord
     * into a 2D direction whose parameter is the transferred 3D line parameter. Evaluating that line
     * at its terminal parameter is intentionally not identical to returning the projected endpoint;
     * the normalized direction's rounding contributes directly to the face range.
     *
     * @param {object} edge Line edge descriptor.
     * @param {object} surface Hosting linear-extrusion surface.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} settings Meshing settings.
     * @param {number[][]} positions Retained topological edge positions.
     * @param {{endpointProjectionSeeds?: (number[]|null)[], reverseProjectionWalk?: boolean}} [options={}] Endpoint-cache seeds in surface UV space.
     * @returns {{position: number[], uv: number[]}[]} Projected-line samples, or an empty list.
     */
    static sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, positions, options = {}) {
        if (surface?.type !== 'linear_extrusion' || edge?.curveType !== 'LINE' || positions.length < 2) {
            return []
        }

        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'line') {
            return []
        }

        const workingUnitScale = Math.max(Math.abs(Number(settings?.lengthUnitScale) || 1), 1e-12)
        const workingOrigin = curve.origin.map((component) => component * workingUnitScale)
        const direction = resolveTransferredLineDirection(curve, workingUnitScale)
        const retainedPcurve = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
        if (retainedPcurve) {
            return positions.map((position) => {
                const parameter = DenseExtrusionStrips.#resolveLinePointParameter(position, workingOrigin, direction, workingUnitScale)
                return { position, parameter, pcurve: retainedPcurve, uv: ProjectedPcurveEvaluation.evaluateUv(retainedPcurve, parameter) }
            })
        }
        const { workingSurface } = WorkingExtrusionGeometry.buildExtrusion(surface, [], settings)
        const firstPosition = edge.curveMatchesEdgeOrientation === false ? edge.end : edge.start
        const lastPosition = edge.curveMatchesEdgeOrientation === false ? edge.start : edge.end
        let firstParameter = DenseExtrusionStrips.#resolveLinePointParameter(firstPosition, workingOrigin, direction, workingUnitScale)
        let lastParameter = DenseExtrusionStrips.#resolveLinePointParameter(lastPosition, workingOrigin, direction, workingUnitScale)
        let firstPoint = firstPosition
        let lastPoint = lastPosition
        if (lastParameter < firstParameter) {
            ;[firstParameter, lastParameter] = [lastParameter, firstParameter]
            ;[firstPoint, lastPoint] = [lastPoint, firstPoint]
        }

        // Shape processing's string-backed shape-process settings round transfer precision to
        // six significant digits before pcurve construction generates the stored pcurve.
        // Use that same budget for connector projections and their shared corner cache.
        const modelPrecision = Number(settings?.repairPrecision) || Number(settings?.modelPrecision)
        const workingPrecision = Number.isFinite(modelPrecision) && modelPrecision > 0 ? modelPrecision * workingUnitScale : undefined
        // projected line construction projects the points evaluated by the
        // transferred 3D curve tessellator. Those endpoint values can differ slightly from the
        // topological vertices, and the difference is retained by the generated 2D line direction.
        const firstWorkingPoint = workingOrigin.map((component, axis) => component + firstParameter * direction[axis])
        const lastWorkingPoint = workingOrigin.map((component, axis) => component + lastParameter * direction[axis])
        const firstSeed = options?.endpointProjectionSeeds?.[edge.curveMatchesEdgeOrientation === false ? 1 : 0]
        const lastSeed = options?.endpointProjectionSeeds?.[edge.curveMatchesEdgeOrientation === false ? 0 : 1]
        const firstWorkingSeed = Array.isArray(firstSeed)
            ? (WorkingUv.read(firstSeed, [1, workingUnitScale]) ?? [firstSeed[0], firstSeed[1] * workingUnitScale])
            : null
        const lastWorkingSeed = Array.isArray(lastSeed)
            ? (WorkingUv.read(lastSeed, [1, workingUnitScale]) ?? [lastSeed[0], lastSeed[1] * workingUnitScale])
            : null
        if (surface.basisCurve.type === 'bspline_curve') {
            const workingCurve = { ...curve, origin: workingOrigin, direction, domain: [firstParameter, lastParameter] }
            const fitted = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(workingCurve, workingSurface, {
                lengthUnitScale: 1,
                modelPrecision: workingPrecision,
                endpointProjectionSeeds: [firstWorkingSeed, lastWorkingSeed],
                reverseProjectionWalk: options.reverseProjectionWalk
            })
            if (!fitted) {
                return []
            }
            const pcurve = WorkingExtrusionGeometry.exposeExtrusionPcurve(fitted, workingUnitScale)
            return positions.map((position) => {
                const parameter = DenseExtrusionStrips.#resolveLinePointParameter(position, workingOrigin, direction, workingUnitScale)
                return { position, parameter, pcurve, uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) }
            })
        }
        const firstCachedUv = firstWorkingSeed
            ? BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(workingSurface, firstWorkingPoint, firstWorkingSeed, { precision: workingPrecision })
            : null
        const lastCachedUv = lastWorkingSeed
            ? BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(workingSurface, lastWorkingPoint, lastWorkingSeed, { precision: workingPrecision })
            : null
        const firstProjection = firstCachedUv
            ? { uv: firstCachedUv }
            : (BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(workingSurface, firstWorkingPoint, { precision: workingPrecision }) ??
              (['circle', 'ellipse'].includes(surface.basisCurve.type)
                  ? { uv: AnalyticGeometry.projectToSurface(workingSurface, firstWorkingPoint) }
                  : null))
        const lastProjection = lastCachedUv
            ? { uv: lastCachedUv }
            : (BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(workingSurface, lastWorkingPoint, { precision: workingPrecision }) ??
              (['circle', 'ellipse'].includes(surface.basisCurve.type)
                  ? { uv: AnalyticGeometry.projectToSurface(workingSurface, lastWorkingPoint) }
                  : null))
        if (!firstProjection || !lastProjection || lastParameter - firstParameter <= 1e-9) {
            return []
        }

        let firstUv = firstProjection.uv
        let lastUv = lastProjection.uv
        if (['circle', 'ellipse'].includes(surface.basisCurve.type)) {
            // line fitting repairs all four projection probes before constructing a
            // chord. Equivalent seam endpoints must not create a full-turn diagonal.
            const probes = [
                firstUv.slice(),
                ...[1, 21].map((index) => {
                    const parameter = firstParameter + ((lastParameter - firstParameter) * index) / 22
                    const point = workingOrigin.map((value, axis) => value + parameter * direction[axis])
                    return (
                        BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(workingSurface, point, { precision: workingPrecision })?.uv ??
                        AnalyticGeometry.projectToSurface(workingSurface, point)
                    )
                }),
                lastUv.slice()
            ]
            const savedIndex = lastWorkingSeed ? 3 : firstWorkingSeed ? 0 : -1
            const saved = lastWorkingSeed ?? firstWorkingSeed
            BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, 2 * Math.PI, savedIndex, saved?.[0] ?? 0)
            firstUv = probes[0]
            lastUv = probes[3]
        }
        const delta = [lastUv[0] - firstUv[0], lastUv[1] - firstUv[1]]
        const uvLength = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1])
        const parameterLength = lastParameter - firstParameter
        if (!(uvLength > 0)) {
            return []
        }

        let lineDirection = [delta[0] / uvLength, delta[1] / uvLength]
        const directionSquared = lineDirection[0] * lineDirection[0] + lineDirection[1] * lineDirection[1]
        if (directionSquared !== 1) {
            const directionLength = Math.sqrt(directionSquared)
            lineDirection = [lineDirection[0] / directionLength, lineDirection[1] / directionLength]
        }
        const lineLocation = [firstUv[0] - firstParameter * lineDirection[0], firstUv[1] - firstParameter * lineDirection[1]]
        const usesLine = Math.abs(uvLength - parameterLength) <= 1e-9

        const workingPcurve = usesLine
            ? { type: 'line', origin: [...lineLocation, 0], direction: [...lineDirection, 0], domain: [firstParameter, lastParameter] }
            : {
                  type: 'bspline_curve',
                  degree: 1,
                  controlPoints: [
                      [...firstUv, 0],
                      [...lastUv, 0]
                  ],
                  knotVector: [firstParameter, firstParameter, lastParameter, lastParameter],
                  weights: null,
                  domain: [firstParameter, lastParameter]
              }
        const pcurve = {
            ...workingPcurve,
            ...(usesLine
                ? {
                      origin: [lineLocation[0], lineLocation[1] / workingUnitScale, 0],
                      direction: [lineDirection[0], lineDirection[1] / workingUnitScale, 0]
                  }
                : {
                      controlPoints: [
                          [firstUv[0], firstUv[1] / workingUnitScale, 0],
                          [lastUv[0], lastUv[1] / workingUnitScale, 0]
                      ]
                  }),
            workingUnitPcurve: workingPcurve,
            parameterScaleFactor: [1, workingUnitScale],
            projectionEndpointUvs: [firstUv, lastUv].map((uv) =>
                WorkingUv.retain([uv[0], uv[1] / workingUnitScale], uv, [1, workingUnitScale])
            )
        }
        return positions.map((position) => {
            const parameter = DenseExtrusionStrips.#resolveLinePointParameter(position, workingOrigin, direction, workingUnitScale)
            const uv = usesLine
                ? [lineLocation[0] + parameter * lineDirection[0], lineLocation[1] + parameter * lineDirection[1]]
                : [
                      firstUv[0] + ((lastUv[0] - firstUv[0]) * (parameter - firstParameter)) / parameterLength,
                      firstUv[1] + ((lastUv[1] - firstUv[1]) * (parameter - firstParameter)) / parameterLength
                  ]
            return {
                position,
                parameter,
                uv: WorkingUv.retain([uv[0], uv[1] / workingUnitScale], uv, [1, workingUnitScale]),
                pcurve
            }
        })
    }

    /**
     * Projects the original working wire, then applies both topology repair passes to its stored pcurves.
     * @param {object} face Trimmed extrusion face.
     * @param {object} surface Extrusion support.
     * @param {object} settings Meshing budgets and edge ownership.
     * @param {boolean} endpointsOnly Whether the caller needs only transfer-stage endpoints or the full mesh polygons.
     * @param {object} [bound] Specific wire in the face to transfer.
     * @returns {object|null} Original and shifted curves in STEP occurrence order with their working orientation.
     */
    static prepareExtrusionPcurveChains(face, surface, settings, endpointsOnly, bound = face?.bounds?.[0]) {
        const endpointProjectionCache = []
        const pcurveSettings = buildPlanarBsplinePcurveSamplingSettings(settings)
        const edges = bound?.edges ?? []
        const workingScale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const projectionPrecision =
            (Number(settings.repairPrecision) || Number(settings.modelPrecision) || 1e-7 / workingScale) * workingScale
        // line fitting protects an excessive projection tolerance and never matches below squared linear tolerance.
        const squareCacheTolerance = Math.max(projectionPrecision > 1 ? 1e-14 : projectionPrecision * projectionPrecision, 1e-14)
        // Ordered wire data composes the face and wire orientations before
        // Edge curve repair populates the shared endpoint projection cache.
        const wireReversed = (face.sameSense !== false) !== (bound?.sameSense !== false)
        const edgeSamplesByEdge = new Map()
        for (const edge of wireReversed ? edges.slice().reverse() : edges) {
            // Pcurve fitting compares the endpoints of the transferred 3D curve, which can differ
            // from a topological vertex even at the same end of the edge.
            const curveEnds = resolveStoredPcurveCurveEndpoints(edge, settings, surface)
            if (!curveEnds) {
                return null
            }
            const points = [curveEnds.first, curveEnds.last]
            const seeds = points.map(
                (point) => endpointProjectionCache.find((entry) => PlanarGeometry.squaredDistance3D(entry.point, point) < squareCacheTolerance)?.uv ?? null
            )
            const previous = endpointProjectionCache[0]
            const lastDistance = previous ? Math.sqrt(PlanarGeometry.squaredDistance3D(previous.point, points[1])) : Infinity
            const changeCycle = lastDistance < 1e-7 && Math.sqrt(PlanarGeometry.squaredDistance3D(previous.point, points[0])) > lastDistance
            const edgeSamples = DenseExtrusionStrips.#buildDenseLinearExtrusionEdgeSamples(edge, surface, settings, pcurveSettings, {
                endpointProjectionSeeds: edge.curveMatchesEdgeOrientation === false ? seeds.toReversed() : seeds,
                reverseProjectionWalk: changeCycle,
                endpointsOnly
            })
            if (edgeSamples.length < 2) {
                return null
            }
            edgeSamplesByEdge.set(edge, edgeSamples)
            // line fitting retains its endpoint projections before normalizing the chord.
            // Only the preceding curve's first/last pair is available to the next edge.
            const oriented = [edgeSamples[0], edgeSamples.at(-1)]
            if (edge.curveMatchesEdgeOrientation === false) {
                oriented.reverse()
            }
            const projected = edgeSamples[0].pcurve?.projectionEndpointUvs
            const endpoints = points.map((point, index) => ({ point, uv: projected?.[index] ?? oriented[index].uv }))
            endpointProjectionCache.splice(0, endpointProjectionCache.length, ...(changeCycle ? endpoints : endpoints.toReversed()))
        }

        // Topology repair shifts stored periodic pcurves before mesh repair joins their
        // endpoints. A conic extrusion has the same periodic U contract as a cylinder.
        const rawChains = edges.map((edge) => edgeSamplesByEdge.get(edge))
        let shifted = rawChains
        for (let pass = 0; pass < 2; pass++) {
            shifted = BsplineWireShifts.fix(edges, shifted, surface, settings, wireReversed)
        }
        edges.forEach((edge, index) => edgeSamplesByEdge.set(edge, shifted[index]))

        return { bound, edges, rawChains, shifted, edgeSamplesByEdge, wireReversed, workingScale }
    }

    /**
     * Publishes face repair's wire orientation for the shell's ordered shared-edge walk.
     * Projection and periodic wire shift correction keep the original face/bound senses; only the resulting
     * wire of stored pcurves is reversed by wire orientation correction/ordered wire data.
     * @param {object} face Original face before shell orientation.
     * @param {object} surface Extrusion surface.
     * @param {object} settings Transfer units, vertex tolerances and projection precision.
     * @returns {{reversed: boolean, edges: object[], chains: object[][]}|null} Wire decision and reusable original owner pcurves.
     */
    static transferExtrusionWireOrientation(face, surface, settings) {
        if (surface?.type !== 'linear_extrusion' || face?.bounds?.length !== 1 || !face.bounds[0].edges?.length) {
            return null
        }
        const wire = DenseExtrusionStrips.prepareExtrusionPcurveChains(face, surface, settings, true)
        if (!wire) {
            return null
        }
        const reversed = DenseExtrusionStrips.#isExtrusionWireReversed(face, wire)
        return reversed === null ? null : { reversed, edges: wire.edges, chains: wire.rawChains }
    }

    /**
     * Builds stored pcurve chains before node allocation for mesh repair and face meshing.
     * @param {object} face Trimmed extrusion face.
     * @param {object} surface Extrusion support.
     * @param {object} settings Meshing budgets and edge ownership.
     * @returns {object|null} Healed physical pcurve chains, or null when unsupported.
     */
    static prepareLinearExtrusionCheckerChains(face, surface, settings) {
        const wire = DenseExtrusionStrips.prepareExtrusionPcurveChains(face, surface, settings, false)
        if (!wire) {
            return null
        }
        const { bound, edges, wireReversed, workingScale, edgeSamplesByEdge } = wire
        const reoriented = face.wireOrientationHealed ? bound.shellWireReversed : DenseExtrusionStrips.#isExtrusionWireReversed(face, wire)
        const meshWireReversed = wireReversed !== (reoriented === true)
        // Shape traversal visits a forward face. Shape traversal orders its
        // oriented wire before mesh repair copies neighboring stored-pcurve ends.
        const meshEdges = meshWireReversed ? edges.toReversed() : edges
        const ordered = EdgeSampleChainUtils.orderWireIndices(
            meshEdges.map((edge) => {
                const chain = edgeSamplesByEdge.get(edge)
                return DenseExtrusionStrips.#toWorkingExtrusionChain(meshWireReversed ? chain.toReversed() : chain, workingScale)
            })
        )
        if (ordered.length !== edges.length) {
            return null
        }
        const healed = EdgeSampleChainUtils.healOrderedWire(
            ordered.map(({ sourceIndex, reversed }) => {
                const edge = meshEdges[sourceIndex]
                const chain = edgeSamplesByEdge.get(edge)
                return {
                    edge,
                    reversed: ((edge.curveMatchesEdgeOrientation === false) !== meshWireReversed) !== reversed,
                    samples: DenseExtrusionStrips.#toWorkingExtrusionChain(edge.curveMatchesEdgeOrientation === false ? chain.slice().reverse() : chain, workingScale)
                }
            })
        )
        for (const record of healed) {
            record.samples = record.samples.map((sample) => ({
                ...sample,
                uv: WorkingUv.retain([sample.uv[0], sample.uv[1] / workingScale], sample.uv, [1, workingScale])
            }))
        }
        for (const { edge, samples: chain } of healed) {
            edgeSamplesByEdge.set(edge, edge.curveMatchesEdgeOrientation === false ? chain.slice().reverse() : chain)
        }

        return { edges, edgeSamplesByEdge, healed }
    }

    /**
     * Reports whether a face has one supported closed pcurve wire on an extrusion.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {boolean} `true` when the dense strip sampler should run.
     * @private
     */
    static #shouldSampleDenseLinearExtrusionBsplineStrip(face, surface) {
        const edges = face?.bounds?.[0]?.edges ?? []
        if (surface?.type !== 'linear_extrusion' || (face?.bounds?.length ?? 0) !== 1 || edges.length === 0) {
            return false
        }

        if (edges.some((edge) => !['LINE', 'B_SPLINE_CURVE_WITH_KNOTS', 'CIRCLE', 'ELLIPSE'].includes(edge.curveType))) {
            return false
        }

        // Meshing triangulates the stored pcurve wire on the extrusion support.
        // Straight connectors can also arrive as B-splines or analytic trim curves;
        // their STEP representation does not change the meshing algorithm.
        return ['bspline_curve', 'circle', 'ellipse'].includes(surface.basisCurve?.type)
    }

    /**
     * Combines one shared 3D edge polygon with the hosting face's stored-pcurve coordinates.
     *
     * Owner-local pcurves reference the common topological edge points but retain independent UV
     * values. Matching by the shared 3D position preserves both halves of that representation; owner
     * inserts absent from the current pcurve are projected only as a fallback.
     *
     * @param {object} edge Boundary edge descriptor.
     * @param {object} surface Hosting linear-extrusion surface.
     * @param {object} settings Meshing settings carrying shared edge overrides.
     * @param {object} pcurveSettings Face-local pcurve sampling settings.
     * @param {object} options Original endpoint seeds in edge order, projection direction and whether only transfer endpoints are required.
     * @returns {{position: number[], uv: number[]}[]} Edge samples in edge orientation.
     * @private
     */
    static #buildDenseLinearExtrusionEdgeSamples(edge, surface, settings, pcurveSettings, options) {
        const { endpointProjectionSeeds, reverseProjectionWalk, endpointsOnly } = options
        if (['CIRCLE', 'ELLIPSE'].includes(edge.curveType)) {
            return sampleAnalyticExtrusionEdge(edge, surface, settings, { endpointProjectionSeeds, endpointsOnly })
        }
        if (edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS') {
            const positions = endpointsOnly ? [edge.start, edge.end] : RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            const projectedLineSamples = DenseExtrusionStrips.sampleLinearExtrusionConnectorLinePcurve(edge, surface, settings, positions, {
                reverseProjectionWalk,
                endpointProjectionSeeds
            })
            if (projectedLineSamples.length === positions.length) {
                return projectedLineSamples
            }
            return positions.map((position) => ({
                position,
                uv: AnalyticGeometry.projectToSurface(surface, position)
            }))
        }

        const projection = {
            reverseProjectionWalk,
            endpointProjectionSeeds: edge.curveMatchesEdgeOrientation === false ? endpointProjectionSeeds.toReversed() : endpointProjectionSeeds
        }
        if (endpointsOnly) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const { evaluation, domain } = projectBsplineEdgePcurve(edge, curve, surface, pcurveSettings, projection)
            if (!evaluation?.pcurve || !domain) {
                return []
            }
            const parameters = edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
            return parameters.map((parameter, index) => ({
                position: index ? edge.end : edge.start,
                parameter,
                pcurve: evaluation.pcurve,
                uv: evaluation.evaluateUv(parameter)
            }))
        }
        const sharedPoints = EdgePointAccess.resolveEdgePointOverride(edge, settings)
        const sharedParameters = sharedPoints ? resolveBsplineEdgeParameterOverride(edge, settings, sharedPoints) : null
        // 2D tessellation evaluates the retained owner pcurve at the parameters of the
        // common 3D polygon. Inverting unmatched XYZ points can choose a different
        // basis-curve extremum and discard the projected trim interval.
        return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, pcurveSettings, {
            // Pcurve deflection refinement visits every owner after this face has retained its 2D curve.
            ownerSamplingSettings: settings,
            ...projection,
            ...(sharedParameters?.every(Number.isFinite)
                ? { retainedSamples: sharedPoints.map((position, index) => ({ position, parameter: sharedParameters[index] })) }
                : {})
        })
    }

    /**
     * Resolves a transferred 3D line parameter by dot-product projection.
     *
     * @param {number[]} point Document-unit point.
     * @param {number[]} workingOrigin Working-unit line origin.
     * @param {number[]} direction Unit direction.
     * @param {number} workingUnitScale Document-to-scale.
     * @returns {number} Line parameter.
     * @private
     */
    static #resolveLinePointParameter(point, workingOrigin, direction, workingUnitScale) {
        const workingPoint = point.map((component) => component * workingUnitScale)
        return (
            (workingPoint[0] - workingOrigin[0]) * direction[0] +
            (workingPoint[1] - workingOrigin[1]) * direction[1] +
            (workingPoint[2] - workingOrigin[2]) * direction[2]
        )
    }

    /**
     * Evaluates one linear-extrusion UV triangulation while preserving exact boundary vertices.
     *
     * @param {object} face Face descriptor.
     * @param {object} replay Working geometry, frontier and registered UV triangulation.
     * @returns {{positions: number[][], workingUnitPositions: number[][], normals: number[][], indices: number[], preserveWinding: boolean, replayComplete: boolean, retainedBoundaryVertexCount: number}} Oriented triangulation with registered boundary nodes.
     * @private
     */
    static #buildLinearExtrusionDenseStripSample(face, replay) {
        const { boundaryLoop, triangulation, workingSurface, workingBoundary, workingScale } = replay
        const positions = []
        const workingUnitPositions = []
        const normals = []
        for (let index = 0; index < triangulation.positions.length; index += 1) {
            // Register XYZ before scaling rounds the stored UV.
            // Evaluate the transferred surface at that original UV, and retain XYZ
            // independently of the document-unit representation used by samplers.
            const uv = triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index]
            const evaluation = AnalyticGeometry.evaluateSurface(workingSurface, uv)
            const workingPoint = workingBoundary[index]?.position ?? evaluation.position
            workingUnitPositions.push(workingPoint)
            positions.push(boundaryLoop[index]?.position ?? workingPoint.map((value) => value / workingScale))
            normals.push(face.sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
        }

        const computedNodeOrder = DenseExtrusionStrips.#boundaryAllocations.get(boundaryLoop)?.nodeOrder ?? boundaryLoop.map((_, index) => index)
        const committedNodes = collectTriangulationNodes(triangulation.indices, computedNodeOrder)
        // Face triangle export reverses only for a reversed face. A coarse
        // chord can oppose the analytic normal while retaining the correct UV winding.
        const indices = committedNodes.indices
        if (face.sameSense === false) {
            for (let index = 0; index < indices.length; index += 3) {
                const second = indices[index + 1]
                indices[index + 1] = indices[index + 2]
                indices[index + 2] = second
            }
        }
        return {
            positions: committedNodes.sourceIndices.map((index) => positions[index]),
            workingUnitPositions: committedNodes.sourceIndices.map((index) => workingUnitPositions[index]),
            normals: committedNodes.sourceIndices.map((index) => normals[index]),
            indices,
            preserveWinding: true,
            replayComplete: true,
            retainedBoundaryVertexCount: boundaryLoop.length
        }
    }

    /**
     * Keeps pcurve endpoint distances in working units during wire ordering and healing.
     * @param {object[]} samples Source-unit pcurve samples.
     * @param {number} scale Source-to-working length scale.
     * @returns {object[]} Samples with working UV coordinates.
     */
    static #toWorkingExtrusionChain(samples, scale) {
        return samples.map((sample) => ({
            ...sample,
            uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
        }))
    }

    /**
     * Classifies the transferred pcurves before mesh repair joins the polygon endpoints.
     * @param {object} face Extrusion face before or after shell orientation.
     * @param {object} wire Stored face-local pcurves in their source occurrence order.
     * @returns {boolean|null} True when ordered wire data reverses the working wire.
     */
    static #isExtrusionWireReversed(face, wire) {
        const isOuter = BsplineWireOrientation.isWireOuter(
            { owner: { faceSameSense: face.sameSense, faceBoundSameSenses: [wire.bound.sameSense] }, boundIndex: 0, chains: wire.shifted },
            true
        )
        return isOuter === null ? null : !isOuter
    }
}
