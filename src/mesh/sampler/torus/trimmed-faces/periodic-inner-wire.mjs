import { ClosedCircleSurfaceSegments } from '../../geometry/closed-circle-surface-segments.mjs'
import { TorusSeamCurve } from './pcurves/seam-curve.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { TorusRangeReplay } from './range-replay.mjs'
import { TorusPeriodicSampling } from './periodic-sample-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { collectTriangulationNodes } from '../../triangulation/triangulation-commit.mjs'
import { reverseTriangleWinding } from '../../periodic/band-indexed-sample.mjs'
import { buildComposedToroidalWire } from './composed-wire.mjs'
import { resolveFullPeriodToroidalBandWithInnerLoopConfig } from './periodic-inner-wire-config.mjs'
import { sampleComposedToroidalEdge } from './companion-edge-sampling.mjs'
import { buildWorkingToroidalSurface } from './polygon-sample.mjs'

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
            reverseTriangleWinding(committed.indices)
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
