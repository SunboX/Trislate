import { StepMeshingScope } from '../../brep/transfer/step-meshing-scope.mjs'
import { CachedSurfaceEvaluation } from '../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { AnalyticGeometry } from '../../brep/surfaces/analytic/core.mjs'
import { BsplineIsoProjection } from '../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { BsplineCurve } from '../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflection } from './bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from './sampling/edge-settings.mjs'
import { WorkingPoint, WorkingUv } from './geometry/working-point.mjs'
import { BsplineGridControls, BsplineGridFilter } from './bspline/grids/trimmed-grid-controls.mjs'
import { DelaunayTriangles } from './bspline/polygons/triangle-cleanup.mjs'
import { PlanarGeometry } from './planar/geometry-utils.mjs'
import { collectTriangulationNodes, createMeshClassifier } from './triangulation/frontier.mjs'
import { isBsplineSurfaceAxisClosed } from '../../brep/surfaces/bspline/surface-domain.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { evaluateBsplineSurfaceDirectPoint } from '../../brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from './bspline/refinement/refinement-control-loop.mjs'
import { ExtrusionParameterTransfer } from '../../brep/surfaces/analytic/adaptors/swept-surfaces.mjs'
import { WorkingExtrusionGeometry, collectLinearExtrusionSurfaceNodes } from './extrusion/working-geometry.mjs'
import { Hyperbola, Parabola } from '../../brep/surfaces/analytic/conics.mjs'
import { Trigonometry } from '../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ExtrusionPolygonBoundary } from './extrusion/boundaries/complex-polygon.mjs'
import { BsplineRangeScale } from './bspline/refinement/range-scale.mjs'
import { CurveGeometry } from '../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from './bands/circular-rail-parameters.mjs'
import { allocateSurfaceFrontier } from './triangulation/mutable-triangle-edge-index.mjs'
import { StructuredBsplinePolygon } from './bspline/polygons/sample.mjs'
import { ConeRange } from './bands/conical/cone-range.mjs'
import { ConicalApexFrontier } from './bands/conical/trim-frontier.mjs'
import { createConicalNodeRegistry } from './cone/seam-insertion.mjs'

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

/** Samples linear extrusion faces and boundaries found in STEP geometric sets. */
class GeometricSetExtrusionFace {
    /**
     * Meshes a finite extrusion through boundary construction natural edges, the extrusion range splitter and control replay.
     * The natural boundary and the deflection controller use the same physical extrusion range as the bounding box.
     *
     * @param {object} face Standalone geometric-set face.
     * @param {object} surface Finite source-unit extrusion descriptor.
     * @param {object} settings Source-unit meshing settings.
     * @returns {object} Source-unit triangulation.
     */
    static sampleFace(face, surface, settings) {
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const workingSurface = WorkingExtrusionGeometry.buildWorkingExtrusionSurface(surface, scale)
        const linearDeflection =
            Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
                ? Number(settings.workingLinearDeflection)
                : settings.linearDeflection * scale
        const minimumCurveLength =
            Number(settings?.workingMinimumCurveLengthSource) === Number(settings?.minimumCurveLength)
                ? settings.workingMinimumCurveLength
                : (Number(settings?.minimumCurveLength) || settings.linearDeflection * 0.1) * scale
        const transform = settings?.workingSurfaceTransform ?? settings?.supportTransform
        const transformScale = settings?.workingSurfaceTransform ? 1 : scale
        const workingTransform = Array.isArray(transform)
            ? transform.map((row, index) => row.map((value, column) => (index < 3 && column === 3 ? value * transformScale : value)))
            : null
        const workingSettings = {
            ...settings,
            lengthUnitScale: 1,
            linearDeflection,
            workingDeflectionSource: linearDeflection,
            workingLinearDeflection: linearDeflection,
            minimumCurveLength,
            workingMinimumCurveLength: minimumCurveLength,
            workingMinimumCurveLengthSource: minimumCurveLength,
            supportTransform: workingTransform,
            workingSurfaceTransform: workingTransform
        }
        const boundary = GeometricSetExtrusionFace.#buildBoundary(workingSurface, workingSettings)
        if (!boundary) {
            return PlanarGeometry.createEmptySample()
        }
        const { uParams, vParams } = ExtrusionPolygonBoundary.resolveParamSets(workingSurface, face, workingSettings, boundary.domainLoop)
        const seeds = collectLinearExtrusionSurfaceNodes(workingSurface, uParams, vParams, workingSettings)
        const { classifierUvs, rangeScale } = boundary
        const classify = createMeshClassifier([classifierUvs], rangeScale.computedTolerances, rangeScale.rangeU, rangeScale.rangeV)
        const triangulation = refineConstrainedBsplinePolygonInteriorUvsByDeflection(
            workingSurface,
            boundary.samples.map((sample) => sample.uv),
            seeds,
            workingSettings,
            {
                targetInteriorCount: Infinity,
                allowPartial: true,
                triangulationMode: 'bowyer_watson',
                constraintMode: 'replay',
                constraintEdges: boundary.constraintEdges,
                constraintBoundaryEdges: boundary.constraintEdges,
                domainBoundaryUvs: classifierUvs,
                /**
                 * Computes domain contains UV for extrusion faces.
                 * @param {unknown} uv Point in the support surface’s UV parameter space.
                 * @returns {boolean} Whether the operation succeeds.
                 */
                domainContainsUv: (uv) => classify(uv) === 0,
                rangeScale,
                registerNodeIndex: boundary.registerNodeIndex,
                boundaryInsertionOrder: 'sum',
                preControlCandidateOrdering: 'sum',
                initialPreControlReplayFrontierAdjust: true,
                finalizePreControlReplayFrontierAdjust: true,
                controlReplayFrontierAdjust: true,
                preControlCleanupAtEnd: false,
                controlCleanupAtEnd: false,
                preserveReplayTriangleOrder: true,
                controlCandidateOrdering: 'source',
                controlInsertionOrder: 'sum',
                persistProcessedEdgesAcrossIterations: true,
                boundaryNodePositions: boundary.samples.map((sample) => sample.position),
                collectDiagnostics: Boolean(settings?.debugGeometricSetReplay),
                ...(settings?.debugGeometricSetReplay ? { debugPreControlSnapshots: true, debugControlReplayOutcomes: true } : {})
            }
        )
        if (settings?.debugGeometricSetReplay) {
            StepMeshingScope.exposeGeometry()
            globalThis.__geometricSetReplay = { boundary, uParams, vParams, seeds, triangulation, workingSurface, workingSettings }
        }
        if (!triangulation) {
            return PlanarGeometry.createEmptySample()
        }
        const committedNodes = collectTriangulationNodes(
            triangulation.indices,
            boundary.samples.map((_, index) => index)
        )
        const committedTriangulation = {
            ...triangulation,
            positions: committedNodes.sourceIndices.map((index) => triangulation.positions[index]),
            nodeEvaluationUvs: committedNodes.sourceIndices.map(
                (index) => triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index]
            ),
            indices: committedNodes.indices
        }
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(workingSurface, face.sameSense, boundary.samples, committedTriangulation, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        // Mesh generation stores transferred 3D curve points before any document-unit
        // conversion. Retain registration coordinates through the final export;
        // dividing and multiplying them back changes otherwise exact binary64 XYZ.
        sample.workingUnitPositions = committedTriangulation.positions.map(
            (uv, index) =>
                boundary.samples[index]?.position ??
                AnalyticGeometry.evaluateSurface(workingSurface, committedTriangulation.nodeEvaluationUvs?.[index] ?? uv).position
        )
        sample.positions = sample.positions.map((point) => point.map((value) => value / scale))
        return sample
    }

    /**
     * Creates natural iso edges in boundary construction wire order, retaining node allocation and exact linear pcurves.
     *
     * @param {object} surface Working-coordinate extrusion.
     * @param {object} settings Working-coordinate mesh settings.
     * @returns {object|null} Boundary node pool, constraint links and oriented classifier.
     */
    static #buildBoundary(surface, settings) {
        if (!['line', 'circle', 'ellipse', 'hyperbola', 'parabola', 'bspline_curve'].includes(surface.basisCurve?.type)) {
            return null
        }
        const uShift = ExtrusionParameterTransfer.naturalExtrusionPcurveUShift(surface)
        const samplesByUv = new Map()
        const chains = []
        const edgeParameters = []
        // Face construction: Umin reversed, Vmin forward, Umax forward, Vmax reversed.
        for (const [fixedAxis, end, reversed] of [
            [0, 0, true],
            [1, 0, false],
            [0, 1, false],
            [1, 1, true]
        ]) {
            const fixedValue = (fixedAxis === 0 ? surface.uDomain : surface.vDomain)[end]
            const domain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
            /**
             * Evaluates the healed linear pcurve in its stored periodic branch.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            const evaluateUv = (parameter) => {
                const u = fixedAxis === 0 ? fixedValue : parameter
                return [uShift ? u + uShift : u, fixedAxis === 0 ? parameter : fixedValue]
            }
            const curve = fixedAxis === 1 ? GeometricSetExtrusionFace.#translateExtrusionBasisCurve(surface.basisCurve, surface.extrusionVector, fixedValue) : null
            const parameters = curve
                ? TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                      GeometricSetExtrusionFace.#sampleNaturalExtrusionCurveParameters(curve, domain, settings),
                      curve,
                      surface,
                      settings,
                      { evaluation: { evaluateUv } }
                  )
                : domain.slice()
            const edgeSamples = parameters.map((parameter) => {
                const uv = evaluateUv(parameter)
                const key = uv.join(',')
                if (!samplesByUv.has(key)) {
                    // Topology repair moves the pcurve while the original edge and its vertices retain their 3D curve parameters.
                    const spatialU = fixedAxis === 0 ? fixedValue : parameter
                    let position
                    if (surface.basisCurve.type === 'bspline_curve' && (parameter === domain[0] || parameter === domain[1])) {
                        // Face construction constructs the corner vertices from the raw surface's Value(U,V).
                        const point = BsplineCurve.evaluateParametricPosition(surface.basisCurve, spatialU, { clampParameter: false })
                        position = point.map((coordinate, axis) => coordinate + uv[1] * surface.extrusionVector[axis])
                    } else {
                        position = curve ? CurveGeometry.evaluatePoint(curve, parameter) : AnalyticGeometry.evaluateSurface(surface, [spatialU, uv[1]]).position
                    }
                    samplesByUv.set(key, { uv, position })
                }
                return samplesByUv.get(key)
            })
            edgeParameters.push(parameters)
            chains.push({ samples: edgeSamples, reversed })
        }
        // Node insertion measures the oriented classifier before mesh generation
        // registers physical pcurves. Both range seeds and control nodes reuse that mesh vertex index.
        const domainLoop = chains.flatMap(({ samples, reversed }) => (reversed ? samples.slice(1).reverse() : samples.slice(0, -1)))
        const classifierUvs = domainLoop.map((sample) => sample.uv)
        const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(surface, classifierUvs, settings)
        if (!rangeScale || !(rangeScale.gridLengthU > 1e-9 && rangeScale.gridLengthV > 1e-9)) {
            return null
        }
        const frontier = allocateSurfaceFrontier(chains, {
            ...rangeScale,
            deltaU: rangeScale.gridStepU,
            deltaV: rangeScale.gridStepV,
            toleranceU: rangeScale.computedTolerances[0],
            toleranceV: rangeScale.computedTolerances[1]
        })
        return {
            samples: frontier.samples,
            constraintEdges: frontier.links,
            registerNodeIndex: frontier.registerNodeIndex,
            domainLoop,
            classifierUvs,
            rangeScale,
            edgeParameters
        }
    }

    /**
     * Implements constant-V section of the extrusion, which translates a copy of the basis curve.
     *
     * @param {object} curve Basis curve in working coordinates.
     * @param {number[]} direction Unit extrusion direction.
     * @param {number} parameter Fixed extrusion coordinate.
     * @returns {object} Translated iso curve.
     */
    static #translateExtrusionBasisCurve(curve, direction, parameter) {
        /**
         * Translates a curve point without changing its parameterization.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number[]} Value produced by the current operation.
         */
        const translate = (point) => point.map((value, axis) => value + parameter * direction[axis])
        return {
            ...curve,
            ...(curve.controlPoints ? { controlPoints: curve.controlPoints.map(translate) } : {}),
            ...(curve.origin ? { origin: translate(curve.origin) } : {})
        }
    }

    /**
     * Samples a natural curve with the adaptor-specific curve sampling tangential-deflection algorithm.
     *
     * @param {object} curve Working-coordinate iso curve.
     * @param {number[]} domain Increasing finite parameter domain.
     * @param {object} settings Working-coordinate edge deflection settings.
     * @returns {number[]} Increasing retained parameters including both endpoints.
     */
    static #sampleNaturalExtrusionCurveParameters(curve, domain, settings) {
        if (curve.type === 'line' || (curve.type === 'bspline_curve' && curve.controlPoints.length === 2)) {
            return domain.slice()
        }
        if (curve.type === 'circle') {
            const step = CircularRailSampling.resolveArcAngularStep(curve.radius, {
                ...settings,
                linearDeflection: settings.linearDeflection * 0.5,
                angularDeflection: settings.angularDeflection * 0.5
            })
            // Curve tessellator gives every conic at least four points.
            const count = Math.max(3, Math.min(Math.ceil((domain[1] - domain[0]) / step), 1e6))
            const increment = (domain[1] - domain[0]) / count
            const parameters = []
            let parameter = domain[0]
            for (let index = 0; index < count; index += 1) {
                parameters.push(parameter)
                parameter += increment
            }
            parameters.push(domain[1])
            return parameters
        }
        const evaluation =
            curve.type === 'bspline_curve'
                ? undefined
                : {
                      /**
                       * Evaluates point.
                       * @param {number} parameter Parameter on the input curve, in its own parameterization.
                       * @returns {number[]} XYZ position at the requested parameter.
                       */
                      evaluatePoint: (parameter) => CurveGeometry.evaluatePoint(curve, parameter),
                      /**
                       * Evaluates derivative state.
                       * @param {number} parameter Parameter on the input curve, in its own parameterization.
                       * @returns {unknown} Value produced by the current derivative state.
                       */
                      evaluateDerivativeState: (parameter) => GeometricSetExtrusionFace.#evaluateNaturalConicDerivativeState(curve, parameter)
                  }
        const minimumPointCount = curve.type === 'bspline_curve' ? 2 : 4
        return TangentialDeflection.resolveBsplineParameters(curve, domain[0], domain[1], settings, { minimumPointCount, evaluation })
    }

    /**
     * Evaluates conic derivatives analytically for the tangential-deflection curve adaptor.
     *
     * @param {object} curve Ellipse, hyperbola or parabola descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {object} Point and first two derivatives.
     */
    static #evaluateNaturalConicDerivativeState(curve, parameter) {
        if (curve.type === 'hyperbola') {
            return Hyperbola.derivatives(curve, parameter)
        }
        if (curve.type === 'parabola') {
            return Parabola.derivatives(curve, parameter)
        }
        const cosine = Trigonometry.cos(parameter)
        const sine = Trigonometry.sin(parameter)
        return {
            point: CurveGeometry.evaluatePoint(curve, parameter),
            tangent: CurveGeometry.evaluateTangent(curve, parameter),
            secondDerivative: curve.xAxis.map(
                (value, axis) => -cosine * curve.majorRadius * value - sine * curve.minorRadius * curve.yAxis[axis]
            )
        }
    }
}

/**
 * Samples a finite plane through face construction's natural iso edges.
 * Edges are created at Umin, Vmin, Umax, Vmax and registered in increasing
 * curve parameter order; occurrence orientation affects their directed links.
 * @param {object} face Natural planar face.
 * @param {object} surface Plane with finite U/V domains.
 * @param {object} settings Working length conversion.
 * @returns {object} Triangulated planar frontier.
 */
function sampleGeometricSetPlanarFace(face, surface, settings) {
    const domains = [surface.uDomain, surface.vDomain]
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale) }
    const samples = []
    const identities = new Map()
    const constraints = []
    for (let end = 0; end < 2; end += 1) {
        for (let fixedAxis = 0; fixedAxis < 2; fixedAxis += 1) {
            const edge = domains[1 - fixedAxis].map((parameter) => {
                const uv = []
                uv[fixedAxis] = domains[fixedAxis][end]
                uv[1 - fixedAxis] = parameter
                const key = uv.join(',')
                if (!identities.has(key)) {
                    const working = AnalyticGeometry.evaluateSurface(
                        workingSurface,
                        uv.map((value) => value * scale)
                    ).position
                    identities.set(key, samples.length)
                    samples.push({
                        uv,
                        position: WorkingPoint.retain(
                            working.map((value) => value / scale),
                            working,
                            scale
                        )
                    })
                }
                return identities.get(key)
            })
            constraints.push(fixedAxis === end ? edge.toReversed() : edge)
        }
    }
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
        samples.map((sample) => sample.uv),
        [],
        {
            constraintMode: 'replay',
            retainReplayState: false,
            boundaryInsertionOrder: 'sum',
            constraintEdges: constraints,
            constraintBoundaryEdges: constraints,
            applyReplayFrontierAdjust: true,
            preserveReplayTriangleOrder: true
        }
    )
    return DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, samples, triangulation, null, {
        triangleOrientation: 'parametric-winding'
    })
}

/**
 * Meshes a finite cone through face construction's four natural iso edges.
 * The preprocessor amplifies shared seam generators with conical subdivision
 * V steps before registering both pcurves; circular 3D curve edges retain their own
 * tangential-deflection samples. Interior allocation uses the cone's surface grid.
 * @param {object} face Natural finite face.
 * @param {object} surface Source-unit cone with axial V bounds.
 * @param {object} settings Transfer and meshing settings.
 * @returns {object} Source-unit triangulation with retained working positions.
 */
function sampleGeometricSetConicalFace(face, surface, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    const cosine = Trigonometry.cos(surface.semiAngle)
    const sine = Trigonometry.sin(surface.semiAngle)
    const working = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const rangeU = surface.uDomain
    const rangeV = surface.vDomain.map((value) => value * scale / cosine)
    const options = ConicalApexFrontier.resolveWorkingSettings(settings, scale)
    const steps = ConeRange.splitSteps(working, options, rangeU, rangeV)
    if (!steps) {
        return PlanarGeometry.createEmptySample()
    }
    const registry = createConicalNodeRegistry(working, [
        WorkingUv.create(rangeU[0], rangeV[0] * cosine, rangeU[0], rangeV[0], 1, 1 / cosine),
        WorkingUv.create(rangeU[1], rangeV[1] * cosine, rangeU[1], rangeV[1], 1, 1 / cosine)
    ], options)
    if (!registry) {
        return PlanarGeometry.createEmptySample()
    }
    const samples = []
    const constraints = []
    const seamParameters = [rangeV[0]]
    const closedU = Math.abs(rangeU[1] - rangeU[0] - Math.PI * 2) <= 1e-9
    if (closedU) {
        for (let index = 1; rangeV[0] + index * steps.dv < rangeV[1] - 1e-9; index += 1) {
            seamParameters.push(rangeV[0] + index * steps.dv)
        }
    }
    seamParameters.push(rangeV[1])
    const seams = rangeU.map((u) => seamParameters.map((v) => {
        const pointU = closedU ? rangeU[0] : u
        const origin = ConeRange.evaluatePoint(working, [pointU, 0])
        const rawDirection = working.xAxis.map((value, axis) =>
            sine * Trigonometry.cos(pointU) * value + sine * Trigonometry.sin(pointU) * working.yAxis[axis] + cosine * working.zAxis[axis])
        const magnitude = Math.sqrt(rawDirection[0] ** 2 + rawDirection[1] ** 2 + rawDirection[2] ** 2)
        const direction = rawDirection.map((value) => value / magnitude)
        return { uv: [u, v], position: origin.map((value, axis) => value + v * direction[axis]) }
    }))
    // Mesh generation allocates both occurrences of one seam before the next edge.
    const seamIndices = [seams[0].map(register), closedU ? seams[1].map(register) : null]
    appendLinks(seamIndices[0], false)
    for (let end = 0; end < 2; end += 1) {
        const v = rangeV[end]
        const signedRadius = working.radius + v * sine
        const circle = {
            ...working,
            type: 'circle',
            origin: working.origin.map((value, axis) => value + v * cosine * working.zAxis[axis]),
            radius: Math.abs(signedRadius),
            xAxis: signedRadius < 0 ? working.xAxis.map((value) => -value) : working.xAxis,
            yAxis: signedRadius < 0 ? working.yAxis.map((value) => -value) : working.yAxis
        }
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, rangeU[1] - rangeU[0], options)
        const step = (rangeU[1] - rangeU[0]) / count
        let u = rangeU[0]
        const indices = []
        for (let index = 0; index <= count; index += 1, u += step) {
            const parameter = index === count ? rangeU[1] : u
            const position = index === 0 ? seams[0][end ? seams[0].length - 1 : 0].position :
                index === count ? seams[1][end ? seams[1].length - 1 : 0].position : AnalyticGeometry.evaluateCirclePoint(circle, parameter)
            indices.push(register({ uv: [parameter, v], position }))
        }
        appendLinks(indices, end === 0)
        if (end === 0) {
            seamIndices[1] ??= seams[1].map(register)
            appendLinks(seamIndices[1], true)
        }
    }
    const interior = []
    for (let v = rangeV[0] + steps.dv; v < rangeV[1] - steps.dv * 0.5; v += steps.dv) {
        for (let u = rangeU[0] + steps.du; u < rangeU[1] - steps.du * 0.5; u += steps.du) {
            interior.push([u, v])
        }
    }
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(samples.map((sample) => sample.uv), interior, {
        constraintMode: 'replay', retainReplayState: false, constraintEdges: constraints, constraintBoundaryEdges: constraints,
        boundaryInsertionOrder: 'sum', interiorInsertionOrder: 'sum', preserveReplayTriangleOrder: true,
        geometryScale: ConeRange.geometryScale(working, rangeU, rangeV, options)
    })
    const workingUnitPositions = triangulation.positions.map((uv, index) => samples[index]?.position ?? ConeRange.evaluatePoint(working, uv))
    const normals = triangulation.positions.map(([u, v]) => {
        const sign = (working.radius + v * sine < 0 ? -1 : 1) * (face.sameSense === false ? -1 : 1)
        return working.xAxis.map((value, axis) => sign *
            ((value * Trigonometry.cos(u) + working.yAxis[axis] * Trigonometry.sin(u)) * cosine - working.zAxis[axis] * sine))
    })
    const indices = triangulation.indices.slice()
    if (face.sameSense === false) {
        for (let index = 0; index < indices.length; index += 3) {
            [indices[index + 1], indices[index + 2]] = [indices[index + 2], indices[index + 1]]
        }
    }
    return { positions: workingUnitPositions.map((point) => point.map((value) => value / scale)), normals, indices,
        workingUnitPositions, preserveVertices: true, preserveWinding: true }

    /**
     * Registers an iso sample with slant-coordinate endpoint merging.
     * @param {{ uv: unknown[], position: unknown }} sample Input sample supplying `uv`.
     * @returns {number} Value.
     */
    function register(sample) {
        const [u, v] = sample.uv
        const index = registry.register(WorkingUv.create(u, v * cosine, u, v, 1, 1 / cosine))
        if (!samples[index]) {
            samples[index] = sample
        }
        return index
    }

    /**
     * Preserves boundary construction's wire occurrence order when publishing frontier links.
     * @param {number[]} nodes Nodes used by the operation.
     * @param {boolean} forward Whether to use the forward traversal direction.
     * @returns {void} Updates the supplied nodes.
     */
    function appendLinks(nodes, forward) {
        for (let index = 1; index < nodes.length; index += 1) {
            if (nodes[index - 1] !== nodes[index]) {
                constraints.push(forward ? [nodes[index - 1], nodes[index]] : [nodes[index], nodes[index - 1]])
            }
        }
    }
}

/**
 * Samples finite surfaces with natural bounds, including STEP `GEOMETRIC_SET` items.
 *
 * Geometrically bounded surface representations can contain directly-owned surfaces without B-Rep
 * face loops. Those items are already finite when they are B-spline surfaces or rectangular-trimmed
 * extrusion surfaces, so sampling their whole parameter domain restores the renderable geometry.
 *
 * @param {object} face Geometric-set or healed natural-boundary face descriptor.
 * @param {object|null} surface Described surface.
 * @param {{linearDeflection?: number, angularDeflection?: number}} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
 */
export function sampleGeometricSetSurfaceFace(face, surface, settings) {
    if (
        (face?.sourceKind !== 'geometric_set_surface' && face?.computedNaturalBoundary !== true) ||
        !isSupportedGeometricSetSurface(surface)
    ) {
        return PlanarGeometry.createEmptySample()
    }

    if (surface.type === 'bspline_surface') {
        return GeometricSetBsplineFace.sampleFace(face, surface, settings)
    }
    if (surface.type === 'plane') {
        return sampleGeometricSetPlanarFace(face, surface, settings)
    }
    if (surface.type === 'cone') {
        return sampleGeometricSetConicalFace(face, surface, settings)
    }

    return GeometricSetExtrusionFace.sampleFace(face, surface, settings)
}

/**
 * Reports whether one standalone geometric-set surface has a finite rectangle domain.
 *
 * @param {object|null} surface Surface descriptor.
 * @returns {boolean} Whether the surface can be sampled directly.
 * @private
 */
function isSupportedGeometricSetSurface(surface) {
    if (!hasFiniteDomain(surface?.uDomain) || !hasFiniteDomain(surface?.vDomain)) {
        return false
    }

    return ['bspline_surface', 'linear_extrusion', 'plane', 'cone'].includes(surface.type)
}

/**
 * Reports whether one parameter interval is finite and non-empty.
 *
 * @param {number[]|undefined} domain Surface parameter domain.
 * @returns {boolean} Whether the domain can be sampled.
 * @private
 */
function hasFiniteDomain(domain) {
    return Array.isArray(domain) && domain.length >= 2 && Number.isFinite(domain[0]) && Number.isFinite(domain[1]) && domain[1] > domain[0]
}
