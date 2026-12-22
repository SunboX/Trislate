import { TorusStoredWire } from './pcurves/stored-pcurve-wire.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TorusRangeReplay } from './range-replay.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { buildToroidalPolygonSample, buildWorkingToroidalSurface } from './polygon-sample.mjs'
import { buildSpindleDegenerateWire } from './spindle-degenerate-wire.mjs'
import { resolveSpindlePeriodicDomain } from '../../../../brep/topology/spindle-periodic-domain.mjs'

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
