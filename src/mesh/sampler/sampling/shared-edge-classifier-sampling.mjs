import { PlanarEdgeAmplification } from '../planar/edge-amplification.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve-evaluation.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { EdgeSamplingSettings } from './edge-settings.mjs'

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
