import { StepMeshingScope, resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { PlanarAnalyticPcurve, buildPlanarBsplinePcurve, projectPlanarCurvePoint } from '../../../brep/planar/geometry/pcurves.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from './geometry-utils.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameters.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters, EdgeSampleChainUtils } from '../sampling/edge-sample-parameters.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarWireReversal } from '../../../brep/planar/wires/wire-transfer.mjs'
import { pcurveWireArea } from '../../../brep/topology/wires/wire-vertices.mjs'

/** Retains and releases planar tolerances published during transfer. */
export class PlanarToleranceCache {
    static #shapeReads = new WeakMap()

    /**
     * Opens the initial shape bounding box calculation/maximum face tolerance reads of a transferred STEP shape.
     * The normal tolerance Map retains its existing per-budget entries and semantics.
     * @returns {Map} New import-owned tolerance cache.
     */
    static createTransferredToleranceCache() {
        const cache = new Map()
        PlanarToleranceCache.#shapeReads.set(cache, new WeakMap())
        return cache
    }

    /**
     * Ends this read-only phase before edge discretization can amend any physical polygons or tolerances.
     * Caller-supplied maps and later free shapes retain independent meshing state.
     * @param {Map|undefined} cache Tolerance cache used when building the first shape.
     * @returns {void}
     */
    static releaseTransferredTolerances(cache) {
        PlanarToleranceCache.#shapeReads.delete(cache)
    }

    /**
     * Reads the same planar edge representation before any meshing step can amend this shape.
     * Only an actual 2D line has the same 2D curve with and without finite adaptor bounds.
     * @param {object} edge Physical occurrence in the transferred shape.
     * @param {object} surface Planar support.
     * @param {object} options Owning face and precision.
     * @param {number} scale Source to working coordinate factor.
     * @param {boolean} [requireStraight=false] Require the unbounded straight projection used by the planar box.
     * @returns {number|null} Previously validated tolerance in source units, or no matching representation.
     */
    static readTransferredTolerance(edge, surface, options, scale, requireStraight = false) {
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!lifetime) {
            return null
        }
        const record = PlanarToleranceCache.#shapeReads.get(Object.getOwnPropertyDescriptor(options, 'toleranceCache')?.value)?.get(edge)
        if (
            !record ||
            record.lifetime !== lifetime ||
            record.surface !== surface ||
            record.face !== options.owningFace ||
            record.curve !== edge.curve ||
            record.orientation !== edge.curveMatchesEdgeOrientation ||
            !Object.is(record.scale, scale) ||
            !Object.is(record.precision, options.modelPrecision) ||
            !Object.is(record.healed, edge.healedEdgeTolerance) ||
            (requireStraight && !record.straight)
        ) {
            return null
        }

        const working = edge.workingParameterScale === scale && Array.isArray(edge.workingParameterRange)
        const range = working ? edge.workingParameterRange : PlanarToleranceCache.#physicalSourceRange(edge)
        if (
            working !== record.working ||
            Boolean(range) !== record.explicit ||
            !Object.is(range?.[0], record.first) ||
            !Object.is(range?.[1], record.last)
        ) {
            return null
        }
        if (!range && (!PlanarToleranceCache.#samePoint(edge.start, record.start) || !PlanarToleranceCache.#samePoint(edge.end, record.end))) {
            return null
        }
        return record.value
    }

    /**
     * Retains a successful topology repair same-parameter measurement on the physical edge and its plane.
     * Parsed surfaces remain read-only during this import. Working or source 3D curve intervals and
     * basis-oriented physical vertices identify the transferred trim that was actually validated.
     * @param {object} edge Physical occurrence in the transferred shape.
     * @param {object} surface Planar support.
     * @param {object} options Owning face and precision.
     * @param {number} scale Source to working coordinate factor.
     * @param {number} value Measured tolerance in source units.
     * @param {boolean} straight Whether preserving the original parameters produced a straight 2D curve.
     * @returns {void}
     */
    static retainTransferredTolerance(edge, surface, options, scale, value, straight) {
        const lifetime = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!lifetime) {
            return
        }
        const owners = PlanarToleranceCache.#shapeReads.get(Object.getOwnPropertyDescriptor(options, 'toleranceCache')?.value)
        if (!owners || !options.owningFace || !Number.isFinite(value)) {
            return
        }
        const working = edge.workingParameterScale === scale && Array.isArray(edge.workingParameterRange)
        const range = working ? edge.workingParameterRange : PlanarToleranceCache.#physicalSourceRange(edge)
        if (range && (!Number.isFinite(range[0]) || !Number.isFinite(range[1]))) {
            return
        }
        owners.set(edge, {
            lifetime,
            surface,
            face: options.owningFace,
            curve: edge.curve,
            orientation: edge.curveMatchesEdgeOrientation,
            scale,
            precision: options.modelPrecision,
            healed: edge.healedEdgeTolerance,
            working,
            explicit: Boolean(range),
            first: range?.[0],
            last: range?.[1],
            start: range ? null : edge.start.slice(),
            end: range ? null : edge.end.slice(),
            value,
            straight
        })
    }

    /**
     * Returns the explicit two-ended document interval accepted by STEP edge transfer.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `transferredParameterRange`.
     * @returns {unknown[]|null} Value, or null when unavailable.
     */
    static #physicalSourceRange(edge) {
        const range = edge.transferredParameterRange
        return Array.isArray(range) && range.length === 2 ? range : null
    }

    /**
     * Compares the original (possibly signed-zero) physical coordinates retained for an implicit edge range.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the point condition.
     */
    static #samePoint(first, second) {
        return Object.is(first[0], second[0]) && Object.is(first[1], second[1]) && Object.is(first[2], second[2])
    }
}

/**
 * Measures a 3D line against a 2D line on a plane in working units.
 * Approximation error check uses 22 intervals. A rounded interior
 * station can exceed both endpoint distances, so evaluate the entire lattice.
 * Line point evaluation and plane point evaluation group the products before translation.
 * @param {{origin:number[], direction:number[]}} line Transferred 3D line in working units.
 * @param {{origin:number[], xAxis:number[], yAxis:number[]}} plane Transferred plane frame.
 * @param {{origin:number[], direction:number[]}} pcurve Projected line in the plane's UV frame.
 * @param {number} first First parameter of the trimmed 3D and 2D adaptors.
 * @param {number} last Last parameter of those adaptors.
 * @returns {number} Enlarged maximum distance in working units.
 */
export function measurePlanarLineTolerance(line, plane, pcurve, first, last) {
    const { origin, direction } = line
    const { origin: uvOrigin, direction: uvDirection } = pcurve
    const { origin: location, xAxis, yAxis } = plane
    let maximumSquaredDistance = 0
    for (let index = 0; index <= 22; index += 1) {
        const parameter = ((22 - index) * first + index * last) / 22
        const u = parameter * uvDirection[0] + uvOrigin[0]
        const v = parameter * uvDirection[1] + uvOrigin[1]
        const dx = (parameter * direction[0] + origin[0]) - ((u * xAxis[0] + v * yAxis[0]) + location[0])
        const dy = (parameter * direction[1] + origin[1]) - ((u * xAxis[1] + v * yAxis[1]) + location[1])
        const dz = (parameter * direction[2] + origin[2]) - ((u * xAxis[2] + v * yAxis[2]) + location[2])
        maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
    }
    return Math.sqrt(maximumSquaredDistance) * 1.00001
}

/**
 * Validates the generated planar pcurve after shared intersection range repairs.
 * The importer discards supplied planar pcurves, but their generated replacements can
 * still deviate from nonplanar 3D curve. Shared parameterization raises edge and vertex tolerances.
 * @param {object} edge Transferred physical edge occurrence.
 * @param {object} surface Plane support in document units.
 * @param {object} options Transfer units and read precision.
 * @returns {number|null} Retained tolerance in document units.
 */
export function resolvePlanarOwnerTolerance(edge, surface, options) {
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const previous = PlanarToleranceCache.readTransferredTolerance(edge, surface, options, scale)
    if (previous !== null) {
        return previous
    }
    const transfer = transferParametricEdge(edge, { ...options, lengthUnitScale: scale })
    if (!transfer.curve || !transfer.range.every(Number.isFinite)) {
        return null
    }
    const plane = { ...surface, origin: surface.origin.map((value) => value * scale) }
    if (transfer.curve.type === 'bspline_curve') {
        const retained = Math.max(1e-7, (edge.healedEdgeTolerance ?? 0) * scale)
        const tolerance = measurePlanarBsplineTolerance(transfer.curve, plane, transfer.range, retained) / scale
        PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, tolerance, false)
        return tolerance
    }
    const projected = PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(transfer.sourceCurve, surface, { lengthUnitScale: scale }, { adaptorBounds: transfer.range })
    if (!projected) {
        return null
    }
    let tolerance
    if (transfer.curve.type === 'line' && projected.type === 'line') {
        tolerance = measurePlanarLineTolerance(transfer.curve, plane, projected, transfer.range[0], transfer.range[1])
    }
    // The general evaluator also distinguishes invalid coordinates from a finite
    // point pair whose squared distance overflows.
    if (!Number.isFinite(tolerance)) {
        tolerance = measureSharedParameterPcurveTolerance(transfer.curve, plane, projected, {
            domain: transfer.range,
            ...(projected.evaluateUv ? { evaluateUv: projected.evaluateUv } : {})
        })
    }
    if (tolerance === null) {
        return null
    }
    const result = tolerance / scale
    PlanarToleranceCache.retainTransferredTolerance(edge, surface, options, scale, result, projected.type === 'line')
    return result
}

/**
 * Checks the 23 common plane pcurve samples used by edge repair and edge parameter alignment.
 * The former reads 3D curve evaluator's polynomial cache, the latter the B-spline curve itself.
 * Their point evaluation arithmetic differs even on the same interval. Both passes update their
 * running squared distances with an ordered comparison.
 * @param {object} curve Transferred spline in working units.
 * @param {object} plane Transferred plane frame.
 * @param {number[]} range Retained edge interval.
 * @param {number} retained Working-unit edge tolerance before the two checks.
 * @returns {number} Working-unit edge tolerance contributed by this owner.
 */
function measurePlanarBsplineTolerance(curve, plane, range, retained) {
    const projected = buildPlanarBsplinePcurve(curve, plane, { adaptorBounds: range })
    let adaptorMaximum = 0
    let directMaximum = 0
    for (let index = 0; index <= 22; index++) {
        const parameter = ((22 - index) * range[0] + index * range[1]) / 22
        const lifted = AnalyticGeometry.evaluateSurfacePosition(plane, projected.evaluateUv(parameter))
        const adaptor = PlanarGeometry.squaredDistance3D(BsplineCurve.evaluateAdaptorPoint(curve, parameter, range), lifted)
        if (adaptor > adaptorMaximum) {
            adaptorMaximum = adaptor
        }
        const direct = PlanarGeometry.squaredDistance3D(BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false }), lifted)
        if (direct > directMaximum) {
            directMaximum = direct
        }
    }
    const adaptorTolerance = Math.sqrt(adaptorMaximum) * 1.00001
    const previous = Math.max(retained, adaptorTolerance)
    return directMaximum > previous * previous ? 1.00005 * Math.sqrt(directMaximum) : adaptorTolerance
}

/**
 * Preserves the independent topology vertices and retained pcurve parameters of healed wires.
 *
 * 3D edge sampling takes endpoint XYZ from vertex position, while 2D tessellation
 * evaluates the pcurve at the tessellator's retained parameter. The model healer subsequently
 * connects neighboring UV endpoints. Reprojecting topology XYZ would erase the healed interval.
 *
 * @param {object} bound Planar face bound.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Meshing settings.
 * @returns {object[]|null} Classifier samples, or null when no retained interval exists.
 */
export function sampleTransferredPlanarWire(bound, surface, settings) {
    const edges = bound?.edges ?? []
    if (surface?.type !== 'plane' || !edges.some((edge) => TransferredEdgeRange.resolveEdgeParameterRange(edge))) {
        return null
    }
    // These are shared topological edge polygons, whose deflection belongs to the placed free shape.
    settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const chains = edges.map((edge, sourceIndex) => {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        let samples
        if (curve?.type === 'bspline_curve') {
            samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
        } else if (curve?.type === 'line' && range) {
            const transferredCurve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
            samples = range.map((parameter, endpoint) => ({
                position: (endpoint === 0 ? edge.start : edge.end).slice(),
                uv: projectPlanarCurvePoint(surface, CurveGeometry.evaluatePoint(transferredCurve, parameter)),
                parameter
            }))
        } else {
            const positions = RuledEdgeSampling.sampleEdgePoints(edge, surface, settings)
            samples = positions.map((position, index) => {
                const parameter = range && (index === 0 || index === positions.length - 1)
                    ? range[index === 0 ? 0 : 1]
                    : curve?.type === 'circle' ? CircleSampleParameters.getRetainedParameter(position, curve) : null
                return {
                    position,
                    uv: parameter !== null
                        ? projectPlanarCurvePoint(surface, CurveGeometry.evaluatePoint(curve, parameter))
                        : AnalyticGeometry.projectToSurface(surface, position),
                    ...(parameter !== null ? { parameter } : {})
                }
            })
        }
        return { samples, sourceIndex }
    })
    if (chains.some((chain) => chain.samples.length < 2)) {
        return []
    }
    // Transfer has already ordered and oriented these healed occurrences. Mesh collection
    // includes each oriented edge's first sample and omits its last shared endpoint.
    const healedChains = EdgeSampleChainUtils.healOrderedWire(chains)
    const loop = healedChains.flatMap((chain) => chain.samples.slice(0, -1))
    Object.defineProperties(loop, {
        edgeSampleChains: { value: chains.map((chain) => chain.samples) },
        healedEdgeSampleChains: { value: healedChains.map((chain) => chain.samples) }
    })
    return loop
}

/** Evaluates curve data shared by planar edge amplification. */
export class PlanarAmplificationCurves {
    /**
     * Applies circular arc sampling's ascending parameter walk.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `radius`.
     * @param {number} first First scalar in the calculation.
     * @param {number} last Last scalar in the calculation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=0] Minimum point count used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static circularParameters(curve, first, last, settings, minimumPointCount = 0) {
        const segments = Math.max(CircularRailSampling.resolveCurveLevelCircleSegmentCount(curve.radius, last - first, settings), minimumPointCount - 1)
        const step = (last - first) / segments
        const parameters = []
        let parameter = first
        for (let index = 0; index <= segments; index += 1) {
            parameters.push(index === segments ? last : parameter)
            parameter += step
        }
        return parameters
    }

    /**
     * Tessellates a physical replacement in its normalized curve range.
     * @param {object} part Input part supplying `computedStart`, `start`, `curve`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=0] Minimum point count used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static samplePhysicalCircle(part, settings, minimumPointCount = 0) {
        const curveParameterValues = PlanarAmplificationCurves.circularParameters(part.curve, part.computedStart, part.computedEnd, settings, minimumPointCount)
        const shift = part.computedStart - part.start
        part.curveParameterValues = curveParameterValues
        part.parameters = curveParameterValues.map((value, index) =>
            index === 0 ? part.start : index === curveParameterValues.length - 1 ? part.end : value - shift
        )
    }

    /**
     * Applies curve sampling adaptive curve sampling independently for each physical ellipse.
     * @param {object} part Input part supplying `curve`, `computedStart`, `start`.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @param {number} [minimumPointCount=4] Minimum point count used by the operation.
     * @returns {void} Updates the supplied settings.
     */
    static samplePhysicalEllipse(part, settings, minimumPointCount = 4) {
        const curveParameterValues = TangentialDeflection.resolveBsplineParameters(part.curve, part.computedStart, part.computedEnd, settings, {
            evaluation: WorkingTangentialCurve.buildEllipseEvaluation(part.curve, settings),
            minimumPointCount
        })
        const shift = part.computedStart - part.start
        part.curveParameterValues = curveParameterValues
        part.parameters = curveParameterValues.map((value, index) =>
            index === 0 ? part.start : index === curveParameterValues.length - 1 ? part.end : value - shift
        )
    }

    /**
     * Evaluates the stored curve parameter without inverse projection of sampled positions.
     * @param {object} curve Transferred curve descriptor.
     * @param {number} parameter 3D curve parameter.
     * @param {boolean} [retainWorkingLine=false] Preserve working point evaluation for a published line polygon vertex.
     * @returns {number[]} Document-coordinate point with the requested working-coordinate retention.
     */
    static evaluateCurvePoint(curve, parameter, retainWorkingLine = false) {
        if (curve.type === 'line') {
            const { origin, direction, scale } = curve.workingLine
            if (retainWorkingLine) {
                // 3D edge sampling uses the curve point in working coordinates directly.
                // A source-unit round trip can move the node before face mesh attachment and normal calculation.
                const working = origin.map((value, axis) => parameter * direction[axis] + value)
                return WorkingPoint.retainEvaluated(scale === 1 ? working : working.map((value) => value / scale), working, scale)
            }
            return origin.map((value, axis) => (parameter * direction[axis] + value) / scale)
        }
        return curve.type === 'circle'
            ? AnalyticGeometry.evaluateCirclePoint(curve, parameter)
            : curve.type === 'ellipse'
              ? AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
              : BsplineCurve.evaluatePoint(curve, parameter)
    }

    /**
     * Implements the 3D distance used to raise edge deflection for displaced vertices.
     * @param {number[]} first XYZ point on the first transferred edge endpoint.
     * @param {number[]} second XYZ point being compared with the first, in the same length unit.
     * @returns {number} Euclidean distance between the two XYZ points.
     */
    static pointDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}

/**
 * Selects the forward face's outer wire before mesh repair visits its polygons.
 * Use the first wire with nonnegative signed area. If all areas are negative,
 * use the last wire. Segment intersection is directional, so the vertex
 * order matters as well as the coordinates.
 * @param {object} face Privately owned planar face and source-order wire metadata.
 * @param {Map} curves Transferred curve records keyed by physical edge identity.
 * @param {object} settings Working units.
 * @returns {number} Source-order outer wire index.
 */
export function resolvePlanarModelOuterWire(face, curves, settings) {
    if (face.surface.type !== 'plane' || face.faceBoundEdges.length < 2) {
        return 0
    }
    const scale = Number(settings.lengthUnitScale) || 1
    for (let index = 0; index < face.faceBoundEdges.length - 1; index++) {
        const reverseWire = PlanarWireReversal.resolvePlanarOwnerWireReversal(face, index)
        const edges = face.faceBoundEdges[index].map((edge) => {
            const entry = curves.get(edge.id)
            const projected =
                entry.curve.type === 'bspline_curve'
                    ? buildPlanarBsplinePcurve(
                          { ...entry.curve, controlPoints: entry.curve.controlPoints.map((point) => point.map((v) => v * scale)) },
                          { ...face.surface, origin: face.surface.origin.map((v) => v * scale) },
                          { adaptorBounds: [entry.start, entry.end] }
                      )
                    : PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(entry.curve, face.surface, settings, { adaptorBounds: [entry.start, entry.end] })
            if (!projected) {
                return null
            }
            const pcurve = projected.pcurve ?? projected
            return {
                curve: pcurve,
                curveType: pcurve.type,
                radius: pcurve.majorRadius,
                range: [entry.start, entry.end],
                reversed: (edge.curveMatchesEdgeOrientation === false) !== reverseWire,
                value2d: projected.evaluateUv
            }
        })
        // Preserve the existing checker when an analytic projection is unavailable.
        if (edges.some((edge) => !edge)) {
            return 0
        }
        if (reverseWire) {
            edges.reverse()
        }
        if (pcurveWireArea(edges) >= 0) {
            return index
        }
    }
    return face.faceBoundEdges.length - 1
}
