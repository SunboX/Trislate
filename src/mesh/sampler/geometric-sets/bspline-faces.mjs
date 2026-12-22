import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { CachedSurfaceEvaluation } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineIsoProjection } from '../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineGridControls } from '../bspline/grids/trimmed-grid-controls.mjs'
import { BsplineGridFilter } from '../bspline/grids/analytical-filter.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { collectTriangulationNodes } from '../triangulation/triangulation-commit.mjs'
import { isBsplineSurfaceAxisClosed } from '../../../brep/surfaces/bspline/domain/surface-closure.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { evaluateBsplineSurfaceDirectPoint } from '../../../brep/surfaces/bspline/evaluation/surface-direct-evaluation.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../bspline/refinement/index.mjs'

/** Samples standalone B-spline faces from STEP geometric sets. */
export class GeometricSetBsplineFace {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Samples a finite tensor-product B-spline using the natural edges made by face construction.
     * The same NURBS range splitter and deflection controller used for trimmed faces then control
     * its interior. Pole counts determine continuity seeds, never the final tessellation budget.
     *
     * @param {object} face Natural finite face descriptor.
     * @param {object} surface Tensor-product B-spline surface.
     * @param {object} settings Meshing tolerances and working units.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Face triangulation.
     */
    static sampleFace(face, surface, settings) {
        settings = EdgeSamplingSettings.resolveWorkingBudgetInSourceUnits(settings)
        const debugSelection = globalThis.process?.env?.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID
        const traceReplay = settings?.debugGeometricSetReplay || debugSelection === String(face.id)
        const boundary = GeometricSetBsplineFace.buildBoundary(surface, settings)
        if (!boundary) {
            return PlanarGeometry.createEmptySample()
        }
        const seeds = GeometricSetBsplineFace.#collectSurfaceNodes(surface, boundary.domainLoop, settings)
        let triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(
            surface,
            boundary.samples.map((sample) => sample.uv),
            seeds,
            settings,
            {
                targetInteriorCount: Infinity,
                allowPartial: true,
                triangulationMode: 'bowyer_watson',
                constraintMode: 'replay',
                constraintEdges: boundary.constraintEdges,
                constraintBoundaryEdges: boundary.constraintEdges,
                domainBoundaryUvs: boundary.domainLoop.map((sample) => sample.uv),
                boundaryInsertionOrder: 'sum',
                preControlCandidateOrdering: 'sum',
                initialPreControlReplayFrontierAdjust: true,
                finalizePreControlReplayFrontierAdjust: false,
                preserveReplayTriangleOrder: true,
                controlCandidateOrdering: 'source',
                controlInsertionOrder: 'sum',
                // Deflection-controlled Delaunay refinement allocates the edge-pair map once.
                // a link already examined in an earlier pass is not examined again.
                persistProcessedEdgesAcrossIterations: true,
                boundaryNodePositions: boundary.samples.map((sample) => sample.position),
                collectDiagnostics: Boolean(traceReplay || globalThis.process?.env?.DEBUG_CONTROL_REPLAY_UV),
                ...(traceReplay ? { debugPreControlSnapshots: true, debugControlReplayOutcomes: true } : {})
            }
        )
        if (traceReplay) {
            StepMeshingScope.exposeGeometry()
            globalThis.__geometricSetReplay = { face, surface, settings, boundary, seeds, triangulation }
        }
        if (!triangulation) {
            return PlanarGeometry.createEmptySample()
        }
        // The mesher binds the natural frontier first, then each interior node at its first triangle reference.
        const committed = collectTriangulationNodes(
            triangulation.indices,
            boundary.samples.map((_, index) => index)
        )
        triangulation = {
            ...triangulation,
            positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
            nodeEvaluationUvs: triangulation.nodeEvaluationUvs?.length
                ? committed.sourceIndices.map((index) => triangulation.nodeEvaluationUvs[index])
                : undefined,
            indices: committed.indices
        }
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
        const workingPositions = triangulation.positions.map((uv, index) =>
            index < boundary.samples.length
                ? WorkingPoint.read(boundary.samples[index].position, scale)
                : CachedSurfaceEvaluation.evaluateCachedPoint(workingSurface, triangulation.nodeEvaluationUvs?.[index] ?? uv, GeometricSetBsplineFace.#UNCLAMPED_SURFACE_VALUE)
        )
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(
            surface,
            face.sameSense,
            boundary.samples,
            triangulation,
            workingPositions.slice(boundary.samples.length).map((point) => point.map((value) => value / scale)),
            {
                triangleOrientation: 'parametric-winding',
                indexedOutput: settings.indexedOutput,
                // Natural UV seams and folded tensor-product spans can share XYZ positions.
                // Indexed triangulation preserves those independent parametric nodes.
                preserveVertices: true
            }
        )
        return { ...sample, workingUnitPositions: workingPositions }
    }

    /**
     * Builds natural iso edges in node-allocation order and retains the oriented classifier links.
     *
     * @param {object} surface Tensor-product B-spline surface.
     * @param {object} settings Edge meshing tolerances and working units.
     * @param {{domains?: number[][]}} [options={}] Relocated natural seams on a periodic support.
     * @returns {object|null} Boundary node pool, classifier links and original iso parameters.
     */
    static buildBoundary(surface, settings, options = {}) {
        // Face construction stores Umin, Vmin, Umax, Vmax in its natural wire.
        // Mesh initialization registers each curve in increasing
        // parameter order; a reversed occurrence flips each link, not that order.
        const edgeSpecs = [
            [0, 0, true],
            [1, 0, false],
            [0, 1, false],
            [1, 1, true]
        ]
        const samples = []
        const sampleIndices = new Map()
        const edgeIndices = []
        const edgeParameters = []
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = resolveOrderedWorkingBsplineSurface(surface, scale)
        const coincidenceTolerance = 1e-7 / scale
        const closedAxes = [0, 1].map((axis) => isBsplineSurfaceAxisClosed(surface, axis, coincidenceTolerance))
        const domains = options.domains ?? [surface.uDomain, surface.vDomain]
        // A shared seam mesh edge owns both face pcurves. Mesh generation visits both
        // when it first encounters that edge, then reuses their links on its next
        // occurrence. Group those allocations without changing classifier traversal.
        const allocationOrder = []
        for (let index = 0; index < edgeSpecs.length; index += 1) {
            const axis = edgeSpecs[index][0]
            const occurrences = closedAxes[axis]
                ? edgeSpecs.flatMap(([candidateAxis], candidate) => (candidateAxis === axis ? [candidate] : []))
                : [index]
            for (const occurrence of occurrences) {
                if (!allocationOrder.includes(occurrence)) {
                    allocationOrder.push(occurrence)
                }
            }
        }
        const physicalParameters = new Map()
        for (const edgeIndex of allocationOrder) {
            const [fixedAxis, end] = edgeSpecs[edgeIndex]
            const variableAxis = 1 - fixedAxis
            const fixedDomain = domains[fixedAxis]
            const domain = domains[variableAxis]
            const fixedValue = fixedDomain[end]
            const physicalFixedValue = closedAxes[fixedAxis] ? fixedDomain[0] : fixedValue
            const iso = BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, physicalFixedValue)
            if (!iso) {
                return null
            }
            const curve = { ...iso, type: 'bspline_curve', controlPoints: iso.poles, domain: variableAxis === 0 ? surface.uDomain : surface.vDomain }
            const workingIso = BsplineIsoProjection.resolveIsoCurvePoles(workingSurface, fixedAxis, physicalFixedValue)
            const workingCurve = { ...workingIso, type: 'bspline_curve', controlPoints: workingIso.poles, domain: curve.domain }
            /**
             * Evaluates the exact linear pcurve supplied by face construction.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {unknown} Evaluated [u, v] coordinates on the owning support.
             */
            const evaluateUv = (parameter) => (fixedAxis === 0 ? [fixedValue, parameter] : [parameter, fixedValue])
            const physicalKey = `${fixedAxis}:${physicalFixedValue}`
            const parameters =
                physicalParameters.get(physicalKey) ??
                TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                    TangentialDeflection.resolveBsplineParameters(curve, domain[0], domain[1], settings, { minimumPointCount: 2 }),
                    curve,
                    surface,
                    settings,
                    { evaluation: { evaluateUv } }
                )
            physicalParameters.set(physicalKey, parameters)
            edgeParameters[edgeIndex] = parameters
            edgeIndices[edgeIndex] = parameters.map((parameter) => {
                const uv = evaluateUv(parameter)
                const key = uv.join(',')
                if (!sampleIndices.has(key)) {
                    sampleIndices.set(key, samples.length)
                    // Face construction supplies corner vertices from direct surface point evaluation;
                    // interior edge points come from the shared 3D curve adaptor.
                    const vertexUv = uv.map((value, axis) =>
                        closedAxes[axis] && value === domains[axis][1]
                            ? domains[axis][0]
                            : value
                    )
                    const working = domain.includes(parameter)
                        ? evaluateBsplineSurfaceDirectPoint(workingSurface, vertexUv, GeometricSetBsplineFace.#UNCLAMPED_SURFACE_VALUE)
                        : BsplineCurve.evaluateAdaptorPoint(workingCurve, parameter)
                    samples.push({ uv, position: WorkingPoint.retain(AnalyticGeometry.evaluateSurface(surface, uv, GeometricSetBsplineFace.#UNCLAMPED_SURFACE_VALUE).position, working, scale) })
                }
                return sampleIndices.get(key)
            })
        }
        const orientedEdges = edgeIndices.map((indices, edgeIndex) => (edgeSpecs[edgeIndex][2] ? indices.slice().reverse() : indices))
        const constraintEdges = allocationOrder.flatMap((edgeIndex) => {
            const indices = edgeIndices[edgeIndex]
            return indices
                .slice(1)
                .map((index, position) => (edgeSpecs[edgeIndex][2] ? [index, indices[position]] : [indices[position], index]))
        })
        const domainLoop = orientedEdges.flatMap((indices) => indices.slice(0, -1).map((index) => samples[index]))
        return { samples, constraintEdges, domainLoop, edgeParameters, edgeIndices }
    }

    /**
     * Applies the two coupled analytical filtering passes of NURBS parameter subdivision.
     *
     * @param {object} surface Tensor-product B-spline surface.
     * @param {{uv: number[]}[]} domainLoop Oriented natural boundary.
     * @param {object} settings Face deflection and minimum size.
     * @returns {number[][]} Interior range nodes in generation order.
     */
    static #collectSurfaceNodes(surface, domainLoop, settings) {
        const options = { preservePrecision: true }
        const uParams = BsplineGridControls.buildComplexBsplineRangeParams(surface, domainLoop, settings, 0, options)
        const vParams = BsplineGridControls.buildComplexBsplineRangeParams(surface, domainLoop, settings, 1, options)
        const uFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 1, vParams, uParams, settings, {
            ...options,
            skipBoundaryFixedParams: true
        })
        const vFilter = BsplineGridFilter.runTrimmedBsplineAnalyticalFilter(surface, 0, uParams, vParams, settings, {
            ...options,
            skipBoundaryFixedParams: false
        })
        const retainedU = BsplineGridFilter.filterTrimmedBsplineControlParams(
            uParams,
            BsplineGridFilter.subtractParameterKeySets(uFilter.paramsToRemove, uFilter.controlParamsForbiddenToRemove, vFilter.fixedParamsForbiddenToRemove),
            options
        )
        const retainedV = BsplineGridFilter.filterTrimmedBsplineControlParams(
            vParams,
            BsplineGridFilter.subtractParameterKeySets(vFilter.paramsToRemove, vFilter.controlParamsForbiddenToRemove, uFilter.fixedParamsForbiddenToRemove),
            options
        )
        const nodes = []
        for (const u of retainedU) {
            for (const v of retainedV) {
                if (u > surface.uDomain[0] && u < surface.uDomain[1] && v > surface.vDomain[0] && v < surface.vDomain[1]) {
                    nodes.push([u, v])
                }
            }
        }
        return nodes
    }
}
