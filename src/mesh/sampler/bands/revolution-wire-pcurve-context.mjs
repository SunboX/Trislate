import { BsplineRevolutionParameters } from '../../../brep/surfaces/analytic/adaptors/swept-surfaces.mjs'
import { CircularRevolutionParameters, LineRevolutionGeometry } from '../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { LineRevolutionIsoPcurve } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { BsplineWireShifts } from '../bspline/wires/shifts.mjs'
import { RevolutionPcurveInterpolation } from '../bspline/projected-pcurves/revolution-interpolation.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { unwrapRevolutionEndpointProbes, checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CircleSampleParameters, EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { CircularRailSampling } from './circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolveCylinderPcurveDomain } from '../cylinder/wire-pcurve-context.mjs'
import { resolveTransferredLineDirection, StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveSharedLineOwnerParameters } from '../sampling/projected-line-samples.mjs'
import { buildRetainedPcurveEvaluation } from '../pcurves/owner-pcurves.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { projectBsplineEdgePcurve } from '../bspline/rails/rail-pcurves.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Transfers and shifts a revolution wire before mesh allocation.
 * The optional replay supplies shared physical edge polygons; without it only
 * 3D curve endpoints and stored pcurves are materialized, as required by boundary analysis bounds.
 * @param {object} face Transferred face with an ordered outer bound and orientation.
 * @param {object} surface Revolution or recognized analytic support carrying the original meridian.
 * @param {object} settings Working length scale, transfer tolerances and the incident-edge sampling context.
 * @param {{edgeSourceIndexes?:number[],edgePolygons:number[][],edgeParameters:number[][],frontierLoop:{position:number[]}[]}|null} [replay=null] Physical edge polygons, their source parameters and ordered frontier nodes when meshing.
 * @returns {object|null} Shifted, healed pcurve chains and their working surface, or null for an unsupported meridian or unprojectable edge.
 */
export function buildRevolutionWirePcurveContext(face, surface, settings, replay = null) {
    const source = surface.sourceSurfaceOfRevolution ?? (surface.type === 'surface_of_revolution' ? surface : null)
    if (!['line', 'circle', 'bspline_curve'].includes(source?.basisCurve?.type)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const workingSurface = RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(source, scale)
    if (source.basisCurve.type === 'line') {
        workingSurface.basisCurve.direction = resolveTransferredLineDirection(source.basisCurve, scale)
    }
    const refineParameters =
        source.basisCurve.type === 'circle'
            ? CircularRevolutionParameters.refineProjection
            : source.basisCurve.type === 'bspline_curve'
              ? BsplineRevolutionParameters.refineProjection
              : LineRevolutionGeometry.refineLineRevolutionParameters
    /**
     * Projects an uncached endpoint through the support's analytic extrema.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number[]|null} Parameters, or null when unavailable.
     */
    const projectParameters = (point) =>
        source.basisCurve.type === 'circle' || source.basisCurve.type === 'bspline_curve'
            ? (source.basisCurve.type === 'circle' ? CircularRevolutionParameters.projectOntoGeometry : BsplineRevolutionParameters.projectOntoGeometry)(
                  workingSurface,
                  point,
                  {
                      precision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
                  }
              )
            : AnalyticGeometry.projectToSurface(workingSurface, point)
    const edges = face.bounds[0].edges
    const sourceIndexes = edges.map((unused, index) => index)
    const reverseWire = ((face.sameSense === false) !== face.bounds[0].sameSense) === false
    if (reverseWire) {
        sourceIndexes.reverse()
    }
    const chainsBySource = []
    let endpointCache = []
    // Transfer and pcurve construction consume the wire composed with a forward face.
    // Reversed STEP faces therefore build pcurves in the reversed allocation order;
    // the preceding curve's endpoint cache must follow that same traversal.
    for (const sourceIndex of sourceIndexes) {
        const allocationIndex = (replay?.edgeSourceIndexes ?? sourceIndexes).indexOf(sourceIndex)
        const edge = edges[sourceIndex]
        const transfer = transferParametricEdge(edge, settings)
        const curvePoints = transfer.range.map(transfer.value3d)
        const projectionPrecision = (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
        const endpointSeeds = curvePoints.map(
            (point) =>
                endpointCache.find(
                    (cached) => point.reduce((sum, value, axis) => sum + (value - cached.point[axis]) ** 2, 0) < projectionPrecision ** 2
                )?.uv ?? null
        )
        // The projection starts at the end of the curve when only this end continues the preceding edge.
        const reverseCache = isReversedContinuation(endpointCache[0]?.point, curvePoints)
        const polygon = replay?.edgePolygons[allocationIndex]
        const positions = polygon
            ? polygon.map((node) => replay.frontierLoop[node].position)
            : transfer.range.map((parameter) => transfer.value3d(parameter).map((value) => value / scale))
        let samples
        if (AnalyticGeometry.describeCurve(edge.curve)?.type === 'bspline_curve') {
            const retainedParameters = replay?.edgeParameters[allocationIndex] ?? transfer.range
            const retainsPhysicalPolygon = Boolean(replay) && retainedParameters.every(Number.isFinite)
            // STEP line construction transfers a unit direction. Other privately owned meridians already
            // carry the surface of revolution basis used by each independent pcurve adaptor.
            const projectionSurface = replay && (source.basisCurve.type === 'line' || !StepMeshingScope.getUnobservedGeometryState(source))
                ? { ...source, basisCurve: { ...source.basisCurve, direction: workingSurface.basisCurve.direction } }
                : source
            const projected = replay
                ? BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, projectionSurface, settings, {
                      parameterOrder: 'curve',
                      endpointProjectionSeeds: endpointSeeds,
                      reverseProjectionWalk: reverseCache,
                      ...(retainsPhysicalPolygon
                          ? { retainedSamples: positions.map((position, index) => ({ position, parameter: retainedParameters[index] })) }
                          : {})
                  })
                : projectRevolutionEdgeEndpoints(edge, source, settings, transfer, endpointSeeds, reverseCache)
            // A provisional projected loop has no physical curve parameters. The solver
            // tessellates its 3D edge before evaluating pcurves, so use that canonical
            // walk when rebuilding the complete allocation rather than its fallback polygon.
            if (
                (!['circle', 'bspline_curve'].includes(source.basisCurve.type) && replay && projected.length !== polygon?.length) ||
                !projected[0]?.pcurve
            ) {
                if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_TRIM) {
                    console.error(
                        'TRACE_REVOLUTION_UNAVAILABLE',
                        JSON.stringify({
                            faceId: face.id,
                            stage: 'projected_polygon',
                            edgeId: edge.id,
                            sourceIndex,
                            allocationIndex,
                            expected: polygon?.length,
                            actual: projected.length,
                            hasPcurve: Boolean(projected[0]?.pcurve)
                        })
                    )
                }
                return null
            }
            samples = projected.map((sample, index) => ({
                position: retainsPhysicalPolygon ? positions[index] : sample.position,
                parameter: sample.parameter,
                pcurve: sample.pcurve,
                uv: ProjectedPcurveEvaluation.evaluateUv(sample.pcurve, sample.parameter)
            }))
        } else {
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            if (circle?.type === 'circle') {
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
                const first = Math.min(range.startParameter, range.endParameter)
                const last = Math.max(range.startParameter, range.endParameter)
                const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
                // Projected line construction projects the endpoints and the adjacent
                // lattice probes before repairing periodic discontinuities. Keep the
                // repaired projections in its endpoint cache for the following edge.
                const step = (last - first) / 22
                const probes = Array.from({ length: 23 }, (unused, index) => {
                    const parameter = index === 22 ? last : first + index * step
                    return { parameter, point: AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter) }
                })
                const projected = [0, 1, 21, 22].map((index, probeIndex) => {
                    const seed = endpointSeeds[probeIndex === 3 ? 1 : 0]
                    return (probeIndex === 0 || probeIndex === 3) && seed
                        ? refineParameters(workingSurface, probes[index].point, seed, {
                              precision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
                          })
                        : projectParameters(probes[index].point)
                })
                if (projected.some((uv) => !uv)) {
                    return null
                }
                unwrapRevolutionEndpointProbes(projected, source.basisCurve, endpointSeeds)
                const [firstUv, lastUv] = [projected[0], projected[3]]
                const check = checkProjectedEndpointLineSamples(workingSurface, firstUv, lastUv, probes, {
                    modelPrecision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale,
                    lengthUnitScale: 1
                })
                if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_PCURVE === '1') {
                    console.error(
                        'TRACE_REVOLUTION_PCURVE',
                        JSON.stringify({
                            edgeId: edge.id,
                            domain: [first, last],
                            projected,
                            seeds: endpointSeeds,
                            check
                        })
                    )
                }
                const pcurve = check.accepted
                    ? StraightPcurve.buildOrderedPcurve(firstUv, lastUv, first, last)
                    : RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface({ ...circle, domain: [first, last] }, source, {
                          ...settings,
                          endpointProjectionSeeds: endpointSeeds
                      })
                if (!pcurve) {
                    return null
                }
                samples = positions.map((position, index) => {
                    const parameter =
                        replay?.edgeParameters[allocationIndex]?.[index] ??
                        (!replay ? transfer.range[index] : null) ??
                        CircleSampleParameters.getRetainedParameter(position, circle) ??
                        AnalyticGeometry.pointAngleOnCircle(circle, position)
                    return { position, parameter, pcurve, uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) }
                })
            } else if (circle?.type === 'line') {
                const { workingCurveDomain: domain } = resolveCylinderPcurveDomain(edge, circle, settings)
                const direction = resolveTransferredLineDirection(circle, scale)
                const origin = circle.origin.map((value) => value * scale)
                const step = (domain[1] - domain[0]) / 22
                const probes = Array.from({ length: 23 }, (unused, index) => {
                    const parameter = index === 22 ? domain[1] : domain[0] + index * step
                    return { parameter, point: origin.map((value, axis) => parameter * direction[axis] + value) }
                })
                const projected = [0, 1, 21, 22].map((index, probeIndex) => {
                    const seed = endpointSeeds[probeIndex === 3 ? 1 : 0]
                    return (probeIndex === 0 || probeIndex === 3) && seed
                        ? refineParameters(workingSurface, probes[index].point, seed, {
                              precision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
                          })
                        : projectParameters(probes[index].point)
                })
                if (projected.some((uv) => !uv)) {
                    return null
                }
                unwrapRevolutionEndpointProbes(projected, source.basisCurve, endpointSeeds)
                const check = checkProjectedEndpointLineSamples(workingSurface, projected[0], projected[3], probes, {
                    modelPrecision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale,
                    lengthUnitScale: 1
                })
                if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_PCURVE === '1' && !check.accepted) {
                    console.error('TRACE_REVOLUTION_PCURVE', JSON.stringify({ edgeId: edge.id, domain, projected, check }))
                }
                const pcurve = check.accepted
                    ? StraightPcurve.buildOrderedPcurve(projected[0], projected[3], ...domain)
                    : (LineRevolutionIsoPcurve.buildLineRevolutionIsoPcurve(workingSurface, probes, {
                          precision: (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * scale
                      }) ??
                      RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface({ ...circle, domain }, source, {
                          ...settings,
                          endpointProjectionSeeds: endpointSeeds
                      }))
                if (!pcurve) {
                    return null
                }
                if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_PCURVE === '1') {
                    console.error(
                        'TRACE_REVOLUTION_PCURVE',
                        JSON.stringify({ edgeId: edge.id, domain, projected, pcurve, endpoints: [probes[0].point, probes.at(-1).point] })
                    )
                }
                // Edge discretization keeps topological XYZ endpoints; their pcurve UVs
                // come from the evaluated 3D line and its retained parameters.
                let sharedParameters = replay ? resolveSharedLineOwnerParameters(edge, circle, domain, settings) : domain
                if (replay) {
                    // Curve tessellation visits this revolution's retained pcurve too.
                    // A straight spatial edge need not project to a straight UV trim.
                    sharedParameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
                        sharedParameters,
                        { ...circle, origin, direction },
                        workingSurface,
                        TangentialDeflection.workingSplitSettings(settings, scale, settings.linearDeflection * scale),
                        { evaluation: buildRetainedPcurveEvaluation(pcurve), initialNodeCount: 2 }
                    )
                }
                samples = sharedParameters.map((parameter, index) => {
                    const position =
                        index === 0
                            ? positions[0]
                            : index === sharedParameters.length - 1
                              ? positions.at(-1)
                              : WorkingPoint.retain(
                                    origin.map((value, axis) => (value + parameter * direction[axis]) / scale),
                                    origin.map((value, axis) => value + parameter * direction[axis]),
                                    scale
                                )
                    return { position, parameter, pcurve, uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) }
                })
            } else {
                samples = positions.map((position) => ({
                    position,
                    uv: AnalyticGeometry.projectToSurface(
                        workingSurface,
                        position.map((value) => value * scale)
                    )
                }))
            }
        }
        // line fitting caches its raw projections, before constructing the normalized
        // 2D line. Evaluating that line again can change the shared endpoint
        // by a few bits and sends the following Newton surface projection solve elsewhere.
        const projectedEndpoints = samples[0]?.pcurve?.projectionEndpointUvs
        if (globalThis.process?.env?.TRACE_CAD_REVOLUTION_PCURVE === '1') {
            console.error('TRACE_REVOLUTION_CACHE', JSON.stringify({ edgeId: edge.id, projectedEndpoints }))
        }
        if (edge.curveMatchesEdgeOrientation === false) {
            samples.reverse()
        }
        // Curve projection onto a surface retains only the preceding curve's two
        // endpoints. Older vertices require fresh projection.
        const canonicalSamples = edge.curveMatchesEdgeOrientation === false ? samples.toReversed() : samples
        const endpointValues = projectedEndpoints ?? [canonicalSamples[0].uv, canonicalSamples.at(-1).uv]
        endpointCache = curvePoints.map((point, index) => ({ point, uv: endpointValues[index].slice() }))
        if (!reverseCache) {
            endpointCache.reverse()
        }
        chainsBySource[sourceIndex] = { sourceIndex, samples }
    }
    // Periodic wire shift correction translates the stored pcurve coefficients before
    // Mesh repair joins their sampled endpoints. Compose both edge order and edge
    // direction with the forward face, then restore allocation orientation afterward.
    const wireSettings = {
        ...settings,
        workingRevolutionSurface: workingSurface,
        vertexToleranceById: settings.vertexToleranceById ?? new Map(),
        edgeToleranceById: settings.edgeToleranceById ?? new Map()
    }
    const shifted = BsplineWireShifts.fix(
        edges,
        chainsBySource.map((chain) => chain.samples),
        source,
        wireSettings,
        reverseWire
    )
    const aligned = sourceIndexes.map((index) => (reverseWire ? shifted[index].toReversed() : shifted[index]))
    let healed = EdgeSampleChainUtils.healOrderedWire(
        sourceIndexes.map((index, allocationIndex) => ({
            ...chainsBySource[index],
            // Mesh repair reads each stored polygon in increasing curve parameter;
            // its closest-endpoint tie rule is independent of wire orientation.
            samples:
                (edges[index].curveMatchesEdgeOrientation === false) !== reverseWire
                    ? aligned[allocationIndex].slice().reverse()
                    : aligned[allocationIndex]
        }))
    )
    return { source, scale, workingSurface, edges, sourceIndexes, reverseWire, chainsBySource, aligned, healed, wireSettings }
}

/**
 * Tests whether an edge continues the preceding projection at the end of its curve, not at its start.
 * @param {number[]|undefined} previous Point where the preceding projection ended, or undefined for the first edge.
 * @param {number[][]} curvePoints First and last point of the curve in working units.
 * @returns {boolean} Whether the curve is walked from its end.
 */
function isReversedContinuation(previous, curvePoints) {
    if (!previous) {
        return false
    }
    const [first, last] = curvePoints.map((point) => Math.hypot(...point.map((value, axis) => value - previous[axis])))
    return last < 1e-7 && first > last
}

/**
 * Materializes the stored B-spline projection without requesting mesh amplification.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `curve`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
 * @param {object} transfer Input transfer supplying `value3d`.
 * @param {(number[]|null)[]} endpointProjectionSeeds Projections of the preceding edge at the first and the last point of the curve.
 * @param {boolean} reverseProjectionWalk Whether the projection starts at the end of the curve.
 * @returns {{ parameter: number, position: unknown, pcurve: unknown, uv: unknown }[]} Revolution edge endpoints.
 */
function projectRevolutionEdgeEndpoints(edge, surface, settings, transfer, endpointProjectionSeeds, reverseProjectionWalk) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const { evaluation, domain } = projectBsplineEdgePcurve(edge, curve, surface, settings, {
        endpointProjectionSeeds,
        reverseProjectionWalk
    })
    if (!evaluation?.pcurve || !domain?.every(Number.isFinite)) {
        return []
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    return domain.map((parameter) => ({
        parameter,
        position: transfer.value3d(parameter).map((value) => value / scale),
        pcurve: evaluation.pcurve,
        uv: evaluation.evaluateUv(parameter)
    }))
}

/**
 * Bounds the pcurves of one wire on a surface of revolution.
 * @param {{parameter: number, uv: number[], pcurve: object}[][]} chains Samples at the ends of each edge.
 * @param {{basisCurve: {domain?: number[], periodic?: boolean}}} source Surface of revolution.
 * @returns {number[][]|null} Lowest and highest U and V, or null for an edge without a stored curve.
 */
export function boundRevolutionWire(chains, source) {
    const [first, last] = source.basisCurve.domain ?? [-Infinity, Infinity]
    const range = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
    for (const samples of chains) {
        const pcurve = samples[0]?.pcurve
        const parameters = samples.map((sample) => sample.parameter).sort((a, b) => a - b)
        if (!parameters.every(Number.isFinite)) {
            return null
        }
        let box
        if (pcurve?.type === 'bspline_curve') {
            box = resolvePlanarBsplineBounds(pcurve, parameters[0], parameters.at(-1), 0)
        } else if (pcurve?.type === 'line') {
            const points = [parameters[0], parameters.at(-1)].map((parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter))
            box = {
                min: [0, 1].map((axis) => LongLists.minimum(points.map((point) => point[axis]))),
                max: [0, 1].map((axis) => LongLists.maximum(points.map((point) => point[axis])))
            }
        }
        if (!box) {
            return null
        }
        // Clip a nonperiodic trim only when it crosses a natural bound. Keep wholly extrapolated trims.
        if (!source.basisCurve.periodic) {
            if (box.min[1] < first && first < box.max[1]) {
                box.min[1] = first
            }
            if (box.min[1] < last && last < box.max[1]) {
                box.max[1] = last
            }
        }
        for (let axis = 0; axis < 2; axis++) {
            range.min[axis] = Math.min(range.min[axis], box.min[axis])
            range.max[axis] = Math.max(range.max[axis], box.max[axis])
        }
    }
    return [0, 1].map((axis) => [range.min[axis], range.max[axis]])
}
