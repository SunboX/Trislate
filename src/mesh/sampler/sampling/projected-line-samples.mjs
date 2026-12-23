import { Hyperbola, Parabola } from '../../../brep/surfaces/analytic/conics.mjs'
import { NonperiodicConicPcurve } from '../pcurves/analytic-pcurves.mjs'
import { AffineTransform } from '../../../brep/placement/transforms.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveStepNonperiodicConicWorkingRange, TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { SharedBsplineWireHealing } from '../bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { buildRetainedPcurveEvaluation, MeshingPcurveOwner } from '../pcurves/owner-pcurves.mjs'
import { orderMeshingPcurveOwners, resolveFaceRepairSettings } from '../wires/shape-tolerances.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/step-meshing-scope.mjs'
import { resolvePcurveParameterBasis } from '../pcurves/shared-parameters.mjs'
import { NumericOrder } from '../../../runtime/data-utils.mjs'
import { PlanarEdgeAmplification } from '../planar/edge-amplification.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { EdgeSamplingSettings } from './edge-settings.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { GeometryMath } from '../../../brep/surfaces/analytic/vector-utils.mjs'

/**
 * Samples a finite hyperbola or parabola trim with tangential deflection sampling parameters.
 *
 * curve tessellator imposes four retained points on all nondegenerate conics. Hyperbola
 * and parabola trims have no period: negative parameters and reversed orientation remain signed intervals.
 *
 * @param {object} edge Oriented topological edge.
 * @param {object} curve Hyperbola or parabola descriptor in source units.
 * @param {object} settings Edge meshing settings.
 * @returns {number[][]} Sampled points in topological traversal order.
 */
export function sampleNonperiodicConicWithTangentialDeflection(edge, curve, settings) {
    return sampleNonperiodicConicEdgeSamples(edge, curve, settings).map((sample) => sample.position)
}

/**
 * Retains the original tessellator parameter independently of off-curve vertices.
 * @param {object} edge Oriented edge.
 * @param {object} curve Conic in source units.
 * @param {object} settings Meshing context.
 * @returns {{position: number[], parameter: number, workingParameter: number}[]} Source parameters and the retained 3D curve parameters in working units.
 */
export function sampleNonperiodicConicEdgeSamples(edge, curve, settings) {
    const isParabola = curve.type === 'parabola'
    const evaluatePoint = isParabola ? Parabola.point : Hyperbola.point
    const evaluateDerivativeState = isParabola ? Parabola.derivatives : Hyperbola.derivatives
    const workingScale = Math.max(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1), 1e-12)
    const parameterScale = isParabola ? workingScale : 1
    const [firstParameter, lastParameter] = resolveStepNonperiodicConicWorkingRange(edge, curve, workingScale)
    if (!Number.isFinite(firstParameter) || !Number.isFinite(lastParameter)) {
        return []
    }
    if (lastParameter === firstParameter) {
        return [
            { position: edge.start, parameter: firstParameter / parameterScale, workingParameter: firstParameter },
            { position: edge.end, parameter: lastParameter / parameterScale, workingParameter: lastParameter }
        ]
    }

    const workingCurve = {
        ...curve,
        origin: curve.origin.map((component) => component * workingScale),
        domain: curve.domain?.map((parameter) => parameter * parameterScale),
        ...(isParabola
            ? { focalLength: curve.focalLength * workingScale }
            : { majorRadius: curve.majorRadius * workingScale, minorRadius: curve.minorRadius * workingScale })
    }
    const transform = WorkingTangentialCurve.resolveTransform(
        settings?.supportTransform,
        workingScale,
        settings?.workingSurfaceTransform
    )
    const evaluationOptions = {
        minimumPointCount: 4,
        evaluation: {
            coordinatesInWorkingUnits: true,
            derivativesInWorkingUnits: true,
            /** @param {number} parameter Curve parameter. @returns {number[]} Working-space point. */
            evaluatePoint(parameter) {
                const point = evaluatePoint(workingCurve, parameter)
                return transform ? AffineTransform.point(point, transform) : point
            },
            /** @param {number} parameter Curve parameter. @returns {object} Working-space derivative state. */
            evaluateDerivativeState(parameter) {
                const state = evaluateDerivativeState(workingCurve, parameter)
                return transform
                    ? {
                          point: AffineTransform.point(state.point, transform),
                          tangent: transformVector(state.tangent, transform),
                          secondDerivative: transformVector(state.secondDerivative, transform)
                      }
                    : state
            },
            /** @param {number} first Interval start. @param {number} last Interval end. @returns {number[]} Continuity interval. */
            resolveContinuityIntervals(first, last) {
                return [Math.min(first, last), Math.max(first, last)]
            }
        }
    }
    const parameters = TangentialDeflection.resolveBsplineParameters(
        workingCurve,
        firstParameter,
        lastParameter,
        settings,
        evaluationOptions
    )
    const refined = NonperiodicConicPcurve.refineOwnerParameters(edge, curve, parameters, settings)
    return refined.map((parameter, index) => ({
        parameter: parameter / parameterScale,
        workingParameter: parameter,
        position:
            index === 0
                ? edge.start
                : index === refined.length - 1
                  ? edge.end
                  : retainTransferredConicPoint(evaluatePoint(workingCurve, parameter), workingScale)
    }))
}

/**
 * Keeps curve tessellation's transferred point evaluation before conversion into source units.
 * @param {number[]} workingPoint Working point used by the operation.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {number[]} Value.
 */
function retainTransferredConicPoint(workingPoint, scale) {
    return WorkingPoint.retain(
        workingPoint.map((value) => value / scale),
        workingPoint,
        scale
    )
}

/**
 * Applies only the linear part of a placement to a curve derivative.
 *
 * @param {number[]} vector Source derivative.
 * @param {number[][]} transform Affine placement.
 * @returns {number[]} Placed derivative.
 */
function transformVector(vector, transform) {
    return transform.slice(0, 3).map((row) => row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2])
}

/**
 * Shares 3D line midpoint splits contributed by retained B-spline co-owners.
 * Curve tessellator starts with two 3D curve parameters and then visits each
 * stored pcurve, retaining the evolving polygon's original two-node prefix.
 * @param {object} edge Source line occurrence.
 * @param {object} curve Source 3D line descriptor.
 * @param {number[]} domain Working 3D curve interval.
 * @param {object} settings Complete owner map and edge meshing budget.
 * @returns {number[]} Sorted shared surface parameters.
 */
export function resolveSharedLineOwnerParameters(edge, curve, domain, settings) {
    let parameters = domain.slice()
    const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? [])
    for (const owner of owners) {
        if (owner.surface.type !== 'bspline_surface') {
            continue
        }
        const wire = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(owner.boundEdges, settings, BsplineSurfaceWire.sampleRawPcurveChains, {
            projectionOnly: true
        })
        const index = wire?.edges.findIndex((candidate) => candidate.id === edge.id)
        const evaluation = index >= 0 ? buildRetainedPcurveEvaluation(wire.chains[index][0]?.pcurve) : null
        if (!evaluation) {
            continue
        }
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, owner.surface, settings, {
            evaluation,
            initialNodeCount: 2
        })
    }
    return parameters
}

/**
 * Resolves a transferred 3D line and its retained physical parameter interval.
 * @param {object} edge Topological line occurrence.
 * @param {object} settings Transfer units and precision.
 * @returns {object|null} Source/working line geometry and increasing source interval.
 */
export function describeProjectionLine(edge, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (curve?.type !== 'line') {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const transferred = transferParametricEdge(edge, { ...settings, lengthUnitScale: scale }, curve)
    const domain = transferred.range.map((parameter) => parameter / scale).sort((a, b) => a - b)
    return {
        ...transferred,
        sourceCurve: {
            ...curve,
            direction: resolveTransferredLineDirection(curve, scale),
            domain,
            workingParameterRange: transferred.range
        },
        domain,
        scale
    }
}

/**
 * Refines a physical line polygon against its stored curved-surface pcurve.
 * Curve sampling performs a linear two-endpoint walk; segment subdivision
 * subsequently tests the surface chord, independently of the straight 3D curve.
 * @param {object} edge Line occurrence, including transferred endpoint vertices.
 * @param {object} surface Hosting analytic support.
 * @param {object} settings Edge budget and working units.
 * @param {object} pcurve Retained line or interpolated UV curve.
 * @param {{domain?: number[], evaluator?: Function}} [options={}] Copied physical range or retained evaluator.
 * @returns {object[]} Samples in topological edge order.
 */
export function sampleProjectedLineEdge(edge, surface, settings, pcurve, options = {}) {
    const line = describeProjectionLine(edge, settings)
    if (!line || !pcurve) {
        return []
    }
    const domain = options.domain ?? line.domain
    if (!domain.every(Number.isFinite) || domain[1] <= domain[0]) {
        return []
    }
    const evaluateUv = options.evaluator ?? ((parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter))
    const workingParameters = Boolean(pcurve.parameterUnitScale)
    const basis = workingParameters ? resolvePcurveParameterBasis(pcurve) : pcurve
    const evaluateStoredUv = workingParameters ? (parameter) => ProjectedPcurveEvaluation.evaluateUv(basis, parameter) : evaluateUv
    const workingDeflection =
        settings.workingDeflectionSource === settings.linearDeflection
            ? settings.workingLinearDeflection
            : settings.linearDeflection * line.scale
    const splitSettings = workingParameters
        ? TangentialDeflection.workingSplitSettings(settings, line.scale, workingDeflection)
        : settings
    const splitSurface = workingParameters
        ? {
              ...surface,
              origin: surface.origin.map((value) => value * line.scale),
              ...(surface.type === 'torus'
                  ? {
                        majorRadius: surface.majorRadius * line.scale,
                        minorRadius: surface.minorRadius * line.scale
                    }
                  : { radius: surface.radius * line.scale })
          }
        : surface
    const splitDomain = workingParameters
        ? options.domain
            ? domain.map((value) => value * line.scale)
            : NumericOrder.ascending(line.range)
        : domain
    const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
        splitDomain,
        workingParameters ? line.curve : line.sourceCurve,
        splitSurface,
        splitSettings,
        {
            evaluation: { pcurve: basis, evaluateUv: evaluateStoredUv }
        }
    )
    const reversed = edge.curveMatchesEdgeOrientation === false
    const samples = parameters.map((storedParameter, index) => {
        const parameter = workingParameters ? storedParameter / line.scale : storedParameter
        const endpoint = index === 0 || index === parameters.length - 1
        const sourceEndpoint = endpoint ? [edge.start, edge.end][(index === 0) !== reversed ? 0 : 1] : null
        const working = sourceEndpoint
            ? (WorkingPoint.read(sourceEndpoint, line.scale) ?? sourceEndpoint.map((value) => value * line.scale))
            : line.value3d(workingParameters ? storedParameter : parameter * line.scale)
        const position = sourceEndpoint?.slice() ?? working.map((value) => value / line.scale)
        WorkingPoint.retain(position, working, line.scale)
        return { parameter, position, uv: evaluateStoredUv(storedParameter), pcurve, projectedUvEvaluator: options.evaluator }
    })
    return reversed ? samples.reverse() : samples
}

/** Discretizes shared edge geometry for classifiers and adjacent owners. */
export class SharedEdgeSampling {
    /**
     * Samples one B-spline shared by plane and cylinder classifier loops.
     *
     * The mesher stores the retained topological edge once, then evaluates each face-local pcurve for
     * the classifier wire. If a two-edge plane/cylinder lens fails the face-checker pass, the model
     * healer retessellates the shared edge with one-third deflection and the denser edge is reused by
     * neighboring cylindrical faces as well.
     *
     * @param {object} edge B-spline edge descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Retained face-local classifier samples.
     */
    static sampleSharedPlaneCylinderBsplineClassifierEdge(edge, surface, settings) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (!SharedEdgeSampling.#shouldSampleSharedPlaneCylinderBsplineClassifierEdge(edge, curve, surface, settings)) {
            return []
        }

        const resolvedSamplingSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        const startParameter = retainedRange?.[0] ?? StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.start, settings)
        const endParameter = retainedRange?.[1] ?? StepEdgeParameters.projectStepBsplineEdgeParameter(curve, edge.end, settings)
        const baseParameters = TangentialDeflection.resolveBsplineParameters(curve, startParameter, endParameter, resolvedSamplingSettings)
        const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
        const parameters = amplification
            ? startParameter > endParameter
                ? amplification.parameters.slice().reverse()
                : amplification.parameters
            : baseParameters

        const scale = Number(settings.lengthUnitScale) || 1
        const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
        const bounds = [Math.min(...parameters), Math.max(...parameters)]
        return parameters.map((parameter, index) => {
            const curvePoint =
                index === 0
                    ? edge.start
                    : index === parameters.length - 1
                      ? edge.end
                      : SharedEdgeSampling.#evaluateWorkingBsplineClassifierPoint(workingCurve, parameter, bounds, scale)
            const uv = AnalyticGeometry.projectToSurface(surface, curvePoint)
            return {
                position: curvePoint,
                uv,
                parameter
            }
        })
    }

    /**
     * Evaluates a mesh-repair retained edge through the current face's stored pcurve.
     *
     * Edge refinement divides the shared edge deflection by three before
     * rebuilding all affected face wires. The retained 3D parameters therefore survive subsequent
     * face-local pcurve evaluation; recomputing the original tangential walk would lose those nodes.
     *
     * @param {object} edge B-spline edge descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {object} settings Meshing settings with shared owner information.
     * @returns {{position: number[], uv: number[], parameter?: number, pcurve?: object}[]} Retained samples, or an empty list without amplification.
     */
    static sampleAmplifiedBsplineEdgeSamples(edge, surface, settings) {
        if (!PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)) {
            return []
        }
        return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
    }

    /**
     * Samples one shared plane/cylinder B-spline edge as face-local positions.
     *
     * @param {object} edge B-spline edge descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Retained face-local classifier points.
     */
    static sampleSharedPlaneCylinderBsplineClassifierEdgePoints(edge, surface, settings) {
        return SharedEdgeSampling.sampleSharedPlaneCylinderBsplineClassifierEdge(edge, surface, settings).map((sample) => sample.position)
    }

    /**
     * Reports whether one edge is shared by planar and cylindrical classifier faces.
     *
     * @param {object} edge Edge descriptor.
     * @param {object|null} curve Curve descriptor.
     * @param {object|null} surface Current surface descriptor.
     * @param {{edgeOwnerSurfaceTypes?: Map<number, Set<string>>}} settings Meshing settings.
     * @returns {boolean} `true` when shared plane/cylinder classifier replay applies.
     * @private
     */
    static #shouldSampleSharedPlaneCylinderBsplineClassifierEdge(edge, curve, surface, settings) {
        if (
            edge?.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS' ||
            curve?.type !== 'bspline_curve' ||
            (surface?.type !== 'plane' && surface?.type !== 'cylinder')
        ) {
            return false
        }

        const owners = settings?.edgeOwnerSurfaceTypes?.get(edge.id) ?? new Set()
        return owners.has('plane') && owners.has('cylinder')
    }

    /**
     * Evaluates edge discretization's 3D curve adaptor before converting a retained classifier point to source units.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]} bounds Bounds used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number[]} Working B-spline classifier point.
     */
    static #evaluateWorkingBsplineClassifierPoint(curve, parameter, bounds, scale) {
        const point = BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds)
        return WorkingPoint.retain(
            point.map((value) => value / scale),
            point,
            scale
        )
    }
}

/**
 * Retains pcurve deflection refinement splits from analytic co-owners.
 * The pcurve's lifted midpoint controls splitting, while inserted XYZ nodes
 * remain on the authoritative 3D line, even when the two representations differ.
 * @param {object} edge Straight edge occurrence.
 * @param {object} settings Shared edge budget and owner map.
 * @returns {number[][]|null} Shared line polygon, or no supported analytic owner.
 */
export function sampleAnalyticLineOwnerPoints(edge, settings) {
    const owners = orderMeshingPcurveOwners(settings.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter((owner) =>
        ['cylinder', 'cone', 'sphere'].includes(owner.surface?.type)
    )
    if (!owners.length) {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const transfer = transferParametricEdge(edge, settings)
    if (!transfer.curve || transfer.range[0] === transfer.range[1]) {
        return null
    }
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateSplitBudget(settings)
    const deflection =
        Number(edgeSettings.workingDeflectionSource) === Number(edgeSettings.linearDeflection)
            ? edgeSettings.workingLinearDeflection
            : edgeSettings.linearDeflection * scale
    // Deflection calculation reads both physical vertices against
    // the transferred 3D curve endpoints before curve tessellation halves this budget.
    let edgeDeflection = deflection
    for (const [index, parameter] of transfer.range.entries()) {
        const vertex = (index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? edge.start : edge.end
        const workingVertex = WorkingPoint.read(vertex, scale) ?? vertex.map((coordinate) => coordinate * scale)
        edgeDeflection = Math.max(edgeDeflection, Math.sqrt(GeometryMath.pointDistanceSquared(transfer.value3d(parameter), workingVertex)))
    }
    const workingSettings = TangentialDeflection.workingSplitSettings(edgeSettings, scale, edgeDeflection)
    let parameters = transfer.range.slice()
    for (const owner of owners) {
        const split = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, resolveFaceRepairSettings(owner, settings))
        if (split) {
            parameters = split(parameters, transfer.curve, workingSettings, 2)
        }
    }
    if (edge.curveMatchesEdgeOrientation === false) {
        parameters.reverse()
    }
    return parameters.map((parameter, index) => {
        // 3D edge sampling replaces endpoint evaluated points with the physical vertices.
        if (index === 0 || index === parameters.length - 1) {
            return BsplineSampleParameters.retainParameter(index === 0 ? edge.start : edge.end, edge.curve, parameter)
        }
        const working = transfer.value3d(parameter)
        const point = WorkingPoint.retain(working.map((value) => value / scale), working, scale)
        return BsplineSampleParameters.retainParameter(point, edge.curve, parameter)
    })
}
