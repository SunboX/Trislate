import { PeriodicWireTopology, PeriodicCircleSeam, PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { ConeEndpointPcurve, buildConicalDegenerateWire } from '../../cone/wire-pcurves.mjs'
import { ConeRange } from '../../bands/conical/cone-range.mjs'
import { DegenerateMeshingEdge } from '../../wires/shape-tolerances.mjs'
import { CylinderStoredPcurve, CylinderEndpointPcurve } from '../../cylinder/edge-pcurves.mjs'
import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import {
    CylinderWirePcurveContext,
    resolveCylinderPcurveDomain,
    buildPeriodicCylinderEllipseChains
} from '../../cylinder/wire-pcurve-context.mjs'
import { ComposedCylinderFrontier, FULL_TURN } from './composed-cylinder-frontier.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { WorkingUv, WorkingPoint } from '../../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PeriodicSeam } from '../../periodic/missing-seam.mjs'
import { CylinderBoundaryPcurves } from '../../cylinder/boundary-pcurves.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { collectTriangulationNodes } from '../../triangulation/frontier.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { buildRetainedPcurveEvaluation } from '../../pcurves/owner-pcurves.mjs'
import { buildComposedCylinderRangeScale, buildComposedConeRangeScale } from './bspline-surface-wire.mjs'
import { findSeamVertex, resolvePeriodicGridLineCutParameters, buildPeriodicBsplineChains } from '../../periodic/seam-cuts.mjs'
import { amplifyComposedConeSeams, buildComposedConeInteriorUvs } from '../../cone/seam-insertion.mjs'
import { resolveWireFaceDeflectionSettings } from '../../sampling/edge-settings.mjs'
import { adjustPeriodicParameterRange } from '../../../../brep/curves/curve-transfer.mjs'
import { evaluateProjectionCurveEndpoints } from '../../bspline/rails/rail-pcurves.mjs'

/** Samples the transferred frontier of periodically trimmed cylinders and cones. */
export class PeriodicRuledFrontier {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
    // Intersection tolerance distinguishes segments lying on the cutting line.
    static #COMPOSITION_INTERSECTION_TOLERANCE = 1e-10

    /**
     * Composes periodic cylindrical wires into a retained classifier frontier.
     *
     * Missing seam repair identifies the two opposite periodic wires, fixes their
     * material orientation, and cuts them into a single period with shell assembly.
     * The physical replacement edges retain independent curve polygons and allocation order.
     * Contractible wires remain holes; no edge-count or sampled-node signature selects a mesh.
     *
     * @param {object} face Trimmed topological face.
     * @param {object} surface Cylinder descriptor in document coordinates.
     * @param {object} settings Shared-edge, working-unit and occurrence meshing settings.
     * @returns {object} Constrained frontier sample, or an empty unsupported sample.
     */
    static samplePeriodicCylinderWireFrontier(face, surface, settings) {
        return surface?.type === 'cylinder' ? PeriodicRuledFrontier.#samplePeriodicAnalyticWireFrontier(face, surface, settings) : PlanarGeometry.createEmptySample()
    }

    /**
     * Applies a missing-seam cone with retained slant-distance working pcurves.
     * Mesh preprocessing amplifies its seam before the cone splitter inserts its lattice.
     * @param {object} face Transferred face.
     * @param {object} surface Conical support.
     * @param {object} settings Working units and meshing context.
     * @returns {object} Boundary frontier, or an empty unsupported sample.
     */
    static samplePeriodicConicalWireFrontier(face, surface, settings) {
        return surface?.type === 'cone' && !surface.sourceSurfaceOfRevolution
            ? PeriodicRuledFrontier.#samplePeriodicAnalyticWireFrontier(face, surface, settings)
            : PlanarGeometry.createEmptySample()
    }

    /**
     * Composes retained periodic pcurves independently of their analytic support metric.
     * @param {object} face Transferred face or face occurrence being processed with `id`, `bounds`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `radius`.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `linearDeflection`, `workingLinearDeflection`.
     * @returns {object} Periodic analytic wire frontier.
     */
    static #samplePeriodicAnalyticWireFrontier(face, surface, settings) {
        if (
            !['cylinder', 'cone'].includes(surface?.type) ||
            !(face?.bounds?.length >= 2) ||
            face.bounds.some((bound) =>
                bound.edges.some(
                    (edge) =>
                        !['LINE', 'CIRCLE', 'ELLIPSE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType) ||
                        (surface.type === 'cone' && edge.pcurve && edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS')
                )
            )
        ) {
            return PlanarGeometry.createEmptySample()
        }
        const wires = PeriodicRuledFrontier.#describeProjectedCylinderWires(face, surface, settings)
        if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(face.id)) {
            console.error('TRACE_PERIODIC_CYLINDER_WIRES', JSON.stringify({ faceId: face.id, wires }))
        }
        if (wires.some((wire) => !wire) || !PeriodicWireTopology.repairWireOrientations(wires, settings)) {
            return PlanarGeometry.createEmptySample()
        }
        const selectedSeam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, FULL_TURN, { ...settings, includeSingleClosedRail: true })
        if (!Number.isFinite(selectedSeam)) {
            return PlanarGeometry.createEmptySample()
        }
        // Missing seam repair constructs a rectangularly trimmed surface before
        // Shell assembly reads the grid. Trim range assignment applies periodic interval adjustment;
        // a cut within parameter tolerance of the upper bound moves to the lower period.
        const compositionRangeU = adjustPeriodicParameterRange([selectedSeam, selectedSeam + FULL_TURN], [0, FULL_TURN])
        const [seam] = compositionRangeU
        const pieces = PeriodicRuledFrontier.#splitPeriodicCylinderWires(wires, seam, surface, settings, compositionRangeU, face.id)
        if (!pieces) {
            return PlanarGeometry.createEmptySample()
        }
        if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(face.id)) {
            console.error('TRACE_PERIODIC_CYLINDER_FRONTIER', JSON.stringify({ faceId: face.id, seam, wires, pieces }))
        }
        const seamPieces = PeriodicRuledFrontier.#buildComposedCylinderSeams(pieces, seam, settings, surface, wires, compositionRangeU)
        const components = ComposedCylinderFrontier.healCylinderComponents(pieces, seamPieces, surface, settings, seam, face.id, compositionRangeU)
        if (!components) {
            return PlanarGeometry.createEmptySample()
        }
        settings = resolveWireFaceDeflectionSettings(
            components.map((component) => component.healed),
            settings
        )
        if (surface.type === 'cone') {
            amplifyComposedConeSeams(components, surface, settings)
        }
        const healed = components.flatMap((component) => component.healed)
        const classifier = components.flatMap((component) => component.classifier)
        const geometryScale =
            surface.type === 'cone'
                ? buildComposedConeRangeScale(wires, classifier, surface, settings, seam, compositionRangeU)
                : buildComposedCylinderRangeScale(wires, classifier, seam, surface, settings, compositionRangeU)
        if (!geometryScale) {
            return PlanarGeometry.createEmptySample()
        }
        const allocated = ComposedCylinderFrontier.allocateCylinderFrontier(healed, classifier, surface, settings)
        if (!allocated) {
            return PlanarGeometry.createEmptySample()
        }
        const { boundary, links } = allocated
        const interior = surface.type === 'cone' ? buildComposedConeInteriorUvs(components, surface, settings, geometryScale) : []
        if (globalThis.process?.env?.TRACE_CAD_PERIODIC_CYLINDER_FRONTIER === String(face.id)) {
            console.error(
                'TRACE_PERIODIC_CYLINDER_BOUNDARY',
                JSON.stringify({
                    faceId: face.id,
                    geometryScale,
                    physicalSeams: [...new Set(healed.map((edge) => edge.physicalSeam).filter(Boolean))],
                    meshingBudget: {
                        linearDeflection: settings.linearDeflection,
                        workingLinearDeflection: settings.workingLinearDeflection,
                        faceChordTolerance: settings.faceChordTolerance,
                        workingFaceLinearDeflection: settings.workingFaceLinearDeflection,
                        faceShapeTolerance: settings.faceShapeToleranceById?.get(face.id)
                    },
                    boundary,
                    workingBoundaryPoints: boundary.map((sample) =>
                        WorkingPoint.read(sample.position, Number(settings.lengthUnitScale) || 1)
                    ),
                    workingBoundaryUvs: boundary.map(
                        (sample) =>
                            WorkingUv.read(sample.uv, [1, geometryScale.sourceScaleV]) ?? [
                                sample.uv[0],
                                sample.uv[1] * geometryScale.sourceScaleV
                            ]
                    ),
                    links,
                    interior,
                    workingInteriorUvs: interior.map(
                        (uv) => WorkingUv.read(uv, [1, geometryScale.sourceScaleV]) ?? [uv[0], uv[1] * geometryScale.sourceScaleV]
                    ),
                    healed: healed.map((chain) => ({
                        edge: chain.edge?.id,
                        reversed: chain.orientationReversed,
                        first: chain.samples[0].uv,
                        last: chain.samples.at(-1).uv
                    }))
                })
            )
        }
        let tri = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            boundary.map((s) => s.uv),
            interior,
            {
                constraintMode: 'replay',
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                constraintEdges: links,
                constraintBoundaryEdges: links,
                geometryScale,
                retainReplayState: false,
                applyReplayFrontierAdjust: true,
                preserveReplayTriangleOrder: true
            }
        )
        let interiorPoints = null
        if (surface.type === 'cone') {
            const scale = Number(settings.lengthUnitScale) || 1
            const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
            interiorPoints = interior.map((uv) => {
                const workingUv = WorkingUv.read(uv, [1, geometryScale.sourceScaleV]) ?? [uv[0], uv[1] * geometryScale.sourceScaleV]
                const workingPoint = ConeRange.evaluatePoint(workingSurface, workingUv)
                return WorkingPoint.retain(
                    workingPoint.map((value) => value / scale),
                    workingPoint,
                    scale
                )
            })
        }
        // Mesh generation binds the frontier first and interior nodes on first triangle reference.
        const committed = collectTriangulationNodes(
            tri.indices,
            boundary.map((_, index) => index)
        )
        tri = {
            ...tri,
            positions: committed.sourceIndices.map((index) => tri.positions[index]),
            nodeEvaluationUvs: tri.nodeEvaluationUvs?.length ? committed.sourceIndices.map((index) => tri.nodeEvaluationUvs[index]) : undefined,
            indices: committed.indices
        }
        if (interiorPoints) {
            interiorPoints = committed.sourceIndices.slice(boundary.length).map((index) => interiorPoints[index - boundary.length])
        }
        const result = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, boundary, tri, interiorPoints, {
            triangleOrientation: 'parametric-winding'
        })
        // Mesh generation allocates the complete frontier before removing triangles. The mesher retains
        // those boundary slots even when the final frontier adjustment leaves one unreferenced.
        return { ...result, retainedBoundaryVertexCount: boundary.length }
    }

    /**
     * Describes physical source intervals and the two periodic wire shift correction passes.
     * @param {object} face Transferred face or face occurrence being processed with `id`, `bounds`, `sameSense`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `repairPrecision`, `modelPrecision`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #describeProjectedCylinderWires(face, surface, settings) {
        let endpointCache = []
        const scale = Number(settings.lengthUnitScale) || 1
        /**
         * Retains the last projected physical interval before wire coefficients are shifted.
         * @param {({ edge: unknown, curve: unknown, domain: number[], samples: { parameter: number, pcurve: unknown, uv: unknown, position: unknown }[], reversed: boolean }|null)[]} chains Ordered edge sample chains for the current wire.
         * @returns {unknown} Value produced by the current operation.
         */
        function retainProjectionEndpoints(chains) {
            for (const chain of chains) {
                const curve = chain.samples[0].pcurve
                const endpoints = curve.workingUnitPcurve?.projectionEndpointUvs ?? curve.projectionEndpointUvs
                if (endpoints) {
                    endpointCache = CylinderWirePcurveContext.updateProjectionEndpointCache(
                        endpointCache,
                        evaluateProjectionCurveEndpoints(chain.curve, chain.domain, scale),
                        endpoints
                    )
                }
            }
            return chains
        }
        const wires = face.bounds.map((bound) => {
            if (bound.loopType === 'vertex') {
                return buildConicalDegenerateWire(bound, face, surface, settings)
            }
            const reverse = (face.sameSense !== false) !== (bound.sameSense !== false)
            let chains = bound.edges.flatMap((edge) => {
                if (edge.curveType === 'ELLIPSE') {
                    const reversed = (edge.curveMatchesEdgeOrientation === false) !== reverse
                    const chains = buildPeriodicCylinderEllipseChains(edge, surface, settings, face.id, reversed)
                    if (!chains) {
                        return [null]
                    }
                    return retainProjectionEndpoints(chains)
                }
                if (edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
                    // The edge polygon supplies 3D samples and the stored projected pcurve
                    // supplies UVs at exactly those parameters. Reprojecting XYZ loses its fit.
                    const reversed = (edge.curveMatchesEdgeOrientation === false) !== reverse
                    const chains = buildPeriodicBsplineChains(edge, surface, settings, face.id, reversed)
                    if (!chains) {
                        return [null]
                    }
                    return retainProjectionEndpoints(chains)
                }
                const curve = AnalyticGeometry.describeCurve(edge.curve),
                    info = resolveCylinderPcurveDomain(edge, curve, settings)
                if (!info) {
                    return []
                }
                const domain = info.workingCurveDomain ?? info.domain
                const cuts = curve.type === 'circle' ? PeriodicSeam.resolveEarlierOwnerCircleCuts(edge, curve, face.id, settings) : []
                const params = [domain[0], ...cuts, domain[1]].sort((a, b) => a - b)
                const pieces = params.slice(1).map((to, i) => {
                    const points = evaluateProjectionCurveEndpoints(curve, curve.type === 'line' ? info.domain : [params[i], to], scale)
                    const precision = (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
                    const seeds = [points.first, points.last].map(
                        (point) =>
                            endpointCache.find(
                                (entry) => entry.point.reduce((sum, value, axis) => sum + (value - point[axis]) ** 2, 0) < precision * precision
                            )?.uv ?? null
                    )
                    const from = params[i],
                        generated =
                            surface.type === 'cone'
                                ? ConeEndpointPcurve.buildOrderedPcurve(
                                      curve,
                                      surface,
                                      {
                                          ...settings,
                                          endpointProjectionSeeds: seeds
                                      },
                                      [from, to]
                                  )
                                : CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, curve.type === 'line' ? info.domain : [from, to], {
                                      ...settings,
                                      workingCurveDomain: curve.type === 'line' ? [from, to] : undefined,
                                      endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
                                      endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
                                  })
                    const pc = (surface.type === 'cylinder' ? CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, settings, info.domain) : null) ?? generated
                    const evaluation = buildRetainedPcurveEvaluation(pc)
                    if (!evaluation) {
                        return null
                    }
                    const probes = pc.endpointLineProjectionState?.probes
                    if (probes) {
                        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [probes[0], probes[3]], surface)
                    }
                    const endpoints = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                    const samples = [from, to].map((parameter) => ({
                        parameter,
                        pcurve: pc,
                        uv: evaluation.evaluateUv(parameter),
                        position: parameter === domain[0] ? endpoints[0] : parameter === domain[1] ? endpoints[1] : undefined
                    }))
                    const result = {
                        edge,
                        curve,
                        domain: [from, to],
                        samples,
                        reversed: (edge.curveMatchesEdgeOrientation === false) !== reverse
                    }
                    return result
                })
                // Topology replacement reverses a replacement wire's orientation, retaining its
                // stored child order. Wire initialization's later prepend for a reversed
                // containing wire is already represented by the wire reversal below.
                return pieces.some((piece) => !piece) ? [null] : retainProjectionEndpoints(pieces)
            })
            if (!chains.length || chains.some((c) => !c)) {
                return null
            }
            if (reverse) {
                chains.reverse()
            }
            let oriented = chains.map((c) => (c.reversed ? c.samples.slice().reverse() : c.samples))
            oriented = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(oriented))
            chains = chains.map((c, i) => ({ ...c, samples: oriented[i].toSorted((a, b) => a.parameter - b.parameter) }))
            const delta = chains.reduce((sum, c) => sum + (c.reversed ? -1 : 1) * (c.samples.at(-1).uv[0] - c.samples[0].uv[0]), 0)
            const row = chains.reduce((s, c) => s + 0.5 * (c.samples[0].uv[1] + c.samples.at(-1).uv[1]), 0) / chains.length
            return { chains, delta, row }
        })
        return wires
    }

    /**
     * Splits stored straight pcurves at the periodic cutting line and applies edge range copy.
     * @param {unknown} wires Wires in face traversal order.
     * @param {number} seam Seam used by the operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {number[]} compositionRangeU Composition range u used by the operation.
     * @param {unknown} faceId Face ID used by the operation.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    static #splitPeriodicCylinderWires(wires, seam, surface, settings, compositionRangeU, faceId) {
        const circleOwnerWalk = PeriodicCircleSeam.createCircleWireWalkOptions(surface, settings)
        const edgeWalk = RuledEdgeSampling.createCircleWireWalk(settings, circleOwnerWalk)
        const compositionPeriod = compositionRangeU[1] - compositionRangeU[0]
        const pieces = []
        for (const wire of wires) {
            for (const chain of wire.chains) {
                const { edge, curve, domain } = chain,
                    pc = chain.samples[0].pcurve
                if (curve.type === 'degenerate') {
                    pieces.push(chain)
                    continue
                }
                if (curve.type === 'ellipse' || curve.type === 'bspline_curve' || pc.type === 'bspline_curve') {
                    const replacements = CylinderSplineCuts.splitPeriodicCylinderSplineChain(chain, seam, surface, settings, faceId, compositionPeriod)
                    if (!replacements) {
                        return null
                    }
                    pieces.push(...replacements)
                    continue
                }
                const finalCirclePolygon =
                    curve.type === 'circle' ? RuledEdgeSampling.sampleEdgePoints(edge, surface, settings, edgeWalk) : null
                // A public or caller-supplied flat override can still need the
                // corner vertices and cut intervals of its transferred child edges.
                const sharedCircles = finalCirclePolygon?.computedSplitSampleChains
                    ? finalCirclePolygon
                    : curve.type === 'circle' ? PeriodicCircleSeam.sampleMissingSeamEdge(edge, curve, settings, circleOwnerWalk) : null
                // Later owners can split an already healed edge. Its stored pcurve
                // remains on this face, while edge discretization meshes every final physical
                // replacement independently on all owners.
                // Topology replacement's first cutting owner creates one topological vertex for
                // every physical split. Later pcurve translations cannot reevaluate it.
                const sharedEndpoints = sharedCircles?.computedSplitSampleChains?.flatMap((samples) => [samples[0], samples.at(-1)]) ?? []
                let inner = resolvePeriodicGridLineCutParameters(pc, domain, seam, compositionPeriod)
                if (sharedEndpoints.length) {
                    // A part behind the closing point of the circle states its ends in the natural turn.
                    const vertices = new Map(
                        sharedEndpoints.map(({ parameter, position }) => [
                            parameter + PeriodicReplacementRange.measureTurns(curve, parameter, domain),
                            position
                        ])
                    )
                    // The first face on the circle creates the vertex. All others keep its parameter.
                    inner = inner.filter(
                        (parameter) =>
                            findSeamVertex(curve, vertices, parameter, AnalyticGeometry.evaluateCirclePoint(curve, parameter), settings) ===
                            null
                    )
                    inner.push(...vertices.keys())
                }
                const cuts = [domain[0]]
                for (const parameter of inner.sort((a, b) => a - b)) {
                    if (
                        parameter - cuts.at(-1) > PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE &&
                        domain[1] - parameter > PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                    ) {
                        cuts.push(parameter)
                    }
                }
                cuts.push(domain[1])
                const intervals = cuts.slice(1).map((last, i) => [cuts[i], last])
                if (chain.reversed) {
                    intervals.reverse()
                }
                for (const [first, last] of intervals) {
                    const line = [
                        { parameter: first, pcurve: pc, uv: StraightPcurve.evaluateSurfaceCurve(pc, first) },
                        { parameter: last, pcurve: pc, uv: StraightPcurve.evaluateSurfaceCurve(pc, last) }
                    ]
                    const midU = (line[0].uv[0] + line[1].uv[0]) / 2
                    const onSeam =
                        curve.type === 'line' &&
                        Math.abs(line[0].uv[0] - line[1].uv[0]) < PeriodicRuledFrontier.#COMPOSITION_INTERSECTION_TOLERANCE &&
                        Math.abs(midU - seam - Math.round((midU - seam) / compositionPeriod) * compositionPeriod) <
                            PeriodicRuledFrontier.#COMPOSITION_INTERSECTION_TOLERANCE
                    const signedV = (line[1].uv[1] - line[0].uv[1]) * (chain.reversed ? -1 : 1)
                    // Shell assembly keeps the patch containing material. After wire orientation
                    // repair material is left of each traversal: +V needs the right boundary
                    // copy, -V the left copy. Midpoint rounding cannot select this topology.
                    const target = onSeam ? (signedV > 0 ? compositionRangeU[1] : seam) : 0.5 * (seam + compositionRangeU[1])
                    CylinderBoundaryPcurves.translateOrderedPcurveChain(
                        line,
                        onSeam
                            ? compositionPeriod * Math.round((target - midU) / compositionPeriod)
                            : ComposedCylinderFrontier.adjustByPeriod(midU, target, compositionPeriod)
                    )
                    let shifted = line[0].pcurve
                    let compositionPcurve = pc
                    // Edge range copy moves a periodic curve's retained first
                    // parameter into its natural period and translates the opposite pcurve.
                    const parameterShift =
                        curve.type === 'circle' && (first < -PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE || first >= FULL_TURN)
                            ? ComposedCylinderFrontier.adjustByPeriod(first, FULL_TURN / 2)
                            : 0
                    // Edge range copy goes through normalized fractions before storing
                    // either child interval. Even without a period shift, that
                    // multiplication can move the cut endpoint by one ULP.
                    const [start, finish] =
                        curve.type === 'circle' && intervals.length > 1
                            ? PeriodicReplacementRange.copyRange(...domain, first, last, FULL_TURN)
                            : [first + parameterShift, last + parameterShift]
                    if (parameterShift) {
                        const source = shifted.workingUnitPcurve ?? shifted,
                            normalized = {
                                ...source,
                                origin: source.origin.map((value, axis) => value - source.direction[axis] * parameterShift)
                            }
                        shifted = shifted.workingUnitPcurve ? { ...shifted, workingUnitPcurve: normalized } : normalized
                        // Edge range copy follows the stored pcurve's periodic placement.
                        // Keep that translated representation for wire assignment to surface patches;
                        // reversing these two translations changes rounded endpoints.
                        compositionPcurve = shifted
                    }
                    let positions, parameters
                    if (curve.type === 'circle') {
                        const rawDomain = resolveCylinderPcurveDomain(edge, curve, settings).domain
                        // The cut of this face and the shared one can differ by a rounding error.
                        const child = sharedCircles?.computedSplitSampleChains?.find((samples) =>
                            [
                                [samples[0], start],
                                [samples.at(-1), finish]
                            ].every(
                                ([sample, end]) =>
                                    Math.abs((sample.curveParameterValue ?? sample.parameter) - end) <
                                    PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                            )
                        )
                        if (child) {
                            parameters = child.map((sample) => sample.curveParameterValue ?? sample.parameter)
                            positions = child.map((sample) => sample.position)
                        } else if (first === rawDomain[0] && last === rawDomain[1] && parameterShift === 0) {
                            // Curve tessellation visits every owning pcurve after the circular
                            // Curve sampling walk. Retain midpoint insertions from B-spline co-owners
                            // on an unsplit physical interval before registering this face.
                            const retained = finalCirclePolygon?.map((point) => ({
                                position: point,
                                parameter: CircleSampleParameters.getRetainedParameter(point, curve)
                            }))
                            if (retained?.every((sample) => Number.isFinite(sample.parameter)) && retained.length >= 2) {
                                // The vertex of a closed circle has one parameter for both ends of the turn.
                                const ends = edge.curveMatchesEdgeOrientation === false ? [last, first] : [first, last]
                                retained[0].parameter = ends[0]
                                if (PlanarGeometry.pointsEqual(retained.at(-1).position, edge.end)) {
                                    retained.at(-1).parameter = ends[1]
                                } else {
                                    retained.push({ position: edge.end, parameter: ends[1] })
                                }
                                retained.sort((a, b) => a.parameter - b.parameter)
                                parameters = retained.map((sample) => sample.parameter)
                                positions = retained.map((sample) => sample.position)
                            }
                        }
                        if (!parameters) {
                            const count = DegenerateMeshingEdge.isDegeneratedEdge(edge, settings)
                                    ? 1
                                    : CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, finish - start, settings),
                                step = (finish - start) / count
                            let p = start
                            parameters = Array.from({ length: count + 1 }, (_, i) => {
                                const v = i === count ? finish : p
                                p += step
                                return v
                            })
                            positions = parameters.map(
                                (t, i) =>
                                    ((i === 0 || i === parameters.length - 1) &&
                                        sharedEndpoints.find((sample) => sample.parameter === t)?.position) ||
                                    (t - parameterShift === rawDomain[0]
                                        ? edge.curveMatchesEdgeOrientation === false
                                            ? edge.end
                                            : edge.start
                                        : t - parameterShift === rawDomain[1]
                                          ? edge.curveMatchesEdgeOrientation === false
                                              ? edge.start
                                              : edge.end
                                          : i === 0 || i === parameters.length - 1
                                            ? AnalyticGeometry.evaluateSurface(surface, StraightPcurve.evaluateSurfaceCurve(shifted, t)).position
                                            : AnalyticGeometry.evaluateCirclePoint(curve, t))
                            )
                            const scale = Number(settings.lengthUnitScale) || 1
                            const workingCurve = { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
                            positions.forEach((position, index) => {
                                const endpoint = index === 0 || index === positions.length - 1
                                const workingPoint =
                                    WorkingPoint.read(position, scale) ??
                                    (endpoint ? position.map((value) => value * scale) : AnalyticGeometry.evaluateCirclePoint(workingCurve, parameters[index]))
                                WorkingPoint.retain(position, workingPoint, scale)
                            })
                        }
                    } else {
                        parameters = [first, last]
                        positions = [
                            edge.curveMatchesEdgeOrientation === false ? edge.end : edge.start,
                            edge.curveMatchesEdgeOrientation === false ? edge.start : edge.end
                        ]
                    }
                    pieces.push({
                        ...chain,
                        compositionPcurve,
                        samples: parameters.map((parameter, i) => ({
                            parameter,
                            pcurve: shifted,
                            position: positions[i],
                            uv: StraightPcurve.evaluateSurfaceCurve(shifted, parameter)
                        }))
                    })
                }
            }
        }
        return pieces
    }

    /**
     * Applies shell assembly's junction test before independent curve intersections.
     * Closed-mode endpoints are period-adjusted around the cutting line. A gap
     * crossing that line creates an intersection even when neither curve endpoint
     * individually lies on it (wire splitting along a line/line intersection parameters).
     * @param {unknown} wires Wires in face traversal order.
     * @param {number} seam Seam used by the operation.
     * @param {number[]} uvScale UV scale used by the operation.
     * @returns {{ edge: unknown, parameter: unknown, junction: { v: unknown } }[]} Cylinder cut junctions.
     */
    static #resolveCylinderCutJunctions(wires, seam, uvScale) {
        const result = []
        for (const wire of wires) {
            // Topology replacement stores replacement children in increasing 3D curve order, but
            // Wire splitting along a line traverses their containing occurrence. Adjacent endpoints
            // must follow that orientation before line intersection parameters sees a junction.
            const chains = []
            for (let first = 0; first < wire.chains.length;) {
                let last = first + 1
                while (last < wire.chains.length && wire.chains[last].edge === wire.chains[first].edge) {
                    last++
                }
                const children = wire.chains.slice(first, last)
                if (children.every((child) => child.reversed === children[0].reversed)) {
                    const direction = children[0].reversed ? -1 : 1
                    children.sort((a, b) => direction * ((a.sourceDomain ?? a.domain)[0] - (b.sourceDomain ?? b.domain)[0]))
                }
                chains.push(...children)
                first = last
            }
            for (let index = 0; index < chains.length; index += 1) {
                const current = chains[index]
                const previous = chains[(index + chains.length - 1) % chains.length]
                const a = current.reversed ? current.samples.at(-1) : current.samples[0]
                const b = previous.reversed ? previous.samples[0] : previous.samples.at(-1)
                const x = a.uv[0] + ComposedCylinderFrontier.adjustByPeriod(a.uv[0], seam) - seam
                const y = b.uv[0] + ComposedCylinderFrontier.adjustByPeriod(b.uv[0], seam) - seam
                const codeA = Math.abs(x) <= PeriodicRuledFrontier.#COMPOSITION_INTERSECTION_TOLERANCE ? 0 : Math.sign(x)
                const codeB = Math.abs(y) <= PeriodicRuledFrontier.#COMPOSITION_INTERSECTION_TOLERANCE ? 0 : Math.sign(y)
                if ((codeA !== 0 && codeA === codeB) || Math.abs(x - y) >= FULL_TURN / 2) {
                    continue
                }
                const av = (WorkingUv.read(a.uv, uvScale) ?? [a.uv[0], a.uv[1] * uvScale[1]])[1]
                const bv = (WorkingUv.read(b.uv, uvScale) ?? [b.uv[0], b.uv[1] * uvScale[1]])[1]
                const v =
                    Math.abs(x) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                        ? Math.abs(y) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                            ? 0.5 * (av + bv)
                            : av
                        : Math.abs(y) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                          ? bv
                          : x * y > 0
                            ? 0.5 * (av + bv)
                            : (av * y - bv * x) / (y - x)
                const junction = { v }
                result.push(
                    { edge: current.edge.id, parameter: a.parameter, junction },
                    { edge: previous.edge.id, parameter: b.parameter, junction }
                )
            }
        }
        return result
    }

    /**
     * Pairs odd cutting-line intersections; coincident physical segments cancel in pairs.
     * @param {unknown[]} pieces Input pieces supplying `flatMap`.
     * @param {number} seam Seam used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`.
     * @param {unknown} wires Wires in face traversal order.
     * @param {number[]} compositionRangeU Input composition range u supplying `toReversed`.
     * @returns {{ physicalSeam: unknown, reversed: boolean, samples: { position: unknown, computedVertexId: unknown, uv: number[] }[] }[]} Composed cylinder seams.
     */
    static #buildComposedCylinderSeams(pieces, seam, settings, surface, wires, compositionRangeU) {
        const compositionPeriod = compositionRangeU[1] - compositionRangeU[0]
        const seamPieces = []
        const physicalSeams = []
        const uvScale = [
            1,
            LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1) /
                (surface.type === 'cone' ? Trigonometry.cos(surface.semiAngle) : 1)
        ]
        const sourceJunctions = PeriodicRuledFrontier.#resolveCylinderCutJunctions(wires, seam, uvScale)
        const endsOnGrid = pieces.flatMap((piece) =>
            [piece.samples[0], piece.samples.at(-1)].map((sample, index) => ({
                ...sample,
                edgeId: piece.edge?.id,
                gridParameter: piece.compositionSourceDomain?.[index] ?? sample.parameter,
                computedVertexId: PeriodicWireTopology.resolveSampleVertexId(piece, sample, settings)
            }))
        )
        // Wire splitting may reuse an endpoint vertex while retaining the intersector's
        // line parameter. Both periodic representations then refer to that vertex.
        for (const entry of sourceJunctions) {
            const endpoint = endsOnGrid.find(
                (sample) =>
                    sample.edgeId === entry.edge &&
                    Math.abs(sample.gridParameter - entry.parameter) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE &&
                    Number.isFinite(sample.compositionLineParameter)
            )
            if (endpoint) {
                entry.junction.v = endpoint.compositionLineParameter
            }
        }
        const closedJunctions = []
        for (const wire of wires) {
            const sourceEdges = new Map()
            for (const chain of wire.chains) {
                if (chain.edge.startVertexId == null || chain.edge.startVertexId !== chain.edge.endVertexId) {
                    continue
                }
                if (!sourceEdges.has(chain.edge.id)) {
                    sourceEdges.set(chain.edge.id, [])
                }
                sourceEdges.get(chain.edge.id).push(chain)
            }
            for (const chains of sourceEdges.values()) {
                chains.sort((first, last) => first.domain[0] - last.domain[0])
                const endpoints = [chains[0].samples[0], chains.at(-1).samples.at(-1)]
                if (
                    endpoints.some(
                        (sample) =>
                            Math.abs(sample.uv[0] - seam - Math.round((sample.uv[0] - seam) / compositionPeriod) * compositionPeriod) >=
                            PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                    )
                ) {
                    continue
                }
                const values = endpoints.map(
                    (sample) => (WorkingUv.read(sample.uv, uvScale) ?? [sample.uv[0], sample.uv[1] * uvScale[1]])[1]
                )
                // Line intersection parameters averages both closing endpoints
                // when their period-adjusted projections lie on the cutting line.
                closedJunctions.push(0.5 * (values[0] + values[1]))
            }
        }
        for (const u of compositionRangeU.toReversed()) {
            const ends = endsOnGrid
                .map((sample) => {
                    const junction = sourceJunctions.find(
                        (entry) => entry.edge === sample.edgeId && Math.abs(entry.parameter - sample.gridParameter) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE
                    )
                    if (!junction || Number.isFinite(sample.compositionLineParameter)) {
                        return sample
                    }
                    const targetU = seam + Math.round((sample.uv[0] - seam) / compositionPeriod) * compositionPeriod
                    return { ...sample, uv: [targetU, junction.junction.v / uvScale[1]], compositionLineParameter: junction.junction.v }
                })
                .filter((s) => Math.abs(s.uv[0] - u) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE)
                .sort((a, b) => a.uv[1] - b.uv[1])
            const groups = []
            for (const s of ends) {
                if (!groups.length || Math.abs(groups.at(-1)[0].uv[1] - s.uv[1]) > PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    groups.push([])
                }
                groups.at(-1).push(s)
            }
            const junctions = groups
                .filter((g) => g.length % 2 === 1)
                .map((g) => {
                    const a = WorkingUv.read(g[0].uv, uvScale) ?? [g[0].uv[0], g[0].uv[1] * uvScale[1]],
                        b = WorkingUv.read(g.at(-1).uv, uvScale) ?? [g.at(-1).uv[0], g.at(-1).uv[1] * uvScale[1]]
                    const v =
                        g.find((sample) => Number.isFinite(sample.compositionLineParameter))?.compositionLineParameter ??
                        closedJunctions.find((value) => Math.abs(value - a[1]) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE) ??
                        (g.length === 1 ? a[1] : 0.5 * (a[1] + b[1]))
                    return {
                        position: g[0].position,
                        computedVertexId: g.find((sample) => Number.isFinite(sample.computedVertexId))?.computedVertexId,
                        uv: WorkingUv.retain([u, v / uvScale[1]], [u, v], uvScale)
                    }
                })
            for (let i = 0; i + 1 < junctions.length; i += 2) {
                const samples = [junctions[i], junctions[i + 1]]
                const originalDomain = samples.map((sample) => (WorkingUv.read(sample.uv, uvScale) ?? sample.uv)[1])
                // Wire splitting along a line creates one topological edge with two pcurves, then applies B.Range once.
                // Both banks therefore tessellate at the same physical 3D curve parameters.
                const copiedRange = PeriodicReplacementRange.copyEdgeReplacementRange(...originalDomain, ...originalDomain)
                let physicalSeam = physicalSeams.find((candidate) =>
                    candidate.domain.every((value, index) => Math.abs(value - copiedRange[index]) < PeriodicRuledFrontier.#PARAMETRIC_COINCIDENCE_TOLERANCE)
                )
                if (!physicalSeam) {
                    physicalSeam = { domain: copiedRange }
                    physicalSeams.push(physicalSeam)
                }
                const { domain } = physicalSeam
                const pcurve = {
                    type: 'line',
                    origin: [u, 0, 0],
                    direction: [0, 1 / uvScale[1], 0],
                    domain,
                    workingUnitPcurve: { type: 'line', origin: [u, 0, 0], direction: [0, 1, 0], domain },
                    parameterScaleFactor: uvScale
                }
                samples.forEach((sample, index) =>
                    Object.assign(sample, {
                        parameter: domain[index],
                        pcurve,
                        uv: WorkingUv.retain([u, domain[index] / uvScale[1]], [u, domain[index]], uvScale)
                    })
                )
                seamPieces.push({ physicalSeam, reversed: u === compositionRangeU[1], samples })
            }
        }
        return seamPieces
    }
}
