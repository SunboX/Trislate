import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { ClosedCircleEdgeSampling, ClosedCircleBudget, ClosedCircleSurfaceSegments } from '../../geometry/closed-circles.mjs'
import {
    SphericalPoleSeam,
    SphericalSeam,
    resolveSphericalMeridianParameters as resolveSingleCircleSphericalPoleSeamParameters,
    evaluateSphericalMeridianSample as evaluateSingleCircleSphericalBoundarySample,
    approximateSphericalMeridianCurve
} from './boundaries/periodic-seams.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { CircleSampleParameters } from '../../sampling/edge-sample-parameters.mjs'
import { SphericalCircleProjection } from './boundaries/circle-transfer.mjs'
import { CircularOwnerSplits } from '../../pcurves/owner-pcurves.mjs'
import { SphericalProjectionContext } from './boundaries/projection-context.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { SphericalTriangles } from './triangles.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

/** Builds spherical cap sample rows and connects them in generated mesh order. */
class SphericalCapGeometry {
    /**
     * Emits temporary opt-in diagnostics while the classifier path is being verified.
     *
     * @param {object} face Face descriptor.
     * @param {string} stage Classifier stage.
     * @param {object} payload Diagnostic payload.
     * @returns {void}
     * @internal
     */
    static debugSingleCircleSphericalClassifier(face, stage, payload) {
        if (typeof process === 'undefined' || process?.env?.DEBUG_SINGLE_CIRCLE_SPHERE !== '1') {
            return
        }
        const targetFaceId = process?.env?.DEBUG_SINGLE_CIRCLE_SPHERE_FACE_ID
        if (targetFaceId && String(face?.id ?? '') !== targetFaceId) {
            return
        }
        console.error(
            'DEBUG_SINGLE_CIRCLE_SPHERE',
            JSON.stringify({
                faceId: face?.id ?? null,
                stage,
                ...payload
            })
        )
    }

    /**
     * Resolves the single full circular edge of a spherical cap.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Surface descriptor.
     * @returns {object|null} Circular cap edge.
     * @internal
     */
    static resolveSingleFullCircleEdge(face, surface) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return null
        }

        const edges = face.bounds[0]?.edges ?? []
        if (edges.length !== 1 || edges[0]?.curveType !== 'CIRCLE' || !PlanarGeometry.pointsEqual(edges[0].start, edges[0].end)) {
            return null
        }

        const circle = AnalyticGeometry.describeCurve(edges[0].curve)
        if (circle?.type !== 'circle' || circle.radius <= 0 || circle.radius >= surface.radius * (1 - 1e-7)) {
            return null
        }

        return edges[0]
    }

    /**
     * Selects the cap side from the face and edge senses.
     *
     * @param {object} face Face descriptor.
     * @param {object} edge Circular cap edge.
     * @param {object} circle Circle descriptor.
     * @returns {number[]} Unit vector from sphere center toward the cap pole.
     * @internal
     */
    static resolveDirection(face, edge, circle) {
        const sameFaceSense = face?.sameSense !== false
        const sameEdgeSense = edge?.sameSense !== false
        return sameFaceSense === sameEdgeSense ? circle.zAxis.slice() : circle.zAxis.map((value) => -value)
    }
}

/** Samples spherical caps bounded by one closed circle. */
export class SphericalCaps {
    /**
     * Samples a spherical face bounded by one closed circle.
     *
     * The circle keeps one physical edge unless the selected seam or a pole cuts it. The classifier
     * applies the first case and the seam sampler the second. An empty sample leaves the projected
     * wire to the general spherical trim sampler.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sample or an empty sample.
     */
    static sampleSingleCircleCap(face, surface, settings) {
        if (surface?.type !== 'sphere' || face?.bounds?.length !== 1 || face.bounds[0].edges.length !== 1) {
            return PlanarGeometry.createEmptySample()
        }
        const edge = SphericalCapGeometry.resolveSingleFullCircleEdge(face, surface)
        if (edge) {
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            const classifierSample = SphericalCaps.#sampleSingleCircleSphericalClassifierPatch(face, surface, edge, circle, settings)
            if (classifierSample.indices.length > 0) {
                return classifierSample
            }
        }
        // Wire repair and shell assembly cut a closed circle at the seam or pole. That replay owns the
        // physical edges shared with neighboring faces, so it runs before the uncut wire is projected.
        return SphericalSeam.sampleSeamPatch(face, surface, settings)
    }

    /**
     * Samples a one-circle spherical cap through the periodic UV classifier.
     *
     * A spatial circle on a sphere is generally not a latitude in the sphere's own parameter system.
     * The mesher keeps the generated cubic pcurve, opens its periodic endpoint through the selected pole,
     * inserts the shifted sphere-range lattice, and constrained-Delaunay triangulates that UV region.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {object} edge Closed circular edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered sample or an empty sample.
     * @private
     */
    static #sampleSingleCircleSphericalClassifierPatch(face, surface, edge, circle, settings) {
        const pcurve = SphericalCaps.#buildSingleCircleSphericalProjectedPcurve(surface, edge, circle, settings)
        if (!pcurve) {
            SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'missing-pcurve', { settings })
            return PlanarGeometry.createEmptySample()
        }

        const domain = [pcurve.parameters[0], pcurve.parameters.at(-1)]
        const reverseWire = (edge.curveMatchesEdgeOrientation === false) !== (face.sameSense === false)
        const endingParameter = reverseWire ? domain[0] : domain[1]
        const seam = SphericalPoleSeam.resolvePoleSeamAnchor(pcurve.evaluateBoundaryUv.evaluateRaw(endingParameter)[0])
        if (CylinderSplineCuts.resolvePeriodicPcurveCutParameters(pcurve.debugBoundaryPcurve, domain, seam).length > 0) {
            // Shell assembly splits a circular edge that crosses the selected pole seam.
            // Reuse the physical replacement-edge replay used by multi-edge sphere wires;
            // each arc must be tessellated independently before allocating both meridians.
            return SphericalSeam.sampleSeamPatch(face, surface, settings)
        }

        const parameters = SphericalCaps.#resolveSingleCircleSphericalBoundaryParameters(face, surface, edge, circle, pcurve, settings)
        if (parameters.length < 4) {
            SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'missing-parameters', { parameterCount: parameters.length, settings })
            return PlanarGeometry.createEmptySample()
        }

        const boundaryLoop = SphericalCaps.#buildSingleCircleSphericalClassifierBoundary(face, surface, edge, circle, pcurve, parameters, settings)
        if (boundaryLoop.length < 4) {
            SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'missing-boundary', { parameterCount: parameters.length, settings })
            return PlanarGeometry.createEmptySample()
        }

        const boundaryUvs = boundaryLoop.map((sample) => sample.uv)
        const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings)
        if (!interiorUvs) {
            SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'invalid-range', { boundaryCount: boundaryLoop.length, settings })
            return PlanarGeometry.createEmptySample()
        }

        // Initial Delaunay triangulation triangulates the frontier before inserting surface nodes.
        // An empty sphere range grid still keeps the distinct seam and pole nodes of that frontier.
        const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, boundaryUvs, settings)
        const physicalBoundary = boundaryLoop.retainedPhysicalBoundary ?? boundaryLoop
        const physicalUvs = physicalBoundary.map((sample) => sample.uv)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(physicalUvs, interiorUvs, {
            constraintMode: 'replay',
            retainReplayState: false,
            constraintEdges: boundaryLoop.computedConstraintEdges,
            constraintBoundaryEdges: boundaryLoop.computedConstraintEdges,
            boundaryInsertionOrder: 'sum',
            interiorInsertionOrder: 'sum',
            geometryScale
        })
        if (triangulation.indices.length === 0) {
            SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'interior-triangulation-failed', {
                boundaryCount: boundaryLoop.length,
                interiorCount: interiorUvs.length,
                positionCount: triangulation.positions.length,
                triangleCount: triangulation.indices.length / 3,
                boundaryParameters: parameters,
                splitSourceParameters: pcurve.parameters,
                splitSourceUvs: pcurve.parameters.map((parameter) => pcurve.evaluateBoundaryUv(parameter)),
                classifierSourceUvs: boundaryUvs,
                boundaryPcurve: pcurve.debugBoundaryPcurve,
                boundaryUvs,
                interiorUvs,
                geometryScale,
                settings
            })
            return PlanarGeometry.createEmptySample()
        }

        SphericalCapGeometry.debugSingleCircleSphericalClassifier(face, 'success', {
            boundaryCount: boundaryLoop.length,
            rangeInteriorCount: interiorUvs.length,
            classifierInteriorCount: interiorUvs.length,
            interiorCount: interiorUvs.length,
            positionCount: triangulation.positions.length,
            triangleCount: triangulation.indices.length / 3,
            boundaryParameters: parameters,
            boundaryPcurve: pcurve.debugBoundaryPcurve,
            boundaryPositions: boundaryLoop.map((sample) => sample.position),
            boundaryUvs,
            physicalBoundaryUvs: physicalUvs,
            constraintEdges: boundaryLoop.computedConstraintEdges,
            interiorUvs,
            triangulation,
            edgeStart: edge.start,
            surface,
            settings
        })

        const retained = SphericalTriangles.collectReplayNodes(triangulation, physicalBoundary.length)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        // Face mesh attachment evaluates the transferred sphere before storing its nodes. A
        // document-space point evaluation followed by scaling changes indexed triangulation normals.
        const workingUnitPositions = retained.positions.map((uv, index) =>
            physicalBoundary[index]
                ? (WorkingPoint.read(physicalBoundary[index].position, scale) ??
                  physicalBoundary[index].position.map((value) => value * scale))
                : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs?.[index] ?? uv).position
        )
        return {
            ...DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, physicalBoundary, retained, null, {
                triangleOrientation: 'parametric-winding',
                preserveVertices: true
            }),
            workingUnitPositions,
            retainedBoundaryVertexCount: physicalBoundary.length
        }
    }

    /**
     * Retains the generated sphere pcurve and the original circular discretization.
     *
     * The shared projector preserves pcurve construction's endpoint, periodic normalization and cubic
     * interpolation stages. The original curve sampling parameter count is retained separately because later
     * owners inspect that prefix of the evolving physical edge discretization.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {object} edge Closed circular edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{parameters: number[], debugBoundaryPcurve: object, evaluateBoundaryUv: (parameter: number) => number[]}|null}
     * Transferred split and stored boundary pcurves, or `null`.
     * @private
     */
    static #buildSingleCircleSphericalProjectedPcurve(surface, edge, circle, settings) {
        const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const startParameter = Math.min(range.startParameter, range.endParameter)
        const endParameter = Math.max(range.startParameter, range.endParameter)
        const evaluateBoundaryUv = SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, surface, startParameter, endParameter, settings)
        if (!evaluateBoundaryUv) {
            return null
        }
        const chain = [startParameter, endParameter].map((parameter) => ({
            parameter,
            position: AnalyticGeometry.evaluateCirclePoint(circle, parameter),
            uv: evaluateBoundaryUv(parameter),
            projectedUvEvaluator: evaluateBoundaryUv
        }))
        if (edge.curveMatchesEdgeOrientation === false) {
            chain.reverse()
        }
        // Periodic wire shift correction also visits a one-edge wire. Its join translation and
        // subsequent centering transform the stored coefficients even when the net shift is zero.
        SphericalProjectionContext.alignSphericalPcurveWire([chain], surface, settings)
        const segmentCount = ClosedCircleBudget.resolveSegmentCount(circle.radius, settings)
        const parameters = [startParameter]
        const step = (endParameter - startParameter) / segmentCount
        let parameter = startParameter
        // Circular arc sampling accumulates its step, then explicitly
        // appends the last parameter. Multiplying each index changes shared pcurve UV rounding.
        for (let index = 1; index < segmentCount; index += 1) {
            parameter += step
            parameters.push(parameter)
        }
        parameters.push(endParameter)
        const uSweep = evaluateBoundaryUv(endParameter)[0] - evaluateBoundaryUv(startParameter)[0]
        if (Math.abs(Math.abs(uSweep) - Math.PI * 2) > 1e-5) {
            return null
        }

        return { parameters, debugBoundaryPcurve: evaluateBoundaryUv.surfacePcurve, evaluateBoundaryUv }
    }

    /**
     * Resolves the retained source-circle parameter chain used by the spherical classifier boundary.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {object} edge Closed circular edge descriptor.
     * @param {object} circle Analytic circle descriptor.
     * @param {{parameters: number[], evaluateBoundaryUv: (parameter: number) => number[]}} pcurve Transferred sphere pcurve.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {object} face Transferred face or face occurrence being processed.
     * @returns {number[]} Ordered parameters including the repeated full-period endpoint.
     * @private
     */
    static #resolveSingleCircleSphericalBoundaryParameters(face, surface, edge, circle, pcurve, settings) {
        const inheritedSegments = ClosedCircleEdgeSampling.resolveEdgeParameterSegments(edge, circle.radius, settings)
        const inheritedParameters = SphericalCaps.#mergeSingleCircleSphericalRetainedPointParameters(
            SphericalCaps.#mergeSingleCircleSphericalInheritedParameters(pcurve.parameters, inheritedSegments, pcurve.parameters),
            edge,
            circle,
            pcurve.parameters,
            settings
        )
        const inheritedOwnersPrecedeSphere = SphericalCaps.#singleCircleSphericalInheritedOwnersPrecedeFace(face, edge, settings)
        const sphereSourceParameters = inheritedOwnersPrecedeSphere ? inheritedParameters : pcurve.parameters
        const sphereParameters = ClosedCircleSurfaceSegments.splitCurveParametersBySurfaceUvMidpointDeflection(
            sphereSourceParameters,
            pcurve.evaluateBoundaryUv,
            (uv) => AnalyticGeometry.evaluateSurface(surface, uv).position,
            settings.linearDeflection,
            settings.minimumCurveLength,
            pcurve.parameters.length
        )
        if (typeof process !== 'undefined' && process?.env?.DEBUG_SINGLE_CIRCLE_SPHERE === '1') {
            console.error(
                'DEBUG_SINGLE_CIRCLE_SPHERE_SPLITS',
                JSON.stringify({
                    edgeId: edge?.id ?? null,
                    sphereParameters,
                    inheritedParameters: inheritedSegments.map((segment) => segment.start)
                })
            )
        }
        const owners = settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []
        if (owners.some((owner) => owner.surface?.type === 'sphere' && owner.faceId !== face.id)) {
            // Another sphere divides the circle near its own poles. Both faces need all points of the shared polygon.
            const shared = CircularOwnerSplits.refineSharedSphericalCircleParameters(
                edge,
                circle,
                surface,
                settings,
                pcurve.parameters,
                pcurve.evaluateBoundaryUv
            )
            if (shared) {
                return shared
            }
        }
        if (inheritedOwnersPrecedeSphere) {
            return sphereParameters
        }

        return SphericalCaps.#mergeSingleCircleSphericalRetainedPointParameters(
            SphericalCaps.#mergeSingleCircleSphericalInheritedParameters(sphereParameters, inheritedSegments, pcurve.parameters),
            edge,
            circle,
            pcurve.parameters,
            settings
        )
    }

    /**
     * Merges a retained shared-edge polygon into a spherical circle parameter chain.
     *
     * Adjacent direct B-spline owners can add pcurve splits only after occurrence-scoped meshing has
     * been selected. Those nodes are represented by the face-local edge override rather than by the
     * analytic missing-seam segment descriptors, but the mesher feeds both sources into the same sorted
     * topological-edge parameter vector before the spherical pcurve pass.
     *
     * @param {number[]} parameters Existing source-circle parameter chain.
     * @param {object} edge Closed circular edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} sourceParameters Full-period source domain.
     * @param {object} settings Effective face settings.
     * @returns {number[]} Sorted union including retained shared-edge nodes.
     * @private
     */
    static #mergeSingleCircleSphericalRetainedPointParameters(parameters, edge, circle, sourceParameters, settings) {
        const retainedPoints = EdgePointAccess.resolveEdgePointOverride(edge, settings)
        if ((retainedPoints?.length ?? 0) < 3) {
            return parameters
        }

        const domainStart = sourceParameters[0]
        const domainEnd = sourceParameters.at(-1)
        const period = domainEnd - domainStart
        const merged = parameters.slice()
        for (let index = 0; index < retainedPoints.length; index += 1) {
            let parameter =
                CircleSampleParameters.getRetainedParameter(retainedPoints[index], circle) ?? AnalyticGeometry.pointAngleOnCircle(circle, retainedPoints[index])
            while (parameter < domainStart - 1e-12) {
                parameter += period
            }
            while (parameter > domainEnd + 1e-12) {
                parameter -= period
            }
            if (index === retainedPoints.length - 1 && PlanarGeometry.pointsEqual(retainedPoints[index], retainedPoints[0])) {
                parameter = domainEnd
            }
            merged.push(Math.max(domainStart, Math.min(domainEnd, parameter)))
        }

        merged.sort((first, second) => first - second)
        return merged.filter((parameter, index) => index === 0 || Math.abs(parameter - merged[index - 1]) > 1e-12)
    }

    /**
     * Reports whether a non-planar co-owner pcurve is processed before the spherical face.
     *
     * The solver preserves the original node count but rereads the current sorted parameter prefix for every
     * successive pcurve. Face traversal order therefore determines whether inherited splits must be
     * present before the sphere pcurve's midpoint pass.
     *
     * @param {object} face Current spherical face.
     * @param {object} edge Shared closed circular edge.
     * @param {{edgeOwnerSamplingInputs?: Map<number, object[]>}} settings Meshing settings.
     * @returns {boolean} Whether a non-planar owner precedes the spherical face.
     * @private
     */
    static #singleCircleSphericalInheritedOwnersPrecedeFace(face, edge, settings) {
        const owners = settings?.edgeOwnerSamplingInputs?.get(edge?.id) ?? []
        const sphereOwnerIndex = owners.findIndex((owner) => owner?.faceId === face?.id)
        if (sphereOwnerIndex <= 0) {
            return false
        }

        return owners.slice(0, sphereOwnerIndex).some((owner) => owner?.surface?.type && owner.surface.type !== 'plane')
    }

    /**
     * Unions independently generated non-planar owner splits on one closed circular edge.
     *
     * The solver captures the original tessellator node count once, evaluates every owner pcurve against
     * those same intervals, and stores the union of all inserted parameters. The inherited segment
     * chain represents splits contributed by another owner; it must therefore be merged with, rather
     * than used as the input to, the spherical pcurve pass.
     *
     * @param {number[]} sphereParameters Parameters retained by the spherical owner.
     * @param {{start: number, end: number, segmentCount: number}[]} inheritedSegments Retained shared-edge subarcs.
     * @param {number[]} sourceParameters Original full-period parameter chain.
     * @returns {number[]} Sorted full-period union of retained edge parameters.
     * @private
     */
    static #mergeSingleCircleSphericalInheritedParameters(sphereParameters, inheritedSegments, sourceParameters) {
        if ((inheritedSegments?.length ?? 0) === 0) {
            return sphereParameters
        }

        const domainStart = sourceParameters[0]
        const domainEnd = sourceParameters.at(-1)
        const period = domainEnd - domainStart
        const merged = sphereParameters.slice()
        for (const segment of inheritedSegments) {
            const segmentCount = Math.max(1, Number(segment.segmentCount) || 1)
            for (let sampleIndex = 0; sampleIndex <= segmentCount; sampleIndex += 1) {
                let parameter = segment.start + ((segment.end - segment.start) * sampleIndex) / segmentCount
                while (parameter < domainStart - 1e-12) {
                    parameter += period
                }
                while (parameter > domainEnd + 1e-12) {
                    parameter -= period
                }
                if (
                    parameter >= domainStart - 1e-12 &&
                    parameter <= domainEnd + 1e-12 &&
                    !merged.some((candidate) => Math.abs(candidate - parameter) <= 1e-12)
                ) {
                    merged.push(parameter)
                }
            }
        }
        return merged.sort((first, second) => first - second)
    }

    /**
     * Builds the curved pcurve rail plus the artificial two-sided pole seam used by the classifier.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {object} edge Closed circular edge.
     * @param {object} circle Analytic circle descriptor.
     * @param {object} pcurve Generated cubic sphere pcurve.
     * @param {number[]} parameters Retained source-circle parameters.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Opened periodic classifier loop.
     * @private
     */
    static #buildSingleCircleSphericalClassifierBoundary(face, surface, edge, circle, pcurve, parameters, settings) {
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
        const circleSamples = parameters.map((parameter, index) => ({
            position:
                index === 0
                    ? edge.start
                    : index === parameters.length - 1
                      ? edge.end
                      : WorkingPoint.retain(AnalyticGeometry.evaluateCirclePoint(circle, parameter), AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter), scale),
            uv: pcurve.evaluateBoundaryUv(parameter)
        }))
        const firstUv = circleSamples[0]?.uv
        const lastUv = circleSamples.at(-1)?.uv
        if (!firstUv || !lastUv || Math.abs(Math.abs(lastUv[0] - firstUv[0]) - Math.PI * 2) > 1e-5) {
            return []
        }

        const capDirection = SphericalCapGeometry.resolveDirection(face, edge, circle)
        const vertexPoleV = Vector3.dot(capDirection, surface.zAxis) >= 0 ? Math.PI / 2 : -Math.PI / 2
        // Wire assignment to surface patches copies even a complete seam interval before 3D edge curve reconstruction.
        // Its fraction arithmetic can move the upper knot by one ulp; the pole
        // vertex itself was already created at the original surface parameter.
        const lowerV = Math.min(lastUv[1], vertexPoleV)
        const upperV = Math.max(lastUv[1], vertexPoleV)
        const copied = PeriodicReplacementRange.copyEdgeReplacementRange(lowerV, upperV, lowerV, upperV)
        const poleFirst = vertexPoleV < lastUv[1]
        const seamV = copied[poleFirst ? 1 : 0]
        const poleV = copied[poleFirst ? 0 : 1]
        // Evaluate the oriented pcurve at its endpoint, then choose the
        // nearest periodic offset relative to the sphere's lower U bound.
        // Topology repair reads 2D curve point evaluation at the stored endpoint, before the
        // mesher's adaptor/cache evaluation used by the boundary sample UVs.
        const reversed = (edge.curveMatchesEdgeOrientation === false) !== (face.sameSense === false)
        const endParameter = reversed ? parameters[0] : parameters.at(-1)
        const endU = pcurve.evaluateBoundaryUv.evaluateRaw(endParameter)[0]
        const period = Math.PI * 2
        const rangeU = SphericalPoleSeam.resolveWirePoleSeamRange([endU])
        const cutU = rangeU[0]
        const descending = lastUv[0] < firstUv[0]
        const firstSeamU = descending ? cutU : rangeU[1]
        const secondSeamU = descending ? rangeU[1] : cutU
        // Wire assignment to surface patches retains the original support's north/lower or south/upper
        // seam representation when pcurve reassignment moves its first occurrence.
        const supportU = poleV < lastUv[1] ? rangeU[1] : cutU
        const seamParameters = resolveSingleCircleSphericalPoleSeamParameters(surface, seamV, poleV, settings, supportU, [
            firstSeamU,
            secondSeamU
        ])
        if (seamParameters.length < 2) {
            return []
        }
        // The model healer joins the circular mesh endpoints to the generated meridian endpoints;
        // the stored pcurve coefficients retain their independent periodic-transform rounding.
        lastUv[0] = firstSeamU
        firstUv[0] = secondSeamU
        const seamApproximation = approximateSphericalMeridianCurve(surface, seamV, poleV, settings, supportU)
        const poleUv = [vertexPoleV > 0 ? period : 0, vertexPoleV]
        const polePosition = AnalyticGeometry.evaluateSurface(surface, poleUv).position
        WorkingPoint.retain(
            polePosition,
            AnalyticGeometry.evaluateSurface({ ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }, poleUv)
                .position,
            scale
        )
        /**
         * Retains the generated pole vertex independently of the approximated 3D curve endpoint.
         * @param {number} u U coordinate in the surface parameter space.
         * @param {number} v V coordinate in the surface parameter space.
         * @returns {{ position: number[], uv: number[] }} Value.
         */
        const seamSample = (u, v) => ({
            ...evaluateSingleCircleSphericalBoundarySample(surface, [u, v], seamApproximation, seamV, poleV, supportU),
            ...(v === poleV ? { position: polePosition } : {})
        })
        const firstSeam = [circleSamples.at(-1), ...seamParameters.slice(1).map((seamV) => seamSample(firstSeamU, seamV))]
        const secondSeam = [circleSamples[0], ...seamParameters.slice(1).map((seamV) => seamSample(secondSeamU, seamV))]
        // Shape traversal visits the face with forward. Compose
        // the source edge orientation with the reversed supporting-face occurrence
        // before allocating physical meridians and oriented frontier links.
        const outwardSeam = reversed ? secondSeam : firstSeam
        const inwardSeam = reversed ? firstSeam : secondSeam
        // Node insertion traverses a reversed occurrence from its last pcurve
        // parameter. The classifier needs this wire order independently of allocation.
        const loop = [...(reversed ? circleSamples.toReversed() : circleSamples), ...outwardSeam.slice(1), ...inwardSeam.slice(1).reverse()]
        // Meshing registers the increasing source circle, then both physical meridian
        // curves, before visiting the degenerate pole connector's two pcurves.
        /**
         * Computes increasing for single circle caps.
         * @param {({ position: unknown, uv: unknown }|undefined)[]} chain Ordered samples and parameter range for one edge occurrence.
         * @returns {unknown} Value produced by the current operation.
         */
        const increasing = (chain) => (chain[0].uv[1] <= chain.at(-1).uv[1] ? chain : chain.toReversed())
        const physicalBoundary = [...circleSamples]
        for (const chain of [outwardSeam, inwardSeam]) {
            for (const sample of increasing(chain)) {
                if (!physicalBoundary.includes(sample)) {
                    physicalBoundary.push(sample)
                }
            }
        }
        const indices = new Map(physicalBoundary.map((sample, index) => [sample, index]))
        const constraints = []
        /**
         * Allocates the links in source-curve order with the wire occurrence's orientation.
         * @param {{ position: unknown, uv: unknown }[]} chain Ordered samples and parameter range for one edge occurrence.
         * @param {boolean} reverse Whether to reverse.
         * @returns {void}
         */
        const addChain = (chain, reverse) => {
            for (let index = 1; index < chain.length; index += 1) {
                const first = indices.get(chain[index - 1])
                const last = indices.get(chain[index])
                constraints.push(reverse ? [last, first] : [first, last])
            }
        }
        addChain(circleSamples, reversed)
        addChain(increasing(outwardSeam), outwardSeam[0].uv[1] > outwardSeam.at(-1).uv[1])
        // Both meridians are pcurves of one generated physical seam edge. Mesh generation
        // creates both chains' links at its first occurrence, before the pole edge.
        addChain(increasing(inwardSeam), inwardSeam[0].uv[1] < inwardSeam.at(-1).uv[1])
        constraints.push([indices.get(outwardSeam.at(-1)), indices.get(inwardSeam.at(-1))])
        loop.retainedPhysicalBoundary = physicalBoundary
        loop.computedConstraintEdges = constraints
        return loop
    }
}
