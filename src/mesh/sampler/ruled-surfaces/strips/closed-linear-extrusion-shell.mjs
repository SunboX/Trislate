import { MeshShapeTolerances } from '../../wires/shape-tolerances.mjs'
import { WorkingExtrusionGeometry, collectLinearExtrusionSurfaceNodes } from '../../extrusion/working-geometry.mjs'
import { BoundaryConstraintEdges } from '../../bspline/polygons/boundary-constraint-edges.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve.mjs'
import { WorkingPoint, WorkingUv } from '../../geometry/working-point.mjs'
import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { PcurveRailSampling } from '../../bspline/rails/curve-on-surface-sampling.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { ExtrusionPolygonBoundary } from '../../extrusion/boundaries/complex-polygon.mjs'
import { CylinderBoundaryPcurves } from '../../cylinder/boundary-pcurves.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../../bspline/refinement/refinement-control-loop.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { sampleAnalyticExtrusionEdge } from '../../extrusion/dense-strips.mjs'
import { SplineDivision } from '../../periodic/seam-cuts.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Samples a closed shell built from compatible B-spline extrusion rails. */
export class ClosedExtrusionShell {
    /**
     * Meshes two closed extrusion rails through missing-seam topology and extrusion control replay.
     * Each closed edge keeps independent UV seam nodes. Surface nodes come from the coupled
     * interval filters; Watson insertion and mesh control decide which candidates survive.
     *
     * @param {object} face STEP face containing two closed rail bounds.
     * @param {object} surface Hosting linear extrusion.
     * @param {object} settings Import meshing settings.
     * @returns {object} Face triangulation, or an empty sample for unsupported topology.
     */
    static sampleClosedLinearExtrusionBsplineShell(face, surface, settings) {
        if (
            surface?.type !== 'linear_extrusion' ||
            face?.bounds?.length !== 2 ||
            face.bounds.some((bound) => bound.edges?.length !== 1 || !PlanarGeometry.pointsEqual(bound.edges[0].start, bound.edges[0].end))
        ) {
            return PlanarGeometry.createEmptySample()
        }
        const basis = surface.basisCurve
        const period = basis?.domain ? basis.domain[1] - basis.domain[0] : Math.PI * 2
        if (!(period > 0) || !['bspline_curve', 'circle', 'ellipse'].includes(basis?.type)) {
            return PlanarGeometry.createEmptySample()
        }
        const resolvedSamplingSettings = EdgeSamplingSettings.resolveEdgeGateBoundingBoxRatioMeshingSettings(settings)
        const rails = face.bounds.map((bound) => {
            const edge = bound.edges[0]
            const rail = ClosedExtrusionShell.#sampleClosedExtrusionRail(edge, surface, resolvedSamplingSettings, period)
            const wireReversed = (face.sameSense !== false) !== (bound.sameSense !== false)
            const reversed = (edge.curveMatchesEdgeOrientation === false) !== wireReversed
            // A closed one-edge wire still joins its last pcurve endpoint to its first.
            // Periodic wire shift correction transforms coefficients at that join, then centers the whole wire.
            const shifted = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods([reversed ? rail.slice().reverse() : rail], 0, {
                period,
                center: (basis.domain?.[0] ?? 0) + period / 2
            })[0]
            return reversed ? shifted.slice().reverse() : shifted
        })
        // Curve tessellator permits endpoint-only B-splines. Mesh initialization
        // links their distinct UV endpoints even when the closed rail has just one physical vertex.
        if (rails.some((rail) => rail.length < 2)) {
            return PlanarGeometry.createEmptySample()
        }
        const boundary = ClosedExtrusionShell.#buildClosedExtrusionBoundary(rails, surface, period, resolvedSamplingSettings)
        if (!boundary) {
            return PlanarGeometry.createEmptySample()
        }
        const boundedSurface = {
            ...surface,
            uDomain: boundary.uDomain,
            vDomain: [
                LongLists.minimum(boundary.samples.map((sample) => sample.uv[1])),
                LongLists.maximum(boundary.samples.map((sample) => sample.uv[1]))
            ]
        }
        const {
            workingSurface: convertedSurface,
            workingBoundary,
            workingSettings,
            scale
        } = WorkingExtrusionGeometry.buildExtrusion(boundedSurface, boundary.samples, {
            ...resolvedSamplingSettings,
            // Mesh deflection raises face control to twice its largest
            // healed edge/vertex tolerance after the shared rails are discretized.
            linearDeflection: MeshShapeTolerances.resolveFaceDeflection(face, resolvedSamplingSettings)
        })
        const workingDomain = boundary.domainLoop.map((sample) => ({
            ...sample,
            uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
        }))
        // Retained pcurve V values were transferred before sampling. Reconstructing
        // their bounds from source V loses the independently retained working bits.
        const workingSurface = {
            ...convertedSurface,
            vDomain: [
                LongLists.minimum(workingBoundary.map((sample) => sample.uv[1])),
                LongLists.maximum(workingBoundary.map((sample) => sample.uv[1]))
            ]
        }
        const { uParams, vParams } = ExtrusionPolygonBoundary.resolveParamSets(workingSurface, face, workingSettings, workingDomain)
        const seeds = collectLinearExtrusionSurfaceNodes(workingSurface, uParams, vParams, workingSettings)
        const triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(
            workingSurface,
            workingBoundary.map((sample) => sample.uv),
            seeds,
            workingSettings,
            {
                targetInteriorCount: Infinity,
                allowPartial: true,
                triangulationMode: 'bowyer_watson',
                constraintMode: 'replay',
                constraintEdges: boundary.constraintEdges,
                constraintBoundaryEdges: boundary.constraintEdges,
                domainBoundaryUvs: workingDomain.map((sample) => sample.uv),
                boundaryInsertionOrder: 'sum',
                preControlCandidateOrdering: 'sum',
                initialPreControlReplayFrontierAdjust: true,
                finalizePreControlReplayFrontierAdjust: false,
                preserveReplayTriangleOrder: true,
                controlCandidateOrdering: 'source',
                controlInsertionOrder: 'sum',
                persistProcessedEdgesAcrossIterations: true,
                boundaryNodePositions: workingBoundary.map((sample) => sample.position)
            }
        )
        if (globalThis.process?.env?.DEBUG_CLOSED_EXTRUSION_REPLAY === '1') {
            globalThis.__closedExtrusionReplay ??= []
            globalThis.__closedExtrusionReplay.push({
                face,
                surface: boundedSurface,
                settings: resolvedSamplingSettings,
                boundary,
                uParams,
                vParams,
                seeds,
                triangulation
            })
        }
        const documentTriangulation = triangulation
            ? {
                  ...triangulation,
                  positions: triangulation.positions.map(([u, v]) => [u, v / scale])
              }
            : null
        if (!documentTriangulation) {
            return PlanarGeometry.createEmptySample()
        }
        return {
            ...DelaunayTriangles.buildTrimmedSurfacePolygonSample(boundedSurface, face.sameSense, boundary.samples, documentTriangulation, null, {
                triangleOrientation: 'parametric-winding',
                normalMode: settings.includeSurfaceNormals ? 'surface' : 'poly-triangulation',
                preserveVertices: true
            }),
            workingUnitPositions: triangulation.positions.map(
                (uv, index) =>
                    workingBoundary[index]?.position ?? AnalyticGeometry.evaluateSurface(workingSurface, triangulation.nodeEvaluationUvs?.[index] ?? uv).position
            )
        }
    }

    /**
     * Samples the retained full edge domain before applying the owning surface's 2D deflection checks.
     * Closed topology has coincident endpoints, so endpoint inversion cannot recover its parameter span.
     *
     * @param {object} edge Closed rail edge.
     * @param {object} surface Hosting extrusion.
     * @param {object} settings Edge settings.
     * @param {number} period Surface U period.
     * @returns {object[]} Natural curve-parameter samples, including both seam endpoints.
     */
    static #sampleClosedExtrusionRail(edge, surface, settings, period) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type === 'bspline_curve') {
            const evaluation = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, settings)
            if (!evaluation) {
                return []
            }
            const shared = SplineDivision.listPoints(edge, settings)
            if (shared) {
                return shared.map((point) => ({ ...point, pcurve: evaluation.pcurve, uv: evaluation.evaluateUv(point.parameter) }))
            }
            const parameters = PcurveRailSampling.resolveOwnerSplitParameters(
                edge,
                curve,
                surface,
                settings,
                TangentialDeflection.resolveBsplineParameters(curve, ...curve.domain, settings)
            )
            const scale = Number(settings.lengthUnitScale) || 1
            const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            return parameters.map((parameter, index) => ({
                parameter,
                pcurve: evaluation.pcurve,
                uv: evaluation.evaluateUv(parameter),
                position:
                    index === 0
                        ? edge.start.slice()
                        : index === parameters.length - 1
                          ? edge.end.slice()
                          : WorkingPoint.retain(
                                BsplineCurve.evaluatePoint(curve, parameter),
                                BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter, curve.domain),
                                scale
                            )
            }))
        }
        if (curve?.type !== 'circle' && curve?.type !== 'ellipse') {
            return []
        }
        // Curve tessellation evaluates the stored pcurve at the retained 3D polygon parameter.
        // Inverting an already evaluated ellipse point changes UV low bits and Delaunay ties.
        const samples = sampleAnalyticExtrusionEdge(edge, surface, settings)
        for (let index = 1; index < samples.length; index += 1) {
            while (samples[index].uv[0] - samples[index - 1].uv[0] > period / 2) {
                samples[index].uv[0] -= period
            }
            while (samples[index].uv[0] - samples[index - 1].uv[0] < -period / 2) {
                samples[index].uv[0] += period
            }
        }
        // Without its closing vertex, a rail does not reach the other side of the seam.
        if (samples.length > 1 && !PlanarGeometry.pointsEqual(samples[0].position, samples.at(-1).position)) {
            const first = samples[0]
            const pcurve = first.pcurve
            const domain = pcurve?.domain
            if (!domain || !Number.isFinite(first.parameter)) {
                return []
            }
            const parameter = samples.at(-1).parameter > first.parameter ? domain[1] : domain[0]
            // The position-only closed-loop sampler omits its final coincident vertex.
            // Restore the actual curve endpoint with its parameter and stored pcurve;
            // otherwise periodic wire shift correction falls back to adding periods to sampled UVs.
            samples.push({
                ...first,
                position: edge.end.slice(),
                parameter,
                uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            })
        }
        return samples
    }

    /**
     * Places both periodic wires in their common U interval and adds the two missing seam constraints.
     * Meshing registers each edge in natural parameter order, independently of its wire orientation.
     * UV deduplication retains the two coincident XYZ nodes on opposite sides of the seam.
     *
     * @param {object[][]} rails Natural rail samples.
     * @param {object} surface Hosting linear extrusion.
     * @param {number} period Surface period.
     * @param {{linearDeflection: number, lengthUnitScale?: number}} settings Meshing settings with the retained working-unit context.
     * @returns {object|null} Boundary pool, classifier and constraint links, or `null` when no single seam joins the rails.
     */
    static #buildClosedExtrusionBoundary(rails, surface, period, settings) {
        const firstParameter = surface.basisCurve.domain?.[0] ?? 0
        // Missing seam repair chooses the stored pcurve's last parameter, adjusts it
        // around the natural lower bound, then inserts that exact shell assembly grid.
        const seam = ClosedExtrusionShell.#selectClosedExtrusionSeam(rails, firstParameter, period)
        const rows = rails.map((rail) => {
            const row = rail[0].uv[0] <= rail.at(-1).uv[0] ? rail : rail.slice().reverse()
            const center = 0.5 * (row[0].uv[0] + row.at(-1).uv[0])
            // The rails lie between the two sides of the seam. It can start anywhere in the natural range.
            const offset = center - (seam + 0.5 * period)
            const shift = Math.abs(offset) > 0.5 * period ? (offset > 0 ? -period : period) * Math.floor(Math.abs(offset) / period + 0.5) : 0
            const pcurve = row[0].pcurve
            // Topology repair shifts the stored pcurve, then meshing evaluates it. Shifting sampled UVs
            // instead adds a lossy round trip when the original line was on a neighboring period.
            const shiftedPcurve = shift !== 0 && pcurve ? ClosedExtrusionShell.#shiftClosedExtrusionPcurve(pcurve, shift) : null
            return row.map((sample) => ({
                ...sample,
                uv: shiftedPcurve
                    ? ProjectedPcurveEvaluation.evaluateUv(shiftedPcurve, sample.parameter)
                    : shift === 0
                      ? sample.uv
                      : [sample.uv[0] + shift, sample.uv[1]]
            }))
        })
        if (!rows.every((row) => ClosedExtrusionShell.#joinsSeam(row, surface, [seam, seam + period], settings.linearDeflection))) {
            return null
        }
        // Mesh repair retains the pcurve endpoint selected at each junction. Distinct
        // rails can retain different U residuals on the same physical seam edge.
        const firstIsLower = rows[0][0].uv[1] <= rows[1][0].uv[1]
        const first = firstIsLower ? rows[0] : rows[0].toReversed()
        const second = firstIsLower ? rows[1].toReversed() : rows[1]
        const scale = Number(settings.lengthUnitScale) || 1
        /**
         * Builds one generated line-pcurve endpoint while retaining transferred V.
         * @param {object} sample Input sample supplying `uv`.
         * @param {number} u U coordinate in the surface parameter space.
         * @returns {object} Value.
         */
        const seamEndpoint = (sample, u) => {
            const working = WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
            return { ...sample, uv: WorkingUv.retain([u, sample.uv[1]], [u, working[1]], [1, scale]) }
        }
        // Mesh repair visits the stored wire sequentially. Applying its endpoint
        // ownership to the generated line pcurves preserves a rail residual only
        // when that rail owns the junction; snapping every rail to the grid does not.
        const firstSeam = firstIsLower ? seam + period : seam
        const lastSeam = firstIsLower ? seam : seam + period
        const healed = EdgeSampleChainUtils.healOrderedWire([
            { samples: first },
            { samples: [seamEndpoint(first.at(-1), firstSeam), seamEndpoint(second[0], firstSeam)] },
            { samples: second },
            { samples: [seamEndpoint(second.at(-1), lastSeam), seamEndpoint(first[0], lastSeam)] }
        ])
        rows[0] = firstIsLower ? healed[0].samples : healed[0].samples.toReversed()
        rows[1] = firstIsLower ? healed[2].samples.toReversed() : healed[2].samples
        const samples = []
        const indices = new Map()
        /**
         * Registers a UV vertex without collapsing periodic XYZ seam duplicates.
         * @param {object} sample Input sample supplying `uv`.
         * @returns {unknown} Value produced by the current operation.
         */
        const register = (sample) => {
            const key = sample.uv.join(',')
            if (!indices.has(key)) {
                indices.set(key, samples.length)
                samples.push(sample)
            }
            return indices.get(key)
        }
        const firstIndices = rows[0].map(register)
        register(firstIsLower ? rows[1].at(-1) : rows[1][0])
        const secondIndices = rows[1].map(register)
        const wire = firstIsLower
            ? [...firstIndices, ...secondIndices.slice().reverse()]
            : [...firstIndices.slice().reverse(), ...secondIndices]
        const materialLinks = new Map(
            wire.map((node, offset) => {
                const edge = [node, wire[(offset + 1) % wire.length]]
                return [BoundaryConstraintEdges.edgeKey(...edge), edge]
            })
        )
        const constraintEdges = []
        /**
         * Retains material orientation independently of physical edge allocation.
         * @param {unknown} first First operand in the calculation.
         * @param {unknown} last Last operand in the calculation.
         * @returns {number} Value.
         */
        const appendLink = (first, last) => constraintEdges.push(materialLinks.get(BoundaryConstraintEdges.edgeKey(first, last)))
        /**
         * Visits each rail in the increasing parameter order of its stored 3D curve.
         * @param {object[]} nodes Input nodes supplying `toReversed`.
         * @param {unknown[]} row Row used by the operation.
         * @returns {void} Updates the supplied nodes.
         */
        const appendRail = (nodes, row) => {
            const increasing = row[0].parameter > row.at(-1).parameter ? nodes.toReversed() : nodes
            for (let index = 1; index < increasing.length; index += 1) {
                appendLink(increasing[index - 1], increasing[index])
            }
        }
        appendRail(firstIndices, rows[0])
        // Mesh initialization visits all pcurves of the shared seam edge
        // together. Its opposite occurrence later reuses those same registered links.
        // The classifier walk instead visits the second rail between the two sides.
        const seamEnds = firstIsLower
            ? [
                  [firstIndices.at(-1), secondIndices.at(-1)],
                  [firstIndices[0], secondIndices[0]]
              ]
            : [
                  [firstIndices[0], secondIndices[0]],
                  [firstIndices.at(-1), secondIndices.at(-1)]
              ]
        for (const [first, last] of seamEnds) {
            appendLink(first, last)
        }
        appendRail(secondIndices, rows[1])
        return { samples, constraintEdges, domainLoop: wire.map((index) => samples[index]), uDomain: [seam, seam + period] }
    }

    /**
     * Tests whether a rail runs from one side of the seam to the other.
     *
     * The seam is one straight line of the extrusion. It cannot join a rail that starts at another place of the profile, and the
     * boundary would cross itself where a rail turns back beyond the seam.
     * @param {{uv: number[], position: number[]}[]} row Rail samples in the direction of growing U.
     * @param {object} surface Hosting linear extrusion.
     * @param {[number, number]} sides U coordinates of both sides of the seam.
     * @param {number} tolerance Largest invisible distance between the end of a rail and the seam, in document units.
     * @returns {boolean} Whether the seam closes the rail.
     */
    static #joinsSeam(row, surface, [first, last], tolerance) {
        const ends = [
            [row[0], first],
            [row.at(-1), last]
        ]
        return (
            row.slice(1, -1).every(({ uv: [u] }) => u > first && u < last) &&
            ends.every(([{ uv, position }, u]) => {
                const seam = AnalyticGeometry.evaluateSurfacePosition(surface, [u, uv[1]])
                return PlanarGeometry.squaredDistance3D(position, seam) <= tolerance * tolerance
            })
        )
    }

    /**
     * Applies missing seam repair's endpoint/common-endpoint choice for two full-period rails.
     * @param {object[][]} rails Increasing 3D curve-parameter samples of the closed wires.
     * @param {number} lower Natural support U lower bound.
     * @param {number} period Natural support U period.
     * @returns {number} shell assembly's selected lower grid coordinate.
     */
    static #selectClosedExtrusionSeam(rails, lower, period) {
        /**
         * Reads the original stored curve, before meshing and endpoint ownership.
         * @param {unknown[]} rail Rail used by the operation.
         * @param {boolean} last Last flag in the calculation.
         * @returns {unknown} Value produced by the current operation.
         */
        const endpoint = (rail, last) => {
            const pcurve = rail[0].pcurve
            const parameter = pcurve?.domain?.[last ? 1 : 0]
            return pcurve && Number.isFinite(parameter)
                ? ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)[0]
                : rail[last ? rail.length - 1 : 0].uv[0]
        }
        let found = 0
        let selected = lower
        for (let index = 0; index < rails.length; index += 1) {
            const value = endpoint(rails[index], true)
            const u = value + ClosedExtrusionShell.#adjustSeamByPeriod(value, lower, period)
            if (found === 2 && Math.abs(u) > Math.abs(selected)) {
                continue
            }
            if (!found || (found === 1 && Math.abs(u) < Math.abs(selected))) {
                found = 1
                selected = u
            }
            if (index !== 0) {
                continue
            }
            const start = endpoint(rails[1], false)
            const other = start + ClosedExtrusionShell.#adjustSeamByPeriod(start, u, period)
            if (Math.abs(other - u) < 1e-9 && (found !== 2 || Math.abs(u) < Math.abs(selected))) {
                found = 2
                selected = u
            }
        }
        return selected < lower || selected > lower + period ? selected + ClosedExtrusionShell.#adjustSeamByPeriod(selected, lower + period / 2, period) : selected
    }

    /**
     * Returns nearest periodic offset's whole-period translation and half-period tie.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static #adjustSeamByPeriod(value, target, period) {
        const difference = value - target
        if (Math.abs(difference) <= period / 2) {
            return 0
        }
        return (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }

    /**
     * Translates the stored pcurve and its transferred adaptor together, as topology repair shifts periodic wires.
     * @param {object} pcurve Document-unit pcurve with optional retained working coefficients.
     * @param {number} shift U translation in document parameter space.
     * @returns {object} Independently translated pcurve.
     */
    static #shiftClosedExtrusionPcurve(pcurve, shift) {
        return {
            ...pcurve,
            ...(pcurve.origin ? { origin: [pcurve.origin[0] + shift, ...pcurve.origin.slice(1)] } : {}),
            ...(pcurve.controlPoints ? { controlPoints: pcurve.controlPoints.map((point) => [point[0] + shift, ...point.slice(1)]) } : {}),
            ...(pcurve.workingUnitPcurve
                ? {
                      workingUnitPcurve: ClosedExtrusionShell.#shiftClosedExtrusionPcurve(pcurve.workingUnitPcurve, shift * pcurve.parameterScaleFactor[0])
                  }
                : {})
        }
    }
}
