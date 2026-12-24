import { resolveFrontierDirections, collectTriangulationNodes } from '../../triangulation/frontier.mjs'
import { AnalyticWireReplay } from '../../ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { RuledEdgeSampling } from '../../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { ConeRange } from './cone-range.mjs'
import { PeriodicCircleSeam } from '../../periodic/seam-edge-sampling.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../../sampling/edge-settings.mjs'
import { CircularRailSampling } from '../circular-rail-parameters.mjs'
import { WorkingPoint, WorkingUv, adjustSurfaceRange } from '../../geometry/working-point.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { AnalyticBandPolygon, sampleRevolutionTrimFrontier } from '../revolution-frontier.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/** Resolves the cone range subdivision and produces its interior UVs. */
export class ConeRangeSplitter {
    /**
     * Resolves the physical face metric used by range triangulation for cone UVs.
     *
     * The cone classifier evaluates Delaunay predicates in a metric where U is circumferential
     * length at the reference radius and V is slant length. Raw UV space makes shallow cone bands look
     * too thin and can change the diagonal selected for cocircular samples.
     *
     * @param {object} surface Conical surface descriptor.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} Geometry scale, or `null`.
     * @internal
     */
    static resolveOpenConicalBandGeometryScale(surface, settings, boundaryUvs) {
        const lengthUnitScale = Number(settings?.lengthUnitScale) || 1
        const cosine = Math.abs(Math.cos(Number(surface?.semiAngle)))
        const tangent = Math.tan(Number(surface?.semiAngle) || 0)
        const uValues = boundaryUvs.map((uv) => uv[0]).filter(Number.isFinite)
        const vValues = boundaryUvs.map((uv) => uv[1]).filter(Number.isFinite)
        if (cosine <= 1e-12 || uValues.length === 0 || vValues.length === 0) {
            return null
        }

        const rangeU = [LongLists.minimum(uValues), LongLists.maximum(uValues)]
        const rangeV = [LongLists.minimum(vValues), LongLists.maximum(vValues)]
        const uSpan = rangeU[1] - rangeU[0]
        const vSpan = rangeV[1] - rangeV[0]
        if (uSpan <= 1e-12 || vSpan <= 1e-12) {
            return null
        }

        const vMid = (rangeV[0] + rangeV[1]) / 2
        const radii = [rangeV[0], vMid, rangeV[1]].map((v) => Math.abs((Number(surface?.radius) || 0) + v * tangent))
        const uChordStep = 2 * Math.sin(uSpan / 40)
        const lengthU = (20 * uChordStep * radii.reduce((sum, radius) => sum + radius, 0)) / 3
        const lengthV = vSpan / cosine
        if (lengthU <= 1e-12 || lengthV <= 1e-12) {
            return null
        }

        return {
            rangeU,
            rangeV,
            deltaU: uSpan / (lengthU * lengthUnitScale),
            deltaV: vSpan / (lengthV * lengthUnitScale)
        }
    }
}

/**
 * Samples a conical trim from its registered pcurves and range-splitter nodes.
 *
 * Mesh generation allocates curve-ordered nodes while the oriented wire supplies frontier
 * links. These orders differ on reversed faces and must survive concave notches.
 * Conical subdivision supplies a geometry-dependent lattice. Delaunay triangulation determines
 * connectivity without an edge-count or rail-point-count template.
 * @param {object} face Transferred face descriptor.
 * @param {object} surface Conical surface descriptor.
 * @param {object} settings Shared-edge and face meshing parameters.
 * @returns {object} Sampled cone frontier, or an empty sample when unsupported.
 */
export function sampleConicalTrimFrontier(face, surface, settings) {
    const bound = face.bounds?.[0]
    const edges = bound?.edges ?? []
    if (surface?.type !== 'cone' || face.bounds.length !== 1) {
        return PlanarGeometry.createEmptySample()
    }
    const edgePointOverrides = new Map(settings.edgePointOverrides ?? [])
    // Shell assembly reads the same physical owner wires for each circular edge of this bound.
    const circleOwnerWalk = PeriodicCircleSeam.createCircleWireWalkOptions(surface, settings)
    const edgeGate = circleOwnerWalk ? EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings) : null
    const sameBudget = EdgeSamplingSettings.matchesEdgeGate(settings, edgeGate)
    for (const edge of edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (curve?.type !== 'circle') {
            continue
        }
        // Edge discretization resolves a free circular arc's physical seam during ordinary wire replay.
        // A supplied polygon or transferred trim can take precedence there, and an endpoint gap
        // can raise its budget. A multiwire owner on this same support can also read the
        // face's live endpoint projector during replay. Prepare those polygons up front.
        if (
            sameBudget && edge.curveType === 'CIRCLE' &&
            !settings.edgePointOverrides?.has(edge.id) && !TransferredEdgeRange.resolveEdgeParameterRange(edge) &&
            !settings.edgeOwnerSamplingInputs?.get(edge.id)?.some((owner) => owner.surface === surface && owner.faceBoundCount >= 2)
        ) {
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, edgeGate)
            const end = Number.isFinite(edge.trimmedSweep) ? range.startParameter + edge.trimmedSweep : range.endParameter
            if (resolveEdgeEndpointDeflectionSettings(edge, curve, edgeGate, [range.startParameter, end]) === edgeGate) {
                continue
            }
        }
        const points = PeriodicCircleSeam.sampleMissingSeamEdge(edge, curve, settings, circleOwnerWalk)
        if (points) {
            edgePointOverrides.set(edge.id, { start: edge.start, end: edge.end, points })
        }
    }
    const replay = AnalyticWireReplay.buildWireReplay(
        bound,
        surface,
        RuledEdgeSampling.shareFacePolygons(settings, { ...settings, edgePointOverrides }),
        face.sameSense
    )
    if (!replay || replay.frontierLoop.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    if (surface.sourceSurfaceOfRevolution) {
        return sampleRevolutionTrimFrontier(face, surface, settings, replay) ?? PlanarGeometry.createEmptySample()
    }
    const cosine = Trigonometry.cos(surface.semiAngle)
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    /**
     * Restores the stored pcurve's transferred slant-distance V.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number[]} Value produced by the current operation.
     */
    const surfaceUv = (uv) => {
        const retained = WorkingUv.read(uv, [1, scale / cosine])
        return retained ?? [uv[0], (uv[1] * scale) / cosine]
    }
    // Surface parameter subdivision evaluates face surface adaptor after STEP has transferred
    // geometry into working units. Scaling a document-space chord metric afterward
    // changes rounding and predicates on nearly cocircular rail cells.
    const workingSurface = {
        ...surface,
        origin: surface.origin.map((value) => value * scale),
        radius: surface.radius * scale
    }
    const workingSettings = {
        ...settings,
        lengthUnitScale: 1,
        // Conical subdivision uses the face deflection, including
        // the lower bound of twice the maximum shape tolerance.
        linearDeflection: (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
        minimumCurveLength: settings.minimumCurveLength * scale,
        // Topological geometry adaptor applies placement after local point evaluation, including the working-unit
        // translation; baking placement into the support frame changes chord lengths.
        supportTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    }
    const boundary = replay.frontierLoop.map((sample) => surfaceUv(sample.uv))
    const classifier = replay.classifierBoundaryUvs.map(surfaceUv)
    // Wire point collection measures oriented pcurve samples
    // before mesh generation merges their shared vertex nodes. A terminal belonging
    // to another edge can retain a different UV even though allocation reuses XYZ.
    const rangeSamples = replay.classifierLoop.map((sample) => surfaceUv(sample.uv))
    const rangeU = [LongLists.minimum(rangeSamples.map(([u]) => u)), LongLists.maximum(rangeSamples.map(([u]) => u))]
    const rangeV = [LongLists.minimum(rangeSamples.map(([, v]) => v)), LongLists.maximum(rangeSamples.map(([, v]) => v))]
    adjustSurfaceRange(rangeU, surface.uDomain ?? [0, Math.PI * 2], !surface.rectangularTrimmed)
    if (surface.rectangularTrimmed) {
        adjustSurfaceRange(rangeV, surface.vDomain.map((value) => value * scale / cosine), false)
    }
    const steps = ConeRange.splitSteps(workingSurface, workingSettings, rangeU, rangeV)
    if (!steps) {
        return PlanarGeometry.createEmptySample()
    }
    const interior = []
    for (let v = rangeV[0] + steps.dv; v < rangeV[1] - steps.dv * 0.5; v += steps.dv) {
        for (let u = rangeU[0] + steps.du; u < rangeU[1] - steps.du * 0.5; u += steps.du) {
            if (PlanarGeometry.pointInsidePolygon([u, v], classifier)) {
                interior.push([u, v])
            }
        }
    }
    const geometryScale = ConeRange.geometryScale(workingSurface, rangeU, rangeV, workingSettings)
    const traceFrontier = globalThis.process?.env?.TRACE_CAD_CONICAL_FRONTIER === String(face.id)
    if (traceFrontier) {
        console.error(
            'TRACE_CONICAL_FRONTIER',
            JSON.stringify({
                faceId: face.id,
                rangeU,
                rangeV,
                steps,
                geometryScale,
                boundary,
                classifier,
                rangeSamples,
                interior,
                constraints: replay.constraintEdges,
                boundaryConstraints: replay.boundaryConstraintEdges,
                workingSurface,
                workingSettings: { supportTransform: workingSettings.supportTransform },
                frontier: replay.frontierLoop.map((sample) => ({ parameter: sample.parameter, uv: sample.uv, pcurve: sample.pcurve }))
            })
        )
    }
    let triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior, {
        geometryScale,
        constraintMode: 'replay',
        retainReplayState: traceFrontier,
        constraintEdges: resolveFrontierDirections(replay.constraintEdges, replay.boundaryConstraintEdges),
        constraintBoundaryEdges: replay.boundaryConstraintEdges,
        boundaryInsertionOrder: 'sum',
        interiorInsertionOrder: 'sum'
    })
    // Mesh generation binds frontier nodes first, then interior nodes at their first triangle reference.
    const committed = collectTriangulationNodes(
        triangulation.indices,
        replay.frontierLoop.map((_, index) => index)
    )
    triangulation = {
        ...triangulation,
        positions: committed.sourceIndices.map((index) => triangulation.positions[index]),
        nodeEvaluationUvs: triangulation.nodeEvaluationUvs?.length
            ? committed.sourceIndices.map((index) => triangulation.nodeEvaluationUvs[index])
            : undefined,
        indices: committed.indices
    }
    const workingFrontier = replay.frontierLoop.map((sample) => ({
        ...sample,
        position: WorkingPoint.read(sample.position, scale) ?? sample.position.map((value) => value * scale)
    }))
    const sample = AnalyticBandPolygon.buildAnalyticSurfacePolygonSample(face, workingSurface, workingFrontier, {
        ...triangulation,
        positions: triangulation.positions.map(([u, v]) => [u, v * cosine])
    })
    if (traceFrontier) {
        globalThis.__conicalTrimFrontierDebugResult = {
            workingSurface,
            workingFrontier,
            frontier: replay.frontierLoop,
            triangulation,
            sample
        }
    }
    // The mesher commits the UV mesh with the face orientation. A geometric normal
    // test is undefined on triangles joining two distinct UV nodes at the apex.
    sample.indices = triangulation.indices.map((index, offset, indices) =>
        face.sameSense === false && offset % 3 !== 0 ? indices[offset + (offset % 3 === 1 ? 1 : -1)] : index
    )
    sample.preserveWinding = true
    sample.replayComplete = true
    // Mesh generation binds the registered frontier before committing triangles.
    // Distinct seam UV nodes can share XYZ and must retain their own normals.
    sample.retainedBoundaryVertexCount = workingFrontier.length
    // Face mesh attachment evaluates the placed face in slant-distance coordinates.
    // The general analytic helper stores axial V; avoid its multiply/divide and
    // tan(angle) round trip when retaining cone interior positions.
    sample.positions = triangulation.positions.map((uv, index) => workingFrontier[index]?.position ?? ConeRange.evaluatePoint(workingSurface, uv))
    // Face mesh attachment stores these working 3D curve/frontier and surface point evaluation coordinates.
    // Retain them before the document-unit conversion below; dividing and then
    // multiplying back changes float normal accumulation at nearly planar cells.
    sample.workingUnitPositions = sample.positions.map((position) => position.slice())
    // Keep shared 3D boundary polygons unchanged. Only newly evaluated surface
    // nodes need conversion from the working geometry back to document coordinates.
    sample.positions = sample.positions.map(
        (position, index) => replay.frontierLoop[index]?.position ?? position.map((value) => value / scale)
    )
    return sample
}

/** Samples the conical apex frontier using the working subdivision settings. */
export class ConicalApexFrontier {
    /**
     * Preserves working deflection scalars and occurrence translations.
     * @param {object} settings Source-coordinate meshing settings.
     * @param {number} scale Source-to-length conversion.
     * @returns {object} Settings for an already transferred cone and circular curve.
     */
    static resolveWorkingSettings(settings, scale) {
        const linearDeflection =
            Number(settings.workingDeflectionSource) === Number(settings.linearDeflection)
                ? settings.workingLinearDeflection
                : settings.linearDeflection * scale
        const minimumCurveLength =
            Number(settings.workingMinimumCurveLengthSource) === Number(settings.minimumCurveLength)
                ? settings.workingMinimumCurveLength
                : settings.minimumCurveLength * scale
        return {
            ...settings,
            lengthUnitScale: 1,
            linearDeflection,
            minimumCurveLength,
            modelPrecision: Number(settings.modelPrecision) * scale,
            repairPrecision: Number(settings.repairPrecision) * scale,
            supportTransform:
                settings.workingSurfaceTransform ??
                settings.supportTransform?.map((row, axis) =>
                    row.map((value, column) => (column === 3 && axis < 3 ? value * scale : value))
                )
        }
    }

    /**
     * Reports the near-zero cone case whose circular wire cannot acquire a singular apex edge.
     * Periodic degeneracy repair requires an opening exceeding linear tolerance.
     * This empty result is authoritative; the general conical samplers would fill the unmeshed wire.
     * @param {object} face STEP face descriptor.
     * @param {object|null} surface Transferred surface descriptor.
     * @returns {boolean} Whether the mesher skips this face with an apex and a circular edge.
     */
    static shouldSkipApexFrontier(face, surface) {
        if (surface?.type !== 'cone' || Math.abs(surface.semiAngle) > 1e-7 || face?.bounds?.length !== 2) {
            return false
        }
        return (
            face.bounds.some((bound) => bound.loopType === 'vertex') &&
            face.bounds.some(
                (bound) =>
                    bound.edges?.length === 1 &&
                    bound.edges[0].curveType === 'CIRCLE' &&
                    ConicalApexFrontier.#distance(bound.edges[0].start, bound.edges[0].end) <= 1e-9
            )
        )
    }

    /**
     * Computes a Euclidean point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}
