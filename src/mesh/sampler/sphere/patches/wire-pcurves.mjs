import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-parameters.mjs'
import { buildSurfaceFrontierChains, allocateSurfaceFrontier } from '../../triangulation/mutable-triangle-edge-index.mjs'
import { BsplineWireShifts } from '../../bspline/wires/shifts.mjs'
import { SphericalCircleProjection, SphericalCircleTransfer } from './boundaries/circle-transfer.mjs'
import { RetainedOwnerPcurve } from '../../../../brep/pcurves/retained-owner-pcurve.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { projectBsplineEdgePcurve } from '../../bspline/rails/rail-pcurves.mjs'
import { describeProjectionLine, sampleProjectedLineEdge } from '../../sampling/projected-line-samples.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PeriodicReplacementRange } from '../../periodic/seam-edge-sampling.mjs'
import { reusesEnd } from '../../periodic/seam-cuts.mjs'
import { RepeatedWire } from '../../periodic/wire-domain.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { CylinderBoundaryPcurves } from '../../cylinder/boundary-pcurves.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../sampling/edge-settings.mjs'
import { LongLists, NumericOrder } from '../../../../runtime/data-utils.mjs'
import { SphericalPoleSeam, buildSphericalPoleMeridian, SphericalSeam } from './boundaries/periodic-seams.mjs'
import { SphericalEdgeAmplification } from '../edge-amplification.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { SphericalTriangles, sampleSphericalNaturalBoundary } from './triangles.mjs'
import { DelaunayTriangles } from '../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../bspline/polygons/sample.mjs'

/** Heals spherical wires and restores required degenerate pole edges. */
export class SphericalWireHealing {
    static #MIN_NORMAL_DOUBLE = 2.2250738585072014e-308
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    static #UV_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Builds physical spherical wire edges before the mesh model healer joins their endpoints.
     *
     * Degenerate edge repair inserts a two-point pcurve between distinct pole branches.
     * Wire ordering then orders all physical edges, including that degenerate edge;
     * Mesh boundary repair copies neighboring sampled endpoint UVs only after this stage.
     * @param {object[][]} chains Source-oriented circular pcurve sample chains.
     * @param {object} face Face and bound orientation.
     * @param {object} surface Spherical support.
     * @param {object} settings Working precision and unit scale.
     * @returns {object[][]} Ordered, healed physical edge sample chains.
     */
    static healWire(chains, face, surface, settings) {
        const reverse = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
        const oriented = reverse
            ? chains
                  .slice()
                  .reverse()
                  .map((chain) => chain.slice().reverse())
            : chains
        const physical = SphericalWireHealing.insertDegeneratedEdges(oriented, surface, settings)
        const healed = EdgeSampleChainUtils.healOrderedWire(EdgeSampleChainUtils.orderConnectedWire(physical))
        const sourceEdgeByChain = new Map(oriented.map((chain, index) => [
            chain, face.bounds[0].edges[reverse ? chains.length - 1 - index : index]
        ]))
        const result = healed.map((chain) => chain.samples)
        Object.defineProperty(result, 'computedFrontierChains', {
            value: buildSurfaceFrontierChains(physical, healed, sourceEdgeByChain)
        })
        return result
    }

    /**
     * Inserts pole branches into an already oriented physical wire before seam detection.
     * @param {unknown[][]} chains Ordered edge sample chains for the current wire.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current operation.
     */
    static insertDegeneratedEdges(chains, surface, settings) {
        return chains.flatMap((chain, index) => {
            const previous = chains[(index + chains.length - 1) % chains.length].at(-1)
            const first = chain[0]
            // Insert the degenerate edge immediately
            // before the current edge. At the closing junction this changes the wire's
            // first stored edge and therefore every frontier node/link allocation ID.
            return SphericalWireHealing.shouldInsertDegeneratedEdge(surface, previous, first, settings) ? [[previous, first], chain] : [chain]
        })
    }

    /**
     * Applies the spherical missing-degenerate-edge branch of wire degeneracy check.
     *
     * The pole proximity checks use the transferred repair precision and vertex tolerance.
     * Degeneracy test checks the surface images of both UV endpoints and
     * their midpoint, then compares their parameter span using the adaptor's unit resolution.
     * Its factor 10 and final precision-resolution guard come directly from wire degeneracy check.
     * @param {object} surface Spherical support.
     * @param {object} first Previous physical edge's endpoint sample.
     * @param {object} second Next physical edge's endpoint sample.
     * @param {object} settings Working precision and unit scale.
     * @returns {boolean} Whether wire repair inserts a physical pole bridge.
     */
    static shouldInsertDegeneratedEdge(surface, first, second, settings) {
        if (surface?.type !== 'sphere' || !first?.position || !second?.position) {
            return false
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const precision = (Number(settings?.repairPrecision) || SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE / scale) * scale
        // STEP-created vertices retain linear tolerance in the transferred document unit.
        const vertexTolerance = SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE
        const gapPrecision = Math.max(precision, vertexTolerance)
        const singularPrecision = precision < vertexTolerance ? 2 * vertexTolerance : precision
        if (SphericalWireHealing.#distance(first.position, second.position) * scale > gapPrecision) {
            return false
        }
        const poles = [-1, 1].map((sign) => surface.origin.map((value, axis) => value + sign * surface.radius * surface.zAxis[axis]))
        if (!poles.some((pole) => SphericalWireHealing.#distance(second.position, pole) * scale <= singularPrecision)) {
            return false
        }
        const middleUv = first.uv.map((value, axis) => 0.5 * (value + second.uv[axis]))
        const points = [first.uv, second.uv, middleUv].map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
        let max3d = Math.max(SphericalWireHealing.#distance(points[0], points[1]), SphericalWireHealing.#distance(points[2], points[0]), SphericalWireHealing.#distance(points[2], points[1])) * scale
        if (max3d > singularPrecision) {
            return false
        }
        const radius = surface.radius * scale
        const unitResolution = SphericalWireHealing.#resolution(radius, 1)
        if (unitResolution < SphericalWireHealing.#UV_COINCIDENCE_TOLERANCE) {
            return false
        }
        const du = Math.abs(first.uv[0] - second.uv[0]) / unitResolution
        const dv = Math.abs(first.uv[1] - second.uv[1]) / unitResolution
        max3d *= 10
        if (!(du * du + dv * dv > max3d * max3d)) {
            return false
        }
        const dx = first.uv[0] - second.uv[0],
            dy = first.uv[1] - second.uv[1]
        return Math.sqrt(dx * dx + dy * dy) > SphericalWireHealing.#resolution(radius, precision) + SphericalWireHealing.#MIN_NORMAL_DOUBLE
    }

    /**
     * Applies the spherical surface evaluator U/V resolution conversion.
     * @param {number} radius Radius used by the operation.
     * @param {number} precision Threshold in the current coordinate space.
     * @returns {number} Value.
     */
    static #resolution(radius, precision) {
        const ratio = radius > SphericalWireHealing.#LINEAR_COINCIDENCE_TOLERANCE ? precision / (2 * radius) : 0
        return ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : Math.PI * 2
    }

    /**
     * Computes 3D distance in component order.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(a, b) {
        const dx = a[0] - b[0],
            dy = a[1] - b[1],
            dz = a[2] - b[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
}

/**
 * Applies the shared periodic wire shift correction replay to spherical stored pcurves.
 * Its two-singularity meridian branch translates one side of a spherical
 * lune by a period; skipping that branch selects the opposite hemisphere.
 * @param {object[]} edges Published source occurrences.
 * @param {object[][]} chains Samples with retained spherical pcurve evaluators.
 * @param {object} surface Spherical support.
 * @param {object} settings Tolerance and working units.
 * @param {boolean} reverseWire Forward-face wire traversal.
 * @returns {object[][]} Translated stored curves in original occurrence order.
 */
function fixSphericalWireShifts(edges, chains, surface, settings, reverseWire) {
    const shifted = BsplineWireShifts.fix(
        edges,
        chains.map((chain) =>
            chain.map((sample) => ({
                ...sample,
                pcurve: sample.projectedUvEvaluator.surfacePcurve
            }))
        ),
        surface,
        settings,
        reverseWire
    )
    return shifted.map((chain) => {
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(chain[0].pcurve)
        return chain.map((sample) => ({ ...sample, projectedUvEvaluator: evaluator }))
    })
}

/** Builds and retains owner pcurves for spherical wires. */
export class SphericalWirePcurves {
    /**
     * Retains shared circular pcurves at the original topology repair face visit. Topology replacement copies and mesh workers
     * carry the same independently owned coefficients that pcurve lookup returns later.
     * @param {object} face Ordered spherical face in the transfer graph.
     * @param {object} surface Spherical support in document coordinates.
     * @param {object} settings Face-local repair precision, scale and physical edge incidence.
     * @returns {Map|null} Transferred representations indexed by their original oriented occurrences.
     */
    static retainWireOwnerPcurves(face, surface, settings) {
        const shared = new Set()
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (edge.curveType === 'CIRCLE' && !edge.pcurve && settings.edgeOwnerSamplingInputs?.get(edge.id)?.length > 1) {
                    shared.add(edge)
                }
            }
        }
        if (!shared.size) {
            return null
        }

        const projection = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
        const wires = []
        for (const bound of face.bounds) {
            const chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, projection)
            if (!chains) {
                return null
            }
            wires.push({
                edges: bound.edges,
                chains: chains.map((chain, index) =>
                    shared.has(bound.edges[index]) ? [{ pcurve: chain[0].projectedUvEvaluator.surfacePcurve }] : []
                )
            })
        }
        return RetainedOwnerPcurve.retainTransferredOwnerPcurves(wires, settings.lengthUnitScale, surface)
    }

    /**
     * Reads the curve that the ball has kept for a circular edge since its transfer.
     * @param {object} edge Circular edge of the ball, or a part of it.
     * @param {object} surface Ball.
     * @param {object} settings Meshing settings with the transfer scale.
     * @returns {Function|null} Evaluator in the parameter range of the edge, or null when the ball has kept none.
     */
    static resolveEdgePcurve(edge, surface, settings) {
        const whole = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
        if (!whole || !RetainedOwnerPcurve.hasChangedOwnerProjectionRange(edge)) {
            return whole && SphericalCircleProjection.createSphericalPcurveEvaluator(whole)
        }
        const circle = AnalyticGeometry.describeCurve(edge.curve)
        const { startParameter, endParameter } = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        const turns = PeriodicReplacementRange.measureTurns(circle, 0.5 * (startParameter + endParameter), whole.domain)
        const range = [startParameter, endParameter].map((parameter) => parameter + turns).sort((lower, upper) => lower - upper)
        const { pcurve } = PeriodicReplacementRange.copyPeriodicPcurveRange(whole, whole.domain, range, PERIOD)
        return SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
    }

    /**
     * Reads the stored circle on its owning sphere after the preceding topology repair wire projections
     * and periodic wire shift correction have placed its coefficients. Each face has its own projector endpoint history.
     * @param {object} owner Located incident face and the selected oriented edge.
     * @param {object} settings Transfer scale and resolved precision for the owning face.
     * @returns {Function|null} Stored spherical pcurve evaluator in the physical edge parameter domain.
     */
    static resolveWireOwnerPcurve(owner, settings) {
        const retained = SphericalWirePcurves.resolveEdgePcurve(owner.edge, owner.surface, settings)
        if (retained) {
            return retained
        }

        const boundIndex = owner.faceBoundEdges?.indexOf(owner.boundEdges) ?? -1
        const edgeIndex = owner.boundEdges?.indexOf(owner.edge) ?? -1
        if (boundIndex < 0 || edgeIndex < 0) {
            return null
        }
        const { surface } = owner
        const face = { sameSense: owner.faceSameSense }
        const bounds = owner.faceBoundEdges.map((edges, index) => ({ edges, sameSense: owner.faceBoundSameSenses?.[index] }))
        // The projector remembers the ends of the preceding curve and reads them again where the next curve touches them.
        // A wire away from the preceding one therefore starts like the first wire of the face.
        let first = boundIndex
        while (first > 0 && !SphericalWirePcurves.#startsApart(face, bounds[first - 1], bounds[first], settings)) {
            first -= 1
        }
        const visited = bounds.slice(first, boundIndex + 1)
        const context = [face.sameSense !== false, ...visited.flatMap(({ edges, sameSense }) => [edges.length, sameSense !== false])]
        const wires = visited.map((bound) => bound.edges)
        // All edges of the wire ask for its pcurves.
        const evaluators = RepeatedWire.resolve('sphere', surface, wires, context, settings, (repairSettings) => {
            const projection = { ...repairSettings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
            let chains = null
            for (const bound of visited) {
                chains = SphericalWirePcurves.buildWirePcurves(face, bound, surface, projection)
                if (!chains) {
                    break
                }
            }
            return chains?.map(([sample]) => sample.projectedUvEvaluator) ?? null
        })
        return evaluators?.[edgeIndex] ?? null
    }

    /**
     * Tests whether the first projected curve of a wire stays away from the last one of the preceding wire.
     * @param {{sameSense?: boolean}} face Orientation of the owning face.
     * @param {{edges: object[], sameSense?: boolean}} previous Preceding wire of the face.
     * @param {{edges: object[], sameSense?: boolean}} bound Wire to test.
     * @param {object} settings Transfer precision of the owning face.
     * @returns {boolean} Whether no end of the preceding curve lies on the circle of the first edge. False for other curves.
     */
    static #startsApart(face, previous, bound, settings) {
        const [last, next] = [previous, bound].map(({ edges, sameSense }, index) => {
            const isReversed = (face.sameSense !== false) !== (sameSense !== false)
            return edges.at(isReversed === (index === 0) ? 0 : -1)
        })
        const circle = AnalyticGeometry.describeCurve(next?.curve)
        if (!last || circle?.type !== 'circle') {
            return false
        }
        // The ends of a curve differ from the vertices of its edge by no more than the precision of the file.
        const margin = Math.max(100 * (Number(settings.repairPrecision ?? settings.modelPrecision) || 0), 1e-3 * circle.radius)
        return [last.start, last.end].every((point) => {
            const offset = Vector3.subtract(point, circle.origin)
            const height = Vector3.dot(offset, circle.zAxis)
            const radius = Math.sqrt(Math.max(Vector3.dot(offset, offset) - height * height, 0))
            return Math.hypot(radius - circle.radius, height) > margin
        })
    }

    /**
     * Projects a forward face wire with edge repair's shared endpoint history and applies its coefficient shifts.
     * Bounds and same-parameter validation both read these retained pcurves before meshing.
     * @param {object} face Face orientation and transferred topology.
     * @param {object} bound Ordered wire of oriented edges.
     * @param {object} surface Spherical support.
     * @param {object} settings Working scale, projection precision and face-local projection context.
     * @returns {object[][]|null} Pcurve endpoint chains in source occurrence order.
     */
    static buildWirePcurves(face, bound, surface, settings) {
        if (!bound.edges?.length) {
            return null
        }
        const chains = []
        const projectionOrder = bound.edges.map((unused, index) => index)
        const reverseWire = (face.sameSense !== false) !== (bound.sameSense !== false)
        if (reverseWire) {
            projectionOrder.reverse()
        }
        for (const edgeIndex of projectionOrder) {
            const edge = bound.edges[edgeIndex]
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (!['line', 'circle', 'bspline_curve'].includes(curve?.type)) {
                return null
            }
            if (curve.type === 'line') {
                const line = describeProjectionLine(edge, settings)
                const evaluator = line && SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(line.sourceCurve, surface, ...line.domain, settings)
                if (!evaluator) {
                    return null
                }
                const parameters = edge.curveMatchesEdgeOrientation === false ? line.domain.toReversed() : line.domain
                chains[edgeIndex] = parameters.map((parameter, index) => ({
                    parameter,
                    position: index === 0 ? edge.start : edge.end,
                    uv: evaluator(parameter),
                    projectedUvEvaluator: evaluator
                }))
                continue
            }
            const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
            const evaluation = curve.type === 'bspline_curve' ? projectBsplineEdgePcurve(edge, curve, surface, settings).evaluation : null
            const parameters = range ? [range.startParameter, range.endParameter] : (evaluation?.pcurve?.domain ?? curve.domain)?.slice()
            if (!parameters || (!range && !evaluation?.pcurve)) {
                return null
            }
            if ((parameters[1] < parameters[0]) !== (edge.curveMatchesEdgeOrientation === false)) {
                parameters.reverse()
            }
            const evaluator = range
                ? SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, ...parameters, settings)
                : SphericalCircleProjection.createSphericalPcurveEvaluator(evaluation.pcurve)
            if (!evaluator) {
                return null
            }
            chains[edgeIndex] = parameters.map((parameter, index) => ({
                parameter,
                position: index === 0 ? edge.start : edge.end,
                uv: evaluator(parameter),
                projectedUvEvaluator: evaluator
            }))
        }
        return fixSphericalWireShifts(bound.edges, chains, surface, settings, reverseWire)
    }
}

const PERIOD = Math.PI * 2

/**
 * Copies and tessellates shell assembly's circular edge intervals at a periodic cut.
 * The stored pcurve basis survives trimming; its coefficients move by a whole
 * period, and each replacement edge receives an independent circular polygon.
 * @param {object[]} samples Original oriented circular polygon.
 * @param {object} edge Edge of the circle, which can be a part of a divided edge.
 * @param {object} circle Source circle descriptor.
 * @param {object} surface Spherical support.
 * @param {number|null} seam shell assembly's lower U grid coordinate, or null for a wire that no seam of this face divides.
 * @param {object} settings Transfer and deflection settings.
 * @param {object|null} [later=null] Subsequent shell-owner replacements.
 * @returns {{samples: object[], reversed: boolean}[]} Stored replacement polygons in traversal order.
 */
function splitPeriodicSphericalCircle(samples, edge, circle, surface, seam, settings, later = null) {
    const physical = resolveSphericalCircleIntervals(samples, edge, seam, surface, settings, later)
    const { reversed } = physical
    const scale = Number(settings.lengthUnitScale) || 1
    const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
    return physical.pieces.map(({ sourceDomain: [sourceFirst, sourceLast], domain: [first, last], pcurve, vertices, shift, wasCut }) => {
        if (!wasCut && shift === 0) {
            // An uncut edge keeps its original polygon and adaptor history.
            return { reversed, samples: reversed ? samples.toReversed() : samples }
        }
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
        const stored = evaluator.surfacePcurve
        /**
         * Evaluates local position evaluation at actual trim boundaries and the cache inside.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Evaluated [u, v] coordinates on the owning support.
         */
        const evaluateUv = (parameter) =>
            stored.type === 'line' ? evaluator(parameter) : BsplineCurve.evaluateAdaptorPoint(stored, parameter, [first, last]).slice(0, 2)
        let parameters
        if (!wasCut) {
            parameters = NumericOrder.ascending(samples.map((sample) => sample.parameter))
        } else {
            // Wire splitting along a line creates independent topological edges. The faces on both sides mesh the same parts.
            parameters = SphericalCircleTransfer.readSharedParameters(edge, circle, [first, last], settings)
        }
        if (!parameters) {
            // Each part has its own endpoint deflection.
            const [start, end] = vertices
            const childSettings = resolveEdgeEndpointDeflectionSettings({ start, end }, circle, settings, [first, last])
            const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, last - first, childSettings)
            const step = (last - first) / count
            parameters = []
            for (let index = 0, parameter = first; index < count; index += 1, parameter += step) {
                parameters.push(parameter)
            }
            parameters.push(last)
            parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, circle, surface, childSettings, {
                evaluation: { evaluateUv: evaluator.evaluateRaw }
            })
        }
        return {
            reversed,
            samples: parameters.map((parameter) => {
                const sourceParameter = parameter === first ? sourceFirst : parameter === last ? sourceLast : parameter
                const originalSample = samples.find((sample) => sample.parameter === sourceParameter)
                let position = parameter === first ? vertices[0] : parameter === last ? vertices[1] : originalSample?.position
                if (!position) {
                    position = AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                    WorkingPoint.retain(position, AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter), scale)
                }
                return {
                    position,
                    uv: evaluateUv(parameter),
                    parameter,
                    projectedUvEvaluator: evaluator,
                    compositionLineParameter: physical.intersections.find((entry) => entry.parameter === sourceParameter)?.lineParameter
                }
            })
        }
    })
}

/**
 * Transfers shell assembly's intersection ranges and placed pcurve copies before edge discretization.
 * Both incident faces read these coefficients irrespective of their meshing deflection.
 * @param {object[]} samples Oriented samples or endpoints carrying the original stored curve.
 * @param {object} edge Edge of these samples, which can be a part of a divided edge.
 * @param {number|null} seam Periodic grid lower bound, or null for a wire that no seam of this face divides.
 * @param {object} surface Spherical support in source units.
 * @param {object} settings Transfer scale and precision.
 * @param {object|null} [later=null] Subsequent shell-owner replacements.
 * @returns {object} Source intersections and transferred children in traversal order.
 */
export function resolveSphericalCircleIntervals(samples, edge, seam, surface, settings, later = null) {
    const original = samples[0].projectedUvEvaluator.surfacePcurve
    const domain = [samples[0].parameter, samples.at(-1).parameter].sort((a, b) => a - b)
    const reversed = samples[0].parameter > samples.at(-1).parameter
    const crossings = seam === null ? [] : CylinderSplineCuts.resolvePeriodicPcurveIntersections(original, domain, seam)
    const positions = new Map([[samples[0].parameter, samples[0].position], [samples.at(-1).parameter, samples.at(-1).position]])
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const intersections = crossings.map((crossing) => {
        // Shell assembly creates the cut vertex on the surface before translating the new pcurves.
        const { parameter } = crossing
        const uv = samples[0].projectedUvEvaluator.evaluateRaw(parameter)
        const position = AnalyticGeometry.evaluateSurface(surface, uv).position
        const end = parameter - domain[0] < domain[1] - parameter ? domain[0] : domain[1]
        const vertex = { parameter: end, position: positions.get(end) }
        if (reusesEnd(edge, AnalyticGeometry.describeCurve(edge.curve), vertex, { parameter, position }, settings)) {
            return { ...crossing, parameter: end }
        }
        WorkingPoint.retain(position, AnalyticGeometry.evaluateSurface(workingSurface, uv).position, scale)
        positions.set(parameter, position)
        return crossing
    })
    const cuts = [...domain, ...intersections.map((entry) => entry.parameter)].sort((a, b) => a - b)
    const unique = cuts.filter((value, index) => index === 0 || value - cuts[index - 1] > 1e-9)
    const intervals = unique.slice(1).map((last, index) => [unique[index], last])
    let pieces = intervals.map(([sourceFirst, sourceLast]) => {
        // Wire splitting passes fractional parameters through edge range copy.
        // The copied range controls tessellation, while the original intersection
        // still identifies the shared vertex and its line parameter.
        const copied =
            intervals.length > 1
                ? PeriodicReplacementRange.copyPeriodicPcurveRange(original, domain, [sourceFirst, sourceLast], PERIOD)
                : { domain: [sourceFirst, sourceLast], pcurve: original }
        const [first, last] = copied.domain
        const pcurve = { ...copied.pcurve, domain: [first, last] }
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
        const middleU = evaluator.evaluateRaw(0.5 * (first + last))[0]
        const difference = seam === null ? 0 : middleU - (seam + PERIOD / 2)
        const shift =
            Math.abs(difference) <= PERIOD / 2 ? 0 : (difference > 0 ? -PERIOD : PERIOD) * Math.floor(Math.abs(difference) / PERIOD + 0.5)
        if (shift) {
            evaluator.translate([shift, 0])
        }
        return {
            sourceDomain: [sourceFirst, sourceLast],
            domain: [first, last],
            vertices: [positions.get(sourceFirst), positions.get(sourceLast)],
            pcurve: evaluator.surfacePcurve,
            shift,
            wasCut: intervals.length > 1
        }
    })
    pieces = PeriodicReplacementRange.applyCircleRangeReplacements(pieces, later)
    return { reversed, intersections, positions, pieces: reversed ? pieces.reverse() : pieces }
}

/**
 * Moves a piece of a wire by whole turns.
 * @param {{samples: object[], reversed: boolean}} piece Placed piece with the samples and the curve that it shares with other readers.
 * @param {number} shift Distance in U.
 * @returns {{samples: object[], reversed: boolean}} Copy of the piece at the other place.
 */
function movePiece(piece, shift) {
    const samples = piece.samples.map((sample) => ({ ...sample, uv: sample.uv.slice() }))
    if (samples[0].pcurve) {
        CylinderBoundaryPcurves.translateOrderedPcurveChain(samples, shift)
    } else {
        const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(samples[0].projectedUvEvaluator.surfacePcurve)
        evaluator.translate([shift, 0])
        for (const sample of samples) {
            sample.uv[0] += shift
            sample.projectedUvEvaluator = evaluator
        }
    }
    return { ...piece, samples }
}

/**
 * Connects the pieces of a wire beside the patch wherever the wire crosses the seam line and comes back. A wire close to a pole can
 * cross the line several times, or touch it at a vertex. The seam runs to the pole only from the place next to it.
 * @param {{samples: object[], reversed: boolean}[]} pieces Placed pieces in traversal order. Pieces that move are replaced.
 * @param {number} poleV Latitude of the pole that the wire surrounds.
 * @param {number} seam Longitude of the seam line.
 * @returns {boolean} Whether a piece now lies beside the patch.
 */
function joinReturningPieces(pieces, poleV, seam) {
    const ends = pieces.map(({ samples, reversed }) => (reversed ? [samples.at(-1).uv, samples[0].uv] : [samples[0].uv, samples.at(-1).uv]))
    const places = [...ends.keys()].filter((index) => {
        const distance = ends[index][1][0] - seam
        return Math.abs(distance - PERIOD * Math.round(distance / PERIOD)) < 1e-7
    })
    if (places.length < 2) {
        return false
    }
    const distances = places.map((index) => Math.abs(ends[index][1][1] - poleV))
    const last = places[distances.indexOf(Math.min(...distances))]
    // The wire leads around a northern pole along growing longitudes.
    let longitude = seam + (poleV > 0 ? 0 : PERIOD)
    let hasMoved = false
    for (let step = 1; step <= pieces.length; step += 1) {
        const index = (last + step) % pieces.length
        const [start, end] = ends[index]
        // Every piece starts where the preceding one ends.
        const shift = PERIOD * Math.round((longitude - start[0]) / PERIOD)
        if (shift) {
            pieces[index] = movePiece(pieces[index], shift)
            hasMoved = true
        }
        longitude = end[0] + shift
    }
    return hasMoved
}

/**
 * Composes open circular and B-spline sphere wires from their stored pcurves.
 * Shell assembly cuts each physical curve before discretization and allocates both
 * occurrences of the shared pole seam together, independently of classifier traversal.
 * @param {object} face Original single-bound face.
 * @param {object} surface Spherical support.
 * @param {object} settings Transfer and meshing settings.
 * @param {object[][]} chains Original source-oriented pcurve polygons before mesh healing.
 * @returns {object[]} Classifier loop carrying physical frontier chains, or an unsupported wire.
 */
export function buildPeriodicSphericalWire(face, surface, settings, chains) {
    if (!chains?.length || chains.some((chain) => !chain[0]?.projectedUvEvaluator)) {
        return []
    }
    const reverseWire = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    const order = chains.map((unused, index) => index)
    if (reverseWire) {
        order.reverse()
    }
    const winding = order.reduce((sum, index) => {
        const chain = chains[index]
        return sum + (chain.at(-1).uv[0] - chain[0].uv[0]) * (reverseWire ? -1 : 1)
    }, 0)
    if (Math.abs(Math.abs(winding) - PERIOD) >= 0.1 * PERIOD) {
        return []
    }
    const rangeU = SphericalPoleSeam.resolveWirePoleSeamRange(order.map((index) => {
        const chain = chains[index]
        return chain[0].projectedUvEvaluator.evaluateRaw(chain[reverseWire ? 0 : chain.length - 1].parameter)[0]
    }))
    const seam = rangeU[0]
    const pieces = order.flatMap((index) => {
        const edge = face.bounds[0].edges[index]
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const oriented = reverseWire ? chains[index].toReversed() : chains[index]
        if (curve.type === 'circle') {
            const later = SphericalCircleTransfer.resolveLaterSphericalCircleReplacements(edge, curve, face.id, settings)
            return splitPeriodicSphericalCircle(oriented, edge, curve, surface, seam, settings, later).map((piece) => ({
                ...piece,
                edge,
                curve
            }))
        }
        const reversed = oriented[0].parameter > oriented.at(-1).parameter
        const samples = oriented.toSorted((first, last) => first.parameter - last.parameter).map((sample) => ({
            ...sample,
            pcurve: sample.projectedUvEvaluator.surfacePcurve
        }))
        const chain = { edge, curve, reversed, samples, domain: [samples[0].parameter, samples.at(-1).parameter] }
        return CylinderSplineCuts.splitPeriodicCylinderSplineChain(chain, seam, surface, settings) ?? []
    })
    if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_PERIODIC_FACE_ID === String(face.id)) {
        console.error('TRACE_SPHERICAL_PERIODIC_PIECES', JSON.stringify({ faceId: face.id, winding, seam,
            pieces: pieces.map((piece) => ({ reversed: piece.reversed,
                endpoints: [piece.samples[0].uv, piece.samples.at(-1).uv],
                domain: [piece.samples[0].parameter, piece.samples.at(-1).parameter] })) }))
    }
    if (!pieces.length) {
        return []
    }
    const poleV = (Math.sign(winding) * Math.PI) / 2
    const isBesidePatch = joinReturningPieces(pieces, poleV, seam)
    const physical = []
    const classifier = []
    let inserted = false
    for (const [index, piece] of pieces.entries()) {
        physical.push(piece)
        classifier.push(piece)
        const next = pieces[(index + 1) % pieces.length]
        const end = piece.samples[piece.reversed ? 0 : piece.samples.length - 1]
        const start = next.samples[next.reversed ? next.samples.length - 1 : 0]
        if (Math.abs(Math.abs(end.uv[0] - start.uv[0]) - PERIOD) >= 1e-7) {
            continue
        }
        const meridian = buildSphericalPoleMeridian(surface, settings, seam, end, start, poleV, rangeU)
        if (!meridian) {
            return []
        }
        physical.push(...meridian.physical)
        classifier.push(...meridian.classifier)
        inserted = true
    }
    if (!inserted) {
        return []
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(classifier)
    classifier.forEach((chain, index) => { chain.samples = healed[index].samples })
    const boundary = classifier.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1))
    let uDomain = rangeU
    if (isBesidePatch) {
        const boundaryUs = boundary.map(({ uv }) => uv[0])
        uDomain = [Math.min(rangeU[0], LongLists.minimum(boundaryUs)), Math.max(rangeU[1], LongLists.maximum(boundaryUs))]
    }
    Object.defineProperty(boundary, 'surfaceDomain', { value: { uDomain, vDomain: [-Math.PI / 2, Math.PI / 2] } })
    Object.defineProperty(boundary, 'computedFrontierChains', { value: physical })
    Object.defineProperty(boundary, 'classifierChains', { value: classifier })
    return boundary
}

/**
 * Applies a mixed circular/B-spline spherical trim using the stored pcurves and range nodes.
 *
 * The same boundary pipeline applies independently of the number of retained edge samples.
 * Node insertion determines the surviving candidates and frontier connectivity.
 * @param {object} face Single-wire spherical face.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing and projection settings.
 * @param {object[]|null} [preparedBoundary=null] Previously healed classifier boundary.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sample or an empty result.
 */
export function sampleMixedSphericalTrim(face, surface, settings, preparedBoundary = null) {
    if (SphericalEdgeAmplification.hasSphericalAmplificationFailure(face, settings)) {
        return PlanarGeometry.createEmptySample()
    }
    const boundary = preparedBoundary ?? buildMixedSphericalTrimBoundary(face, surface, settings)
    if (boundary.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    const naturalBoundary = sampleSphericalNaturalBoundary(face, surface, settings, boundary)
    if (naturalBoundary) {
        return naturalBoundary
    }
    surface = boundary.surfaceDomain ? { ...surface, ...boundary.surfaceDomain } : surface
    const boundaryUvs = boundary.map((sample) => sample.uv)
    const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings)
    if (!interiorUvs) {
        return PlanarGeometry.createEmptySample()
    }
    const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, boundaryUvs, settings)
    const allocated = allocateSurfaceFrontier(boundary.computedFrontierChains, geometryScale)
    const frontier = allocated?.samples ?? boundary
    const traceMesh = globalThis.process?.env?.TRACE_CAD_SPHERICAL_MIXED_MESH_FACE_ID === String(face.id)
    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
        frontier.map((sample) => sample.uv),
        interiorUvs,
        {
            constraintMode: 'replay',
            retainReplayState: traceMesh,
            // Delaunay triangulation heap-sorts the initial frontier by U + V.
            boundaryInsertionOrder: 'sum',
            geometryScale,
            interiorInsertionOrder: 'sum',
            preserveReplayTriangleOrder: true,
            constraintEdges: allocated?.links,
            constraintBoundaryEdges: allocated?.links,
            debugBoundaryReplay: traceMesh,
            collectReplayOutcomes: traceMesh,
            collectReplayDetails: traceMesh
        }
    )
    if (traceMesh) {
        console.error(
            'TRACE_SPHERICAL_MIXED_MESH',
            JSON.stringify({
                faceId: face.id,
                boundary,
                interiorUvs,
                geometryScale,
                surface,
                scale: settings.lengthUnitScale,
                frontier: frontier.map((sample) => ({
                    parameter: sample.parameter,
                    position: sample.position,
                    uv: sample.uv,
                    working: WorkingPoint.read(sample.position, Number(settings.lengthUnitScale) || 1)
                })),
                triangulation,
                chains: boundary.computedFrontierChains?.map((chain) => ({
                    id: chain.edge?.id,
                    reversed: chain.reversed,
                    pcurve: chain.samples[0]?.pcurve ?? chain.evaluateUv?.surfacePcurve,
                    samples: chain.samples.map((sample) => ({ parameter: sample.parameter, uv: sample.uv }))
                }))
            })
        )
    }
    const retained = SphericalTriangles.collectReplayNodes(triangulation, frontier.length)
    const scale = Number(settings.lengthUnitScale) || 1
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingUnitPositions = retained.positions.map((uv, index) =>
        frontier[index]
            ? (WorkingPoint.read(frontier[index].position, scale) ?? frontier[index].position.map((value) => value * scale))
            : AnalyticGeometry.evaluateSurface(workingSurface, retained.nodeEvaluationUvs?.[index] ?? uv).position
    )
    const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(
        surface,
        face.sameSense,
        frontier,
        retained,
        null,
        // Mesh generation identifies pole branches by UV, even at coincident XYZ.
        // Keep the allocated nodes and the parametric winding through serialization.
        { triangleOrientation: 'parametric-winding', preserveVertices: true }
    )
    // Mesh generation binds all frontier slots before triangle traversal appends live
    // interiors. A later cavity can leave a registered boundary node unused.
    return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: frontier.length }
}

/**
 * Builds the healed classifier frontier for one mixed spherical wire.
 *
 * Wire repair translates whole stored pcurves across periodic seams. Mesh repair then
 * copies the closest neighboring endpoint UVs in face-oriented wire order. Finally,
 * Wire point collection excludes each oriented chain's final point;
 * this healed frontier also supplies the range splitter's bounds.
 * @param {object} face Single-wire face descriptor.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Meshing and projection settings.
 * @returns {{position: number[], uv: number[]}[]} Classifier loop.
 */
export function buildMixedSphericalTrimBoundary(face, surface, settings) {
    const edges = face?.bounds?.[0]?.edges ?? []
    if (
        surface?.type !== 'sphere' ||
        face?.bounds?.length !== 1 ||
        edges.length === 0 ||
        edges.some((edge) => !['LINE', 'CIRCLE', 'B_SPLINE_CURVE_WITH_KNOTS'].includes(edge.curveType))
    ) {
        return []
    }

    const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    const chains = []
    const projectionOrder = edges.map((unused, index) => index)
    if ((face.sameSense !== false) !== (face.bounds[0].sameSense !== false)) {
        projectionOrder.reverse()
    }
    for (const edgeIndex of projectionOrder) {
        const edge = edges[edgeIndex]
        if (edge.curveType === 'LINE') {
            const line = describeProjectionLine(edge, projectionSettings)
            const evaluator =
                line && SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(line.sourceCurve, surface, ...line.domain, projectionSettings)
            chains[edgeIndex] = evaluator
                ? sampleProjectedLineEdge(edge, surface, projectionSettings, evaluator.surfacePcurve, { evaluator })
                : []
            continue
        }
        if (edge.curveType === 'CIRCLE') {
            chains[edgeIndex] = SphericalCircleProjection.sampleProjectedCircleEdgeSamples(
                edge,
                AnalyticGeometry.describeCurve(edge.curve),
                surface,
                projectionSettings
            )
            continue
        }
        const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, projectionSettings)
        const pcurve = samples[0]?.pcurve
        if (pcurve) {
            const evaluator = SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
            for (const sample of samples) {
                sample.projectedUvEvaluator = evaluator
            }
        }
        chains[edgeIndex] = samples
    }
    if (chains.some((chain) => chain.length < 2)) {
        return []
    }
    const isReversed = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    return joinSphericalWire(face, fixSphericalWireShifts(edges, chains, surface, settings, isReversed), surface, settings)
}

/**
 * Orders and heals the projected edges of a wire and adds the edges between the branches of a pole.
 * @param {object} face Face with a single wire.
 * @param {object[][]} chains Samples of every edge of this wire, in the direction of the edge.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Working precision and unit scale.
 * @returns {{position: number[], uv: number[]}[]} Classifier loop with its physical chains, or an empty loop when the edges do not meet.
 */
function joinSphericalWire(face, chains, surface, settings) {
    const { edges } = face.bounds[0]
    const wireReversed = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    const orientedChains = wireReversed
        ? chains
              .slice()
              .reverse()
              .map((chain) => chain.slice().reverse())
        : chains
    const sourceEdgeByChain = new Map(orientedChains.map((chain, index) => [chain, edges[wireReversed ? edges.length - 1 - index : index]]))
    const faceChains =
        face.bounds[0].publishedWireSurfaceType === 'plane'
            ? orientedChains
            : SphericalWireHealing.insertDegeneratedEdges(orientedChains, surface, settings)
    // Wire validation sums the raw oriented pcurve deltas before meshing heals
    // shared endpoints. A full period identifies a missing pole seam, not a closed lune.
    const wireUDelta = faceChains.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
    const ordered = EdgeSampleChainUtils.orderConnectedWire(faceChains)
    if (ordered.length !== faceChains.length) {
        return []
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(ordered)
    const boundary = PlanarGeometry.orientLoopSamples(
        healed.flatMap((chain) => chain.samples.slice(0, -1)),
        1
    )
    Object.defineProperty(boundary, 'wireUDelta', { value: wireUDelta })
    Object.defineProperty(boundary, 'projectedChains', { value: chains })
    Object.defineProperty(boundary, 'retainedPhysicalChains', { value: healed.map((chain) => chain.samples) })
    // Mesh generation allocates every physical edge, including topology repair's generated
    // pole bridge. Classifier traversal cannot replace stored pcurve allocation:
    // reversing a circular edge changes its link IDs and later element order.
    const frontierChains = buildSurfaceFrontierChains(faceChains, healed, sourceEdgeByChain)
    Object.defineProperty(boundary, 'computedFrontierChains', { value: frontierChains })
    if (faceChains.length === edges.length) {
        // Wire intersection refinement requires original edge evaluators.
        Object.defineProperty(boundary, 'checkerChains', { value: frontierChains })
    }
    if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_MIXED === '1') {
        console.error(
            'TRACE_SPHERICAL_MIXED',
            JSON.stringify({
                faceId: face.id,
                wireUDelta,
                chains: healed.map((chain) => chain.samples.map((sample) => ({ uv: sample.uv, parameter: sample.parameter })))
            })
        )
    }
    return boundary
}

/**
 * Divides the projected circles of a wire at the seams of the faces behind this one. No seam of the face itself divides the wire.
 * @param {object} face Face with a single wire that does not lead around a pole.
 * @param {object[]} boundary Joined wire with the projected samples of its edges.
 * @param {object} surface Spherical support surface.
 * @param {object} settings Shared face owners, transfer precision and meshing budget.
 * @returns {{face: object, boundary: object[]}} Face with an edge for every part and its joined wire, or both unchanged.
 */
function divideByLaterFaces(face, boundary, surface, settings) {
    const [bound] = face.bounds
    const edges = []
    const chains = []
    for (const [index, edge] of bound.edges.entries()) {
        const samples = boundary.projectedChains[index]
        const circle = edge.curveType === 'CIRCLE' ? AnalyticGeometry.describeCurve(edge.curve) : null
        const later = circle && SphericalCircleTransfer.resolveLaterSphericalCircleReplacements(edge, circle, face.id, settings)
        const parts = later
            ? splitPeriodicSphericalCircle(samples, edge, circle, surface, null, settings, later)
            : [{ samples, reversed: false }]
        for (const part of parts) {
            edges.push(edge)
            chains.push(part.reversed ? part.samples.toReversed() : part.samples)
        }
    }
    if (edges.length === bound.edges.length) {
        return { face, boundary }
    }
    const divided = { ...face, bounds: [{ ...bound, edges }] }
    return { face: divided, boundary: joinSphericalWire(divided, chains, surface, settings) }
}

/**
 * Samples a mixed spherical trim with the classifier or its missing periodic seam.
 *
 * Wire validation requests a pole seam only when the oriented pcurve deltas span
 * one full period within ten percent. Closed mixed wires use the ordinary sphere range
 * splitter independently of how their topological edges are represented.
 *
 * The seams of the other faces divide the shared circles as well. Those of the faces before this one do it before the circles are
 * projected, those of the faces behind it afterwards.
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical surface descriptor.
 * @param {object} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sample or empty result.
 */
export function sampleMixedBoundarySphericalCapPatch(face, surface, settings) {
    if (face?.bounds?.length !== 1 || SphericalEdgeAmplification.hasSphericalAmplificationFailure(face, settings)) {
        return PlanarGeometry.createEmptySample()
    }
    const divided = SphericalCircleTransfer.divideByEarlierFaces(face, settings)
    const boundary = buildMixedSphericalTrimBoundary(divided, surface, settings)
    if (boundary.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    if (Math.abs(Math.abs(boundary.wireUDelta) - PERIOD) < 0.1 * PERIOD) {
        const periodicBoundary = buildPeriodicSphericalWire(divided, surface, settings, boundary.projectedChains)
        return periodicBoundary.length
            ? sampleMixedSphericalTrim(divided, surface, settings, periodicBoundary)
            : PlanarGeometry.createEmptySample()
    }
    const parts = divideByLaterFaces(divided, boundary, surface, settings)
    return sampleMixedSphericalTrim(parts.face, surface, settings, parts.boundary)
}
