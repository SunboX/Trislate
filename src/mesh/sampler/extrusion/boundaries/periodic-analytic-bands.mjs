import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { MeshShapeTolerances } from '../../wires/shape-tolerances.mjs'
import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { WorkingExtrusionGeometry } from '../working-geometry.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticCurveTessellation } from '../../ruled-surfaces/boundaries/analytic-curve-tessellation.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { AnalyticPcurveInterpolation } from '../../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { PeriodicCircleSeam, PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { findSeamVertex } from '../../periodic/seam-cuts.mjs'
import { CircularOwnerSplits } from '../../pcurves/owner-pcurves.mjs'
import { CylinderBoundaryPcurves } from '../../cylinder/boundary-pcurves.mjs'
import {
    PeriodicExtrusionBoundary,
    buildPeriodicAnalyticExtrusionFrontier,
    composePeriodicAnalyticExtrusionWire
} from './periodic-analytic-frontier.mjs'
import { ProjectedCurveOnSurface } from '../../bspline/projected-pcurves/approximation.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { collectTriangulationNodes } from '../../triangulation/frontier.mjs'
import { adjustPeriodicParameterRange } from '../../../../brep/curves/curve-transfer.mjs'
import { projectBsplineEdgePcurve } from '../../bspline/rails/rail-pcurves.mjs'
import { buildOwnerAnalyticPcurve, evaluateTrimmedPeriodicPcurveUv } from '../../pcurves/analytic-pcurves.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../../bspline/refinement/refinement-control-loop.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'

/** Samples periodically trimmed extrusion bands with composed pcurve wires. */
export class PeriodicExtrusionBands {
    static #preparedPeriodicExtrusionWires = new WeakMap()

    /**
     * Samples a periodic analytic linear-extrusion face after ordered missing-seam healing.
     *
     * Seam repair cuts a closed periodic surface at U=0, splits any crossing trim edge, and connects the two
     * resulting rail ends to a full-period analytic edge with generated seam links. The healed wire is
     * one classifier polygon, so its interior is produced by the regular Delaunay deflection-control
     * algorithm rather than by a rectangular grid clipped against two unrelated trim loops.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {{linearDeflection?: number, angularDeflection?: number, supportTransform?: number[][]}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face or an empty sample.
     */
    static sampleBandPatch(face, surface, settings) {
        const healedBoundary = PeriodicExtrusionBands.#buildPeriodicAnalyticLinearExtrusionHealedBoundary(face, surface, settings)
        if (!healedBoundary) {
            return PlanarGeometry.createEmptySample()
        }

        const {
            workingSurface: convertedSurface,
            workingBoundary,
            workingSettings,
            scale
        } = WorkingExtrusionGeometry.buildExtrusion(surface, healedBoundary.boundaryLoop, settings)
        // Shell assembly assigns a rectangularly trimmed surface to the healed patch.
        // Its full-period bounds retain their subtraction rounding in the range splitter.
        const workingSurface = StepMeshingScope.recordWorkingSurface(surface, { ...convertedSurface, uDomain: healedBoundary.uDomain })
        workingSettings.rangeAdaptorBounds = [healedBoundary.uDomain, workingSettings.rangeAdaptorBounds?.[1]]
        // Face deflection calculation raises control deflection to
        // twice maximum face tolerance, independently of the boundary discretization budget.
        workingSettings.linearDeflection = Math.max(
            workingSettings.linearDeflection,
            MeshShapeTolerances.resolveFaceDeflection(face, { ...settings, linearDeflection: 0 }) * scale
        )
        const boundaryUvs = workingBoundary.map((sample) => sample.uv)
        const traceReplay = PeriodicExtrusionBoundary.shouldTracePeriodicAnalyticLinearExtrusionReplay(face) || Boolean(globalThis.process?.env?.DEBUG_CONTROL_REPLAY_UV)
        let triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(workingSurface, boundaryUvs, [], workingSettings, {
            // Deflection control stops on convergence or its eleven-pass limit
            // (mesh postprocessing), without a node quota.
            targetInteriorCount: Infinity,
            // Node insertion setup adds every edge pcurve sample to the
            // range splitter before mesh generation merges shared topological vertices.
            rangeScaleSourceUvs: healedBoundary.rangeScaleSourceUvs.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale]),
            maxIterations: 11,
            allowPartial: true,
            triangulationMode: 'bowyer_watson',
            constraintMode: 'replay',
            preControlConstraintMode: 'replay',
            controlConstraintMode: healedBoundary.controlConstraintMode ?? 'filtered',
            controlCandidateOrdering: 'source',
            controlInsertionOrder: healedBoundary.controlInsertionOrder ?? 'source',
            boundaryInsertionOrder: healedBoundary.boundaryInsertionOrder ?? 'source',
            constraintEdges: healedBoundary.constraintEdges,
            domainBoundaryUvs: healedBoundary.domainBoundaryUvs.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale]),
            preserveReplayTriangleOrder: true,
            skipControlReplayGate: true,
            collectDiagnostics: traceReplay,
            debugControlReplayOutcomes: traceReplay,
            boundaryNodePositions: workingBoundary.map((sample) => sample.position),
            supportTransform: workingSettings.supportTransform,
            persistProcessedEdgesAcrossIterations: true
        })
        PeriodicExtrusionBoundary.tracePeriodicAnalyticLinearExtrusionReplay(face, healedBoundary, triangulation, {
            surface,
            settings,
            workingSurface,
            workingSettings,
            workingBoundary
        })
        if (!triangulation || triangulation.indices.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        // Commit frontier slots first, followed by each interior node's first triangle reference.
        const committed = collectTriangulationNodes(
            triangulation.indices,
            healedBoundary.boundaryLoop.map((_, index) => index)
        )
        triangulation = {
            ...triangulation,
            positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
            nodeEvaluationUvs: triangulation.nodeEvaluationUvs?.length
                ? committed.sourceIndices.map((index) => triangulation.nodeEvaluationUvs[index])
                : undefined,
            indices: committed.indices
        }
        const documentTriangulation = { ...triangulation, positions: triangulation.positions.map(([u, v]) => [u, v / scale]) }
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, healedBoundary.boundaryLoop, documentTriangulation, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        // Face mesh attachment stores working 3D curve frontier points and working surface point evaluation interiors.
        // Scaling already evaluated document positions changes float normal accumulation.
        sample.workingUnitPositions = triangulation.positions.map(
            (uv, index) =>
                workingBoundary[index]?.position ?? AnalyticGeometry.evaluateSurface(workingSurface, triangulation.nodeEvaluationUvs?.[index] ?? uv).position
        )
        return sample
    }

    /**
     * Applies the physical boundary representation wire before incremental meshing has assigned a
     * deflection. The two 3D curve parameter limits select each stored pcurve's range.
     * @param {object} face Face with two period-open rails.
     * @param {object} surface Periodic extrusion support.
     * @param {object} settings Transfer units and complete edge-owner context.
     * @returns {object[]|null} Stored, oriented edge occurrences, or an unsupported wire.
     */
    static resolveComposedExtrusionPcurveWire(face, surface, settings) {
        return PeriodicExtrusionBands.#buildPeriodicAnalyticExtrusionBoundary(face, surface, settings, true)
    }

    /**
     * Resolves every periodic-owner seam split retained on a shared analytic edge.
     *
     * @param {object} edge Shared analytic edge occurrence.
     * @param {object} curve Analytic source curve.
     * @param {object} settings Meshing settings.
     * @param {number[]} range Current increasing curve interval.
     * @param {number} period Periodic surface period.
     * @param {object[]|null} [owners=null] Optional ordered owner subset.
     * @returns {number[]} Sorted unique interior split parameters.
     * @internal
     */
    static resolvePeriodicOwnerSplitParameters(edge, curve, settings, range, period, owners = null) {
        const splitParameters = []
        Object.defineProperty(splitParameters, 'computedIntersections', { value: [] })
        for (const owner of owners ?? PeriodicExtrusionBands.#resolvePeriodicAnalyticCompoundOwners(edge, settings)) {
            if (owner?.surface?.type !== 'linear_extrusion' || !PeriodicExtrusionBands.#isClosedAnalyticExtrusionBasis(owner.surface?.basisCurve)) {
                continue
            }

            // A missing seam joins distinct periodic wires. A single-bound owner
            // cannot introduce a split through this healing pass.
            if ((owner.faceBoundEdges?.length ?? 0) < 2) {
                continue
            }

            const ownerFace = {
                id: owner.faceId,
                sameSense: owner.faceSameSense,
                bounds: (owner.faceBoundEdges ?? []).map((edges, boundIndex) => ({
                    edges,
                    sameSense: owner.faceBoundSameSenses?.[boundIndex] !== false
                }))
            }
            const { cut: ownerCut, preparedWires } = PeriodicExtrusionBands.#resolvePreparedPeriodicExtrusionSeam(ownerFace, owner.surface, settings, period)
            if (!Number.isFinite(ownerCut)) {
                continue
            }
            // Topology replacement replaces the shared edge chronologically. A later owner projects
            // each inherited interval independently before introducing its own cuts.
            const limits = [range[0], ...splitParameters, range[1]]
            for (let index = 1; index < limits.length; index += 1) {
                const interval = [limits[index - 1], limits[index]]
                const ownerPcurve =
                    preparedWires
                        .flatMap((prepared) => [...(prepared.pcurves.get(edge.id)?.entries() ?? [])])
                        .find(([key]) => key === interval.join(':'))?.[1] ??
                    AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, owner.surface, ...interval, settings)
                if (!ownerPcurve) {
                    continue
                }
                for (const intersection of CylinderSplineCuts.resolvePeriodicPcurveIntersections(ownerPcurve, interval, ownerCut)) {
                    PeriodicExtrusionBoundary.insertInteriorParameter(splitParameters, intersection.parameter, range)
                    splitParameters.computedIntersections.push({ ...intersection, faceId: owner.faceId })
                }
            }
        }
        return splitParameters
    }

    /**
     * Resolves the shared 3D vertex created by the first owner that introduces one seam split.
     *
     * Earlier face healing mutates the shared edge before later owners are processed. The introducing
     * owner evaluates the vertex through the pcurve interval it inherited at that moment, and every
     * other face subsequently reuses that same healed point.
     *
     * @param {object} edge Shared analytic edge.
     * @param {object} curve Analytic source curve.
     * @param {number} parameter Split parameter.
     * @param {number[]} range Full source interval.
     * @param {number} period Surface period.
     * @param {object[]} owners Periodic owners in traversal order.
     * @param {object} [settings={}] Meshing settings for the current face or occurrence.
     * @returns {number[]|null} Shared healed 3D position.
     * @internal
     */
    static resolvePeriodicHealedSplitPosition(edge, curve, parameter, range, period, owners, settings = {}) {
        if (globalThis.process?.env?.TRACE_CAD_PERIODIC_EXTRUSION_CUT_EDGE === String(edge.id)) {
            console.error(
                'TRACE_PERIODIC_EXTRUSION_CUT_OWNERS',
                JSON.stringify({ edgeId: edge.id, parameter, owners: owners.map((owner) => owner.faceId) })
            )
        }
        for (let ownerIndex = 0; ownerIndex < owners.length; ownerIndex += 1) {
            const owner = owners[ownerIndex]
            const ownerSplits = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, curve, settings, range, period, [owner])
            if (!ownerSplits.some((candidate) => Math.abs(candidate - parameter) <= 1e-8)) {
                continue
            }

            const inheritedSplits = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(
                edge,
                curve,
                settings,
                range,
                period,
                owners.slice(0, ownerIndex)
            )
            const inheritedIntervals = [range[0], ...inheritedSplits, range[1]]
            const intervalIndex = inheritedIntervals.findIndex(
                (intervalStart, index) =>
                    index < inheritedIntervals.length - 1 &&
                    parameter >= intervalStart - 1e-9 &&
                    parameter <= inheritedIntervals[index + 1] + 1e-9
            )
            if (intervalIndex === -1) {
                return null
            }

            const ownerFace = {
                id: owner.faceId,
                sameSense: owner.faceSameSense,
                bounds: (owner.faceBoundEdges ?? []).map((edges, boundIndex) => ({
                    edges,
                    sameSense: owner.faceBoundSameSenses?.[boundIndex] !== false
                }))
            }
            const interval = inheritedIntervals.slice(intervalIndex, intervalIndex + 2)
            const { preparedWires } = PeriodicExtrusionBands.#resolvePreparedPeriodicExtrusionSeam(ownerFace, owner.surface, settings, period)
            // Edge splitting evaluates the actual stored, shifted 2D curve. Rebuilding its
            // projection drops both endpoint-cache and coefficient-translation history.
            const pcurve =
                preparedWires
                    .flatMap((prepared) => [...(prepared.pcurves.get(edge.id)?.entries() ?? [])])
                    .find(([key]) => key === interval.join(':'))?.[1] ??
                AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, owner.surface, ...interval, settings)
            if (!pcurve) {
                return null
            }
            const uv = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
            const { workingSurface, scale } = WorkingExtrusionGeometry.buildExtrusion(owner.surface, [], settings)
            const workingUv = WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale]
            const point = AnalyticGeometry.evaluateSurface(workingSurface, workingUv).position
            if (globalThis.process?.env?.TRACE_CAD_PERIODIC_EXTRUSION_CUT_EDGE === String(edge.id)) {
                console.error(
                    'TRACE_PERIODIC_EXTRUSION_CUT_VERTEX',
                    JSON.stringify({
                        edgeId: edge.id,
                        faceId: owner.faceId,
                        parameter,
                        pcurve,
                        uv,
                        rawUv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter),
                        position: point
                    })
                )
            }
            return WorkingPoint.retain(
                point.map((value) => value / scale),
                point,
                scale
            )
        }
        return null
    }

    /**
     * Rebuilds the one-wire boundary created by the periodic face healer.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{boundaryLoop: {position: number[], uv: number[]}[], constraintEdges: number[][], domainBoundaryUvs: number[][]}|null} Healed boundary replay.
     * @private
     */
    static #buildPeriodicAnalyticLinearExtrusionHealedBoundary(face, surface, settings) {
        return PeriodicExtrusionBands.#buildPeriodicAnalyticExtrusionBoundary(face, surface, settings, false)
    }

    /**
     * Rebuilds the classifier from both retained periodic pcurve wires.
     *
     * Each shared analytic edge is first split at the union of seam parameters introduced by all of
     * its periodic owners. The two resulting open rails are then connected at the selected range cut.
     * This implements missing seam repair and shared-edge split propagation without depending
     * on face ids, curve coordinates, or a particular source model.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Linear-extrusion surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {boolean} endpointsOnly Read the stored 3D curve interval before mesh discretization.
     * @returns {{boundaryLoop: {position: number[], uv: number[]}[], constraintEdges: number[][], domainBoundaryUvs: number[][]}|null} Healed classifier boundary.
     * @private
     */
    static #buildPeriodicAnalyticExtrusionBoundary(face, surface, settings, endpointsOnly) {
        if (surface?.type !== 'linear_extrusion' || !PeriodicExtrusionBands.#isClosedAnalyticExtrusionBasis(surface?.basisCurve) || face?.bounds?.length !== 2) {
            return null
        }
        if (!face.bounds.every((bound) => (bound?.edges?.length ?? 0) >= 1)) {
            return null
        }

        const period = PeriodicExtrusionBoundary.resolveAnalyticExtrusionBasisPeriod(surface)
        const { cut, trimmedDomain } = PeriodicExtrusionBands.#resolvePreparedPeriodicExtrusionSeam(face, surface, settings, period)
        if (!Number.isFinite(cut)) {
            return null
        }

        const railDescriptors = face.bounds.map((bound) => {
            const pieces = PeriodicExtrusionBands.#buildPeriodicCompoundRailPieces(face, bound, surface, settings, cut, period, endpointsOnly)
            const chain = pieces ? PeriodicExtrusionBands.#orderPeriodicRailPiecesFromLeftToRight(pieces, cut, period) : null
            return chain ? { bound, pieces, chain, averageV: PeriodicExtrusionBands.#averageRailPieceV(chain) } : null
        })
        if (railDescriptors.some((descriptor) => !descriptor)) {
            return null
        }

        const lowRail = railDescriptors[0].averageV <= railDescriptors[1].averageV ? railDescriptors[0] : railDescriptors[1]
        const highRail = lowRail === railDescriptors[0] ? railDescriptors[1] : railDescriptors[0]
        if (endpointsOnly) {
            const wire = composePeriodicAnalyticExtrusionWire(face, lowRail.chain, highRail.chain, settings, cut, surface, trimmedDomain)
            return wire.ordered
        }
        return buildPeriodicAnalyticExtrusionFrontier(face, lowRail.chain, highRail.chain, settings, cut, period, surface, trimmedDomain)
    }

    /**
     * Builds source-curve-order fragments for one healed periodic rail.
     *
     * @param {object} face Current face descriptor.
     * @param {object} bound Compound rail bound.
     * @param {object} surface Hosting surface.
     * @param {object} settings Meshing settings.
     * @param {number} cut Selected periodic cut.
     * @param {number} period Surface period.
     * @param {boolean} endpointsOnly Read the stored 3D curve interval before mesh discretization.
     * @returns {{curveSamples: {position: number[], uv: number[]}[], topologySamples: {position: number[], uv: number[]}[], topologyForward: boolean}[]|null} Rail fragments.
     * @private
     */
    static #buildPeriodicCompoundRailPieces(face, bound, surface, settings, cut, period, endpointsOnly) {
        const pieces = []
        const prepared = PeriodicExtrusionBands.#preparePeriodicExtrusionWire(face, bound, surface, settings, period)
        for (const edge of bound?.edges ?? []) {
            const curve = AnalyticGeometry.describeCurve(edge?.curve)
            if (['ellipse', 'circle'].includes(curve?.type)) {
                const range = PeriodicExtrusionBands.#resolveAnalyticEdgeCurveRange(edge, curve, settings)
                if (!range) {
                    return null
                }
                const periodicOwners = PeriodicExtrusionBands.#resolvePeriodicAnalyticCompoundOwners(edge, settings)
                const currentOwnerIndex = periodicOwners.findIndex((owner) => owner.faceId === face?.id)
                const inheritedOwners = currentOwnerIndex > 0 ? periodicOwners.slice(0, currentOwnerIndex) : []
                const splitParameters = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, curve, settings, range, period, periodicOwners)
                const inheritedSplitParameters = PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(
                    edge,
                    curve,
                    settings,
                    range,
                    period,
                    inheritedOwners
                )
                const inheritedPcurveIntervals = [range[0], ...inheritedSplitParameters, range[1]]
                const healedPositionByParameter = new Map(
                    splitParameters.map((parameter) => [
                        parameter,
                        PeriodicExtrusionBands.resolvePeriodicHealedSplitPosition(edge, curve, parameter, range, period, periodicOwners, settings)
                    ])
                )
                // Surfaces of other types divide the shared circle at their own seams.
                const shared = curve.type === 'circle' ? PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings) : null
                for (const [parameter, position] of shared?.seamVertices ?? []) {
                    if (findSeamVertex(healedPositionByParameter, position, settings) === null) {
                        PeriodicExtrusionBoundary.insertInteriorParameter(splitParameters, parameter, range)
                        healedPositionByParameter.set(parameter, position)
                    }
                }
                const intervalParameters = [range[0], ...splitParameters, range[1]]
                const pcurveByInterval = prepared.pcurves.get(edge.id) ?? new Map()
                for (let intervalIndex = 0; intervalIndex < intervalParameters.length - 1; intervalIndex += 1) {
                    const intervalStart = intervalParameters[intervalIndex]
                    const intervalEnd = intervalParameters[intervalIndex + 1]
                    const inheritedIntervalIndex = inheritedPcurveIntervals.findIndex(
                        (parameter, index) =>
                            index < inheritedPcurveIntervals.length - 1 &&
                            intervalStart >= parameter - 1e-9 &&
                            intervalEnd <= inheritedPcurveIntervals[index + 1] + 1e-9
                    )
                    if (inheritedIntervalIndex === -1) {
                        return null
                    }
                    const pcurveInterval = [
                        inheritedPcurveIntervals[inheritedIntervalIndex],
                        inheritedPcurveIntervals[inheritedIntervalIndex + 1]
                    ]
                    const pcurveKey = pcurveInterval.join(':')
                    if (!pcurveByInterval.has(pcurveKey)) {
                        pcurveByInterval.set(pcurveKey, buildOwnerAnalyticPcurve(edge, curve, surface, pcurveInterval, settings))
                    }
                    const pcurve = pcurveByInterval.get(pcurveKey)
                    const piece = PeriodicExtrusionBands.#buildProjectedAnalyticIntervalPiece(
                        edge,
                        curve,
                        pcurve,
                        intervalStart,
                        intervalEnd,
                        surface,
                        settings,
                        cut,
                        period,
                        intervalIndex > 0 ? healedPositionByParameter.get(intervalStart) : null,
                        intervalIndex < intervalParameters.length - 2 ? healedPositionByParameter.get(intervalEnd) : null,
                        splitParameters.length ? range : null,
                        endpointsOnly
                    )
                    if (!piece) {
                        return null
                    }
                    for (const [endpointIndex, parameter] of [intervalStart, intervalEnd].entries()) {
                        const intersection = splitParameters.computedIntersections.find(
                            (entry) => entry.faceId === face.id && entry.parameter === parameter
                        )
                        if (intersection) {
                            piece.curveSamples[endpointIndex === 0 ? 0 : piece.curveSamples.length - 1].compositionLineParameter =
                                intersection.lineParameter
                        }
                    }
                    PeriodicExtrusionBoundary.refreshPieceTopologySamples(piece)
                    pieces.push(piece)
                }
                continue
            }

            if (curve?.type === 'bspline_curve') {
                const piece = PeriodicExtrusionBands.#buildBsplineCurvePiece(edge, curve, surface, settings, prepared.bsplines.get(edge.id), endpointsOnly)
                if (!piece) {
                    return null
                }
                PeriodicExtrusionBands.#shiftPieceOntoPeriodicRange(piece, cut, period)
                pieces.push(piece)
                continue
            }
            return null
        }
        return pieces
    }

    /**
     * Finds what earlier requests have prepared for the faces of one owner map.
     * @param {object} settings Projection and topology settings.
     * @returns {Map<string, object>|null} Prepared values by context key, or null without an owner map.
     */
    static #ownerContexts(settings) {
        const ownerMap = settings.edgeOwnerSamplingInputs
        if (!(ownerMap instanceof Map)) {
            return null
        }
        let contexts = PeriodicExtrusionBands.#preparedPeriodicExtrusionWires.get(ownerMap)
        if (!contexts) {
            contexts = new Map()
            PeriodicExtrusionBands.#preparedPeriodicExtrusionWires.set(ownerMap, contexts)
        }
        return contexts
    }

    /**
     * Names a prepared value of a face.
     * @param {object} face Source face.
     * @param {string|number} part Index of a wire, or the name of a value that belongs to the whole face.
     * @param {object} settings Projection and topology settings.
     * @returns {string} Key that also contains the units and precisions.
     */
    static #contextKey(face, part, settings) {
        return `${face.id}|${part}|${settings.lengthUnitScale}|${settings.modelPrecision}|${settings.repairPrecision}`
    }

    /**
     * Applies the STEP-transfer and face-healing periodic wire shift correction passes before seam splitting.
     * Original projection endpoint caches remain unchanged; only stored coefficients move.
     * @param {object} face Source face.
     * @param {object} bound Original periodic wire.
     * @param {object} surface Analytic extrusion support.
     * @param {object} settings Projection and topology settings.
     * @param {number} period Basis period.
     * @returns {{pcurves: Map<number, Map<string, object>>, bsplines: Map<number, object>}} Retained wire representations.
     */
    static #preparePeriodicExtrusionWire(face, bound, surface, settings, period) {
        const contexts = PeriodicExtrusionBands.#ownerContexts(settings)
        const key = PeriodicExtrusionBands.#contextKey(face, face.bounds.indexOf(bound), settings)
        if (contexts?.has(key)) {
            return contexts.get(key)
        }
        const faceKey = PeriodicExtrusionBands.#contextKey(face, 'projection', settings)
        let projectionCache = contexts?.get(faceKey)
        if (!projectionCache) {
            projectionCache = []
            contexts?.set(faceKey, projectionCache)
        }
        const projectionSettings = {
            ...settings,
            storedPcurveProjectionCache: projectionCache,
            storedPcurveProjectionSurface: surface
        }
        const pcurves = new Map()
        const bsplines = new Map()
        const records = []
        const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
        // Edge curve repair projects each physical edge in ordered wire data order.
        // The preceding edge supplies pcurve construction's two cached endpoint candidates.
        for (const edge of reverseWire ? bound.edges.toReversed() : bound.edges) {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (['circle', 'ellipse'].includes(curve?.type)) {
                const range = PeriodicExtrusionBands.#resolveAnalyticEdgeCurveRange(edge, curve, settings)
                const owners = PeriodicExtrusionBands.#resolvePeriodicAnalyticCompoundOwners(edge, settings)
                const ownerIndex = owners.findIndex((owner) => owner.faceId === face.id)
                const inherited = ownerIndex > 0 ? owners.slice(0, ownerIndex) : []
                const limits = [
                    range[0],
                    ...PeriodicExtrusionBands.resolvePeriodicOwnerSplitParameters(edge, curve, settings, range, period, inherited),
                    range[1]
                ]
                const intervals = limits.slice(1).map((last, index) => [limits[index], last])
                // A replacement wire's physical children follow its oriented parent occurrence.
                if ((edge.curveMatchesEdgeOrientation === false) !== reverseWire) {
                    intervals.reverse()
                }
                pcurves.set(edge.id, new Map())
                for (const domain of intervals) {
                    const fragment = TransferredEdgeRange.limitEdge(edge, domain.slice())
                    const pcurve = buildOwnerAnalyticPcurve(fragment, curve, surface, domain, projectionSettings)
                    if (!pcurve) {
                        continue
                    }
                    const samples = domain.map((parameter) => ({
                        parameter,
                        pcurve,
                        position: CurveGeometry.evaluatePoint(curve, parameter),
                        uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                    }))
                    if (edge.curveMatchesEdgeOrientation === false) {
                        samples.reverse()
                    }
                    records.push({ edge, domain, samples })
                }
            } else if (curve?.type === 'bspline_curve') {
                // Bounds and seam selection need only stored pcurves. Tessellating
                // here would consume a mesh budget before one exists during import.
                const projected = projectBsplineEdgePcurve(edge, curve, surface, projectionSettings)
                if (!projected.evaluation?.pcurve || !projected.domain) {
                    continue
                }
                const pcurve = projected.evaluation.pcurve
                const curveSamples = projected.domain.map((parameter) => ({
                    parameter,
                    pcurve,
                    position: CurveGeometry.evaluatePoint(curve, parameter),
                    uv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
                }))
                const piece = {
                    edge,
                    domain: projected.domain,
                    curveSamples,
                    topologyForward: edge.curveMatchesEdgeOrientation !== false,
                    topologySamples: []
                }
                PeriodicExtrusionBoundary.refreshPieceTopologySamples(piece)
                bsplines.set(edge.id, piece)
                records.push({ edge, piece, samples: piece.topologySamples })
            }
        }
        // Periodic wire shift correction receives source-ordered occurrences and applies its own wire traversal.
        if (reverseWire) {
            records.reverse()
        }
        const edges = records.map((record) => record.edge)
        const transferred = BsplineWireShifts.fix(
            edges,
            records.map((record) => record.samples),
            surface,
            settings,
            reverseWire
        )
        const healed = BsplineWireShifts.fix(edges, transferred, surface, settings, reverseWire)
        records.forEach((record, index) => {
            if (record.piece) {
                record.piece.curveSamples = record.piece.topologyForward ? healed[index] : healed[index].toReversed()
                PeriodicExtrusionBoundary.refreshPieceTopologySamples(record.piece)
            } else {
                pcurves.get(record.edge.id).set(record.domain.join(':'), healed[index][0].pcurve)
            }
        })
        const result = { pcurves, bsplines }
        contexts?.set(key, result)
        return result
    }

    /**
     * Selects a missing seam from the retained, already shifted physical pcurve wires.
     * @param {object} face Source topology and bound orientations.
     * @param {object} surface Analytic extrusion support.
     * @param {object} settings Projection and owner context.
     * @param {number} period Basis period.
     * @returns {{cut:number, trimmedDomain:number[], preparedWires:object[]}} Seam anchor and retained wire representations.
     */
    static #resolvePreparedPeriodicExtrusionSeam(face, surface, settings, period) {
        // All edges of the face ask for the same seam. Nothing changes its wires once the topology is complete.
        const isFinal = StepMeshingScope.hasCompleteTopology() && !settings.activeHealingFaceIds?.size
        const contexts = isFinal ? PeriodicExtrusionBands.#ownerContexts(settings) : null
        const key = PeriodicExtrusionBands.#contextKey(face, 'seam', settings)
        if (contexts?.has(key)) {
            return contexts.get(key)
        }
        const periodicPcurveOccurrences = new Map()
        const preparedWires = face.bounds.map((bound) => PeriodicExtrusionBands.#preparePeriodicExtrusionWire(face, bound, surface, settings, period))
        face.bounds.forEach((bound, boundIndex) => {
            const prepared = preparedWires[boundIndex]
            for (const occurrenceEdge of bound.edges) {
                const stored = prepared.pcurves.get(occurrenceEdge.id)
                const piece = prepared.bsplines.get(occurrenceEdge.id)
                const representations = stored
                    ? [...stored.entries()].map(([key, pcurve]) => ({ domain: key.split(':').map(Number), pcurve }))
                    : piece
                      ? [{ domain: piece.domain, pcurve: piece.curveSamples[0].pcurve }]
                      : []
                const occurrences = representations.map(({ domain, pcurve }) => {
                    const parameters = occurrenceEdge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
                    return {
                        parameters,
                        pcurve,
                        retainsProjectedRange: true,
                        startUv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameters[0]),
                        endUv: ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameters[1])
                    }
                })
                periodicPcurveOccurrences.set(occurrenceEdge.id, occurrences)
            }
        })
        const cut = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, {
            ...settings,
            includeSingleClosedRail: true,
            periodicPcurveOccurrences
        })
        // Missing seam repair constructs rectangularly trimmed surface before shell assembly
        // reads the grid. Trim range assignment applies periodic interval adjustment: a seam less than
        // Parameter tolerance below the natural upper endpoint retains its negative residual.
        const domain = surface.basisCurve?.domain ?? [0, period]
        const trimmed = Number.isFinite(cut) ? adjustPeriodicParameterRange([cut, cut + period], domain) : [cut, cut]
        const seam = { cut: trimmed[0], trimmedDomain: trimmed, preparedWires }
        contexts?.set(key, seam)
        return seam
    }

    /**
     * Resolves periodic compound extrusion owners in face traversal order.
     *
     * @param {object} edge Shared edge.
     * @param {object} settings Meshing settings.
     * @returns {object[]} Ordered compatible owners.
     * @private
     */
    static #resolvePeriodicAnalyticCompoundOwners(edge, settings) {
        return (settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []).filter(
            (owner) => owner?.surface?.type === 'linear_extrusion' && PeriodicExtrusionBands.#isClosedAnalyticExtrusionBasis(owner.surface?.basisCurve)
        )
    }

    /**
     * Samples one analytic fragment through its generated curve-on-surface pcurve.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Ellipse descriptor.
     * @param {object} pcurve Full source-edge projected pcurve.
     * @param {number} startParameter Fragment start.
     * @param {number} endParameter Fragment end.
     * @param {object} surface Hosting surface.
     * @param {object} settings Meshing settings.
     * @param {number} cut Periodic range start.
     * @param {number} period Surface period.
     * @param {number[]|null} healedStartPosition Shared healed start vertex, when generated.
     * @param {number[]|null} healedEndPosition Shared healed end vertex, when generated.
     * @param {number[]|null} copiedSourceDomain Original periodic 3D curve range when this edge was split.
     * @param {boolean} endpointsOnly Read the stored 3D curve interval before mesh discretization.
     * @returns {{curveSamples: {position: number[], uv: number[]}[], topologySamples: {position: number[], uv: number[]}[], topologyForward: boolean}|null} Sampled fragment.
     * @private
     */
    static #buildProjectedAnalyticIntervalPiece(
        edge,
        ellipse,
        pcurve,
        startParameter,
        endParameter,
        surface,
        settings,
        cut,
        period,
        healedStartPosition,
        healedEndPosition,
        copiedSourceDomain,
        endpointsOnly = false
    ) {
        const sourceInterval = [startParameter, endParameter]
        const sourceDomain = PeriodicExtrusionBands.#resolveAnalyticEdgeCurveRange(edge, ellipse, settings)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCurve = {
            ...ellipse,
            origin: ellipse.origin.map((value) => value * scale),
            ...(ellipse.type === 'circle'
                ? { radius: ellipse.radius * scale }
                : { majorRadius: ellipse.majorRadius * scale, minorRadius: ellipse.minorRadius * scale })
        }
        if (pcurve && copiedSourceDomain) {
            const copied = PeriodicReplacementRange.copyPeriodicPcurveRange(pcurve, copiedSourceDomain, [startParameter, endParameter], period)
            pcurve = copied.pcurve
            startParameter = copied.domain[0]
            endParameter = copied.domain[1]
        }
        const amplified = endpointsOnly ? null : PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
        const matchingPart = amplified?.parts?.find((part) => part.start === sourceInterval[0] && part.end === sourceInterval[1])
        const fullEdge = !amplified?.parts?.length && sourceInterval[0] === sourceDomain?.[0] && sourceInterval[1] === sourceDomain?.[1]
        const parameters =
            matchingPart?.curveParameterValues ??
            (fullEdge ? amplified?.parameters : null) ??
            (endpointsOnly
                ? [startParameter, endParameter]
                : PeriodicExtrusionBands.#resolveAnalyticIntervalParameters(edge, ellipse, startParameter, endParameter, settings))
        if (!pcurve || parameters.length < 2) {
            return null
        }

        const curveSamples = parameters.map((parameter) => ({
            parameter,
            pcurve,
            position: WorkingPoint.retain(CurveGeometry.evaluatePoint(ellipse, parameter), CurveGeometry.evaluatePoint(workingCurve, parameter), scale),
            uv: evaluateTrimmedPeriodicPcurveUv(pcurve, parameter, [startParameter, endParameter])
        }))
        // 3D edge sampling stores topological vertices at both ends;
        // only interior polygon nodes come from the transferred analytic curve.
        const firstVertex = edge.curveMatchesEdgeOrientation === false ? edge.end : edge.start
        const lastVertex = edge.curveMatchesEdgeOrientation === false ? edge.start : edge.end
        if (sourceInterval[0] === sourceDomain?.[0]) {
            curveSamples[0].position = firstVertex.slice()
        }
        if (sourceInterval[1] === sourceDomain?.[1]) {
            curveSamples.at(-1).position = lastVertex.slice()
        }
        if (Array.isArray(healedStartPosition)) {
            curveSamples[0].position = WorkingPoint.copy(healedStartPosition, healedStartPosition.slice())
        }
        if (Array.isArray(healedEndPosition)) {
            curveSamples.at(-1).position = WorkingPoint.copy(healedEndPosition, healedEndPosition.slice())
        }
        const piece = {
            edge,
            sourceInterval,
            domain: [startParameter, endParameter],
            curveSamples,
            topologySamples: [],
            topologyForward: edge?.curveMatchesEdgeOrientation !== false
        }
        PeriodicExtrusionBands.#shiftPieceOntoPeriodicRange(piece, cut, period)
        PeriodicExtrusionBoundary.refreshPieceTopologySamples(piece)
        return piece
    }

    /**
     * Moves one continuous piece onto the selected periodic range branch.
     *
     * @param {{curveSamples: {uv: number[]}[], topologySamples: object[]}} piece Mutable rail piece.
     * @param {number} cut Periodic range start.
     * @param {number} period Period length.
     * @returns {void}
     * @private
     */
    static #shiftPieceOntoPeriodicRange(piece, cut, period) {
        piece.unplacedCurveSamples = piece.curveSamples.map((sample) => ({ ...sample, uv: WorkingUv.clone(sample.uv) }))
        // The representative is used only to order fragments. The stored curve
        // exists before meshing and its branch cannot depend on a polygon size.
        const parameter = 0.5 * (piece.domain[0] + piece.domain[1])
        const referenceU = evaluateTrimmedPeriodicPcurveUv(piece.curveSamples[0].pcurve, parameter, piece.domain)[0]
        if (!Number.isFinite(referenceU)) {
            return
        }
        const difference = referenceU - (cut + period / 2)
        const shift =
            Math.abs(difference) <= period / 2 ? 0 : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
        // Translate the stored coefficients before the trimmed adaptor evaluates
        // them; adding a period to an already evaluated UV changes its low bits.
        if (shift) {
            CylinderBoundaryPcurves.translateOrderedPcurveChain(piece.curveSamples, shift)
        }
        for (const sample of piece.curveSamples) {
            if (sample.pcurve) {
                sample.uv = evaluateTrimmedPeriodicPcurveUv(sample.pcurve, sample.parameter, piece.domain)
            }
        }
        PeriodicExtrusionBoundary.refreshPieceTopologySamples(piece)
    }

    /**
     * Orders disconnected source fragments into one left-to-right healed rail.
     *
     * @param {object[]} pieces Rail pieces.
     * @param {number} cut Periodic range start.
     * @param {number} period Period length.
     * @returns {{piece: object, forward: boolean}[]|null} Ordered oriented piece chain.
     * @private
     */
    static #orderPeriodicRailPiecesFromLeftToRight(pieces, cut, period) {
        const remaining = new Set(pieces)
        const chain = []
        let currentUv = [cut, NaN]
        while (remaining.size > 0) {
            let selected = null
            for (const piece of remaining) {
                const firstUv = piece.topologySamples[0]?.uv
                const lastUv = piece.topologySamples.at(-1)?.uv
                if (chain.length === 0) {
                    if (PeriodicExtrusionBoundary.isNearParameter(firstUv?.[0], cut)) {
                        selected = { piece, forward: true }
                        break
                    }
                    if (PeriodicExtrusionBoundary.isNearParameter(lastUv?.[0], cut)) {
                        selected = { piece, forward: false }
                        break
                    }
                    continue
                }
                if (PeriodicExtrusionBoundary.squaredDistance2(firstUv, currentUv) <= 1e-14) {
                    selected = { piece, forward: true }
                    break
                }
                if (PeriodicExtrusionBoundary.squaredDistance2(lastUv, currentUv) <= 1e-14) {
                    selected = { piece, forward: false }
                    break
                }
            }
            if (!selected) {
                return null
            }
            chain.push(selected)
            remaining.delete(selected.piece)
            const samples = selected.forward ? selected.piece.topologySamples : selected.piece.topologySamples.slice().reverse()
            currentUv = samples.at(-1).uv
        }

        return PeriodicExtrusionBoundary.isNearParameter(currentUv[0], cut + period) ? chain : null
    }

    /**
     * Computes the mean V coordinate of an oriented rail.
     *
     * @param {{piece: {topologySamples: {uv: number[]}[]}}[]} chain Rail chain.
     * @returns {number} Mean V coordinate.
     * @private
     */
    static #averageRailPieceV(chain) {
        const values = chain.flatMap((entry) => entry.piece.topologySamples.map((sample) => sample.uv[1]))
        return values.reduce((sum, value) => sum + value, 0) / values.length
    }

    /**
     * Reports whether a basis curve provides a closed analytic U period.
     *
     * @param {object|null} basisCurve Basis curve descriptor.
     * @returns {boolean} Whether the basis is supported.
     * @private
     */
    static #isClosedAnalyticExtrusionBasis(basisCurve) {
        return basisCurve?.type === 'ellipse' || basisCurve?.type === 'circle'
    }

    /**
     * Resolves an analytic edge's increasing transferred interval.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Analytic circle or ellipse descriptor.
     * @param {object} settings Transfer length units.
     * @returns {number[]|null} Increasing curve parameter range, or invalid endpoints.
     * @private
     */
    static #resolveAnalyticEdgeCurveRange(edge, ellipse, settings) {
        // 3D edge parameter adjustment projects the transferred endpoints through
        // Analytic point-to-curve distance extrema, then applies analytic curve evaluation's parameter tolerance period adjustment.
        // A source-coordinate atan2 loses both its extrema roots and closed-edge range.
        // The retained pcurve belongs to the interval before shell assembly copies
        // the edge. Its copied physical intervals are constructed separately.
        return resolvePeriodicAnalyticEdgeDomain(TransferredEdgeRange.resolvePcurveProjectionEdge(edge), ellipse, settings)
    }

    /**
     * Samples one B-spline edge in ascending curve order.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Hosting surface.
     * @param {object} settings Meshing settings.
     * @param {object|null} [prepared=null] Geometry-only retained pcurve after wire healing.
     * @param {boolean} endpointsOnly Read the stored 3D curve interval before mesh discretization.
     * @returns {{curveSamples: {position: number[], uv: number[]}[], topologySamples: {position: number[], uv: number[]}[], topologyForward: boolean}|null} Sampled edge piece.
     * @private
     */
    static #buildBsplineCurvePiece(edge, curve, surface, settings, prepared, endpointsOnly) {
        const samples = endpointsOnly
            ? prepared?.curveSamples ?? []
            : BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings, {
                  parameterOrder: 'curve',
                  ...(prepared
                      ? {
                            retainedEvaluation: ProjectedCurveOnSurface.buildEvaluationFromPcurve(prepared.curveSamples[0].pcurve, surface)
                        }
                      : {})
              })
        const curveSamples = samples.map((sample) => ({
            ...sample,
            position: WorkingPoint.copy(sample.position, sample.position.slice()),
            uv: sample.uv.slice()
        }))
        if (curveSamples.length < 2 || !curveSamples[0].pcurve) {
            return null
        }

        const piece = {
            edge,
            domain: [curveSamples[0].parameter, curveSamples.at(-1).parameter],
            curveSamples,
            topologySamples: [],
            topologyForward: edge?.curveMatchesEdgeOrientation !== false
        }
        PeriodicExtrusionBoundary.refreshPieceTopologySamples(piece)
        return piece
    }

    /**
     * Discretizes a retained analytic interval with its curve-family algorithm.
     * Circular arc sampling uses an ascending repeated-addition walk, ellipse intervals the derivative-based tangential walk.
     * @param {object} edge Edge on the curve.
     * @param {object} curve Circle or ellipse descriptor.
     * @param {number} first Retained first parameter.
     * @param {number} last Retained last parameter.
     * @param {object} settings Edge deflection and working units.
     * @returns {number[]} Curve parameters including both endpoints.
     */
    static #resolveAnalyticIntervalParameters(edge, curve, first, last, settings) {
        if (curve.type === 'ellipse') {
            return AnalyticCurveTessellation.resolveEllipseTangentialDeflectionParameters(curve, first, last, settings)
        }
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, last - first, settings)
        const step = (last - first) / count
        const samples = []
        let parameter = first
        for (let index = 0; index <= count; index++) {
            samples.push({ parameter: index === count ? last : parameter })
            parameter += step
        }
        // The other face can ask for more points on the shared circle.
        return CircularOwnerSplits.refinePhysicalCirclePolygons(edge, curve, settings, [samples])[0].map((sample) => sample.parameter)
    }
}
