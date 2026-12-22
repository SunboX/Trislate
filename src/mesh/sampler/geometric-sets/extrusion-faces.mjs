import { StepMeshingScope } from '../../../brep/transfer/private-step-meshing-scope.mjs'
import { ExtrusionParameterTransfer } from '../../../brep/surfaces/analytic/adaptors/linear-extrusion-units.mjs'
import { WorkingExtrusionGeometry } from '../extrusion/working-geometry.mjs'
import { Hyperbola } from '../../../brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../../brep/surfaces/analytic/conics/parabola.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { ExtrusionPolygonBoundary } from '../extrusion/boundaries/complex-polygon/complex-polygon-boundary.mjs'
import { BsplineRangeScale } from '../bspline/refinement/range-scale.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { collectTriangulationNodes } from '../triangulation/triangulation-commit.mjs'
import { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from '../bspline/refinement/index.mjs'
import { collectLinearExtrusionSurfaceNodes } from '../extrusion/parameter-range.mjs'
import { allocateSurfaceFrontier } from '../triangulation/surface-frontier-allocation.mjs'
import { createMeshClassifier } from '../triangulation/mesh-classifier.mjs'

/** Samples linear extrusion faces and boundaries found in STEP geometric sets. */
export class GeometricSetExtrusionFace {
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
