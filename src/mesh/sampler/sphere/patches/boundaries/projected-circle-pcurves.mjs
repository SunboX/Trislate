import { SphericalEdgeAmplification } from '../../edge-amplification.mjs'
import { CircularOwnerSplits } from '../../../pcurves/circular-owner-surface-splits.mjs'
import { StraightPcurve } from '../../../bspline/projected-pcurves/straight-pcurve.mjs'
import { TangentialDeflection } from '../../../bspline/rails/tangential-deflection.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { PcurveInterpolation } from '../../../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { BsplinePcurveWalk } from '../../../bspline/projected-pcurves/projection-walk.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { SphericalProjectionContext } from './projection-context.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { CircularRailSampling } from '../../../bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../../../bspline/projected-pcurves/iso-pcurve.mjs'
import { CurveGeometry } from '../../../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveEdgeEndpointDeflectionSettings } from '../../../sampling/edge-endpoint-deflection.mjs'

import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import { transferCurveGeometry } from '../../../../../brep/transfer/parametric-edge-transfer.mjs'
import { retainPcurveParameters, resolvePcurveParameterBasis } from '../../../pcurves/parameters.mjs'

/** Projects circular boundaries onto spherical supports in parameter space. */
export class SphericalCircleProjection {
    static #PROJECTED_CURVE_SAMPLE_COUNT = 23

    /**
     * Samples one generated circle-on-sphere pcurve at the retained edge parameters.
     *
     * curve projection onto a surface first tries an analytic 2D line. For the remaining
     * circles it projects a 23-point source lattice, repairs any spherical singular endpoint through
     * projection at a surface singularity, and interpolates the resulting UV walk. Replaying
     * those stages preserves the UV branch used by adjacent edges at a pole.
     *
     * @param {object} edge Oriented circular edge descriptor.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical support surface.
     * @param {number[]} parameters Retained source-curve parameters in edge order.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @param {Function} [project] Circle projector belonging to this transferred wire.
     * @returns {{position: number[], uv: number[], parameter: number}[]} Ordered edge samples.
     */
    static sampleProjectedCircleEdge(
        edge,
        circle,
        surface,
        parameters,
        settings,
        project = SphericalCircleProjection.buildProjectedCircleUvEvaluator
    ) {
        if (surface?.type !== 'sphere' || circle?.type !== 'circle' || parameters.length < 2) {
            return []
        }

        const startParameter = Math.min(parameters[0], parameters.at(-1))
        const endParameter = Math.max(parameters[0], parameters.at(-1))
        const evaluateUv = project(circle, surface, startParameter, endParameter, settings)
        if (!evaluateUv) {
            return []
        }

        const tolerance = SphericalCircleProjection.#resolveSphericalProjectionTolerance(surface, settings)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingCircle = { ...circle, origin: circle.origin.map((value) => value * scale), radius: circle.radius * scale }
        return parameters.map((parameter, index) => {
            const uv = evaluateUv(parameter)
            const sourcePosition =
                index === 0 ? edge.start : index === parameters.length - 1 ? edge.end : AnalyticGeometry.evaluateCirclePoint(circle, parameter)
            const position = SphericalCircleProjection.#resolveSphericalSingularStoredPosition(surface, sourcePosition, tolerance)
            // Curve tessellation evaluates the transferred circle, while its first
            // and last points retain the independently transferred vertices.
            const workingPoint =
                index === 0 || index === parameters.length - 1
                    ? (WorkingPoint.read(sourcePosition, scale) ?? sourcePosition.map((value) => value * scale))
                    : AnalyticGeometry.evaluateCirclePoint(workingCircle, parameter)
            WorkingPoint.retain(position, workingPoint, scale)
            return {
                position,
                uv,
                parameter,
                projectedUvEvaluator: evaluateUv
            }
        })
    }

    /**
     * Builds the generated UV evaluator for one oriented circle-on-sphere interval.
     *
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical support surface.
     * @param {number} startParameter First source parameter.
     * @param {number} endParameter Last source parameter.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @returns {((parameter: number) => number[])|null} Ordered pcurve evaluator.
     */
    static buildProjectedCircleUvEvaluator(circle, surface, startParameter, endParameter, settings) {
        if (surface?.type !== 'sphere' || circle?.type !== 'circle') {
            return null
        }
        return SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(circle, surface, startParameter, endParameter, settings)
    }

    /**
     * Projects an analytic circle or line with pcurve construction's endpoint and singularity handling.
     * @param {object} circle Analytic curve with physical line parameterization when linear.
     * @param {object} surface Spherical support.
     * @param {number} startParameter First retained curve parameter.
     * @param {number} endParameter Last retained curve parameter.
     * @param {object} settings Transfer precision and shared endpoint cache.
     * @returns {Function|null} Retained pcurve evaluator.
     */
    static buildProjectedAnalyticUvEvaluator(circle, surface, startParameter, endParameter, settings) {
        if (surface?.type !== 'sphere' || !['circle', 'line'].includes(circle?.type) || endParameter === startParameter) {
            return null
        }

        const parameterScale = Number(settings.lengthUnitScale) || 1
        if (circle.type === 'line' && parameterScale !== 1) {
            // Project and refine physical line parameters after STEP length transfer.
            // Dividing and multiplying source parameters changes line nodes.
            const workingCurve = transferCurveGeometry(circle, parameterScale)
            delete workingCurve.stepDirection
            delete workingCurve.vectorMagnitude
            workingCurve.projectionWorkingGeometry = true
            const range = circle.workingParameterRange ?? [startParameter * parameterScale, endParameter * parameterScale]
            const evaluator = SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(
                workingCurve,
                { ...surface, origin: surface.origin.map((value) => value * parameterScale), radius: surface.radius * parameterScale },
                ...range,
                {
                    ...settings,
                    lengthUnitScale: 1,
                    modelPrecision: settings.modelPrecision * parameterScale,
                    repairPrecision: (settings.repairPrecision ?? settings.modelPrecision) * parameterScale
                }
            )
            return evaluator ? SphericalCircleProjection.createSphericalPcurveEvaluator(retainPcurveParameters(evaluator.surfacePcurve, parameterScale)) : null
        }

        // Projection is performed on the stored increasing 3D curve interval. A reversed
        // topological edge changes traversal order, not the pcurve's knot sequence.
        if (endParameter < startParameter) {
            return SphericalCircleProjection.buildProjectedAnalyticUvEvaluator(circle, surface, endParameter, startParameter, settings)
        }
        const context = settings?.sphericalProjectionContext
        const cacheKey = `${startParameter}:${endParameter}`
        const cached = context?.evaluators.get(circle)?.get(cacheKey)
        if (cached) {
            return cached
        }
        const interpolationSamples = SphericalCircleProjection.#buildProjectedSphericalCircleInterpolationSamples(circle, surface, startParameter, endParameter, settings)
        if (interpolationSamples.length !== SphericalCircleProjection.#PROJECTED_CURVE_SAMPLE_COUNT) {
            return null
        }

        const lineState = {}
        let evaluator = SphericalCircleProjection.#buildProjectedSphericalEndpointLineEvaluator(interpolationSamples, surface, settings, lineState)
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        if (!evaluator) {
            const onIso = SphericalProjectionContext.correctProjectionIsoEndpoints(interpolationSamples, surface, scale)
            const isoparametric = SphericalProjectionContext.retainIsoparametricProjection(interpolationSamples, surface, scale)
            if (!isoparametric) {
                SphericalCircleProjection.#repairProjectedSphericalDegenerateEndpointUvs(interpolationSamples, surface, settings)
            }
            // When line fitting keeps its endpoints, projected curve construction saves the
            // already period-adjusted first point. A fresh projection reads the cache's original hint.
            let cachedUv = onIso[0] ? null : lineState.firstCachedUv
            if (cachedUv && !lineState.recompute) {
                cachedUv = interpolationSamples[0].uv
            }
            SphericalProjectionContext.normalizeProjectionWalk(interpolationSamples, cachedUv)
            evaluator = SphericalCircleProjection.#buildProjectedSphericalCirclePcurveEvaluator(circle, interpolationSamples, startParameter, endParameter, settings)
        }
        if (evaluator && context) {
            SphericalProjectionContext.retainProjectionEndpoints(context, interpolationSamples, scale)
            let evaluators = context.evaluators.get(circle)
            if (!evaluators) {
                context.evaluators.set(circle, (evaluators = new Map()))
            }
            evaluators.set(cacheKey, evaluator)
        }
        return evaluator
    }

    /**
     * Reports whether a point lies on either degenerate boundary of a sphere.
     *
     * @param {object} surface Spherical support surface.
     * @param {number[]} point 3D point.
     * @param {number} tolerance Linear comparison tolerance.
     * @returns {boolean} Whether the point is within tolerance of a spherical pole.
     */
    static isSphericalSingularPoint(surface, point, tolerance) {
        if (surface?.type !== 'sphere' || !Array.isArray(point) || point.length < 3) {
            return false
        }

        return SphericalCircleProjection.#resolveSphericalPole(surface, point, tolerance) !== null
    }

    /**
     * Retains the generated pcurve so wire healing translates its poles before adaptor evaluation.
     * @param {object} source Generated line or B-spline.
     * @returns {Function} Evaluator with a whole-curve U translation operation.
     */
    static createSphericalPcurveEvaluator(source) {
        let pcurve = source
        /**
         * Computes evaluate for projected circle pcurves.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter) =>
            pcurve.type === 'line'
                ? StraightPcurve.evaluateSurfaceCurve(resolvePcurveParameterBasis(pcurve), parameter * (pcurve.parameterUnitScale ?? 1))
                : ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        // UV bounds consumes the stored coefficient hull before mesh endpoint healing.
        // Keep it available after each whole-curve translation without rebuilding the projection.
        // A data property lets all evaluators share one hidden class. An accessor per evaluator would turn each
        // function object into a property dictionary, and every later read of its fields into a generic lookup.
        Object.defineProperty(evaluate, 'surfacePcurve', { value: pcurve, writable: true })
        evaluate.evaluateRaw = (parameter) =>
            pcurve.type === 'line'
                ? StraightPcurve.evaluateSurfaceCurve(resolvePcurveParameterBasis(pcurve), parameter * (pcurve.parameterUnitScale ?? 1))
                : ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
        evaluate.translate = (shift) => {
            if (!shift.some(Boolean)) {
                return
            }
            /**
             * Applies the selected coordinate translation.
             * @param {number[]} point Point used for this evaluation or geometric test.
             * @returns {unknown} Value produced by the current operation.
             */
            const translated = (point) => [point[0] + shift[0], point[1] + shift[1], ...point.slice(2)]
            pcurve =
                pcurve.type === 'line'
                    ? { ...pcurve, origin: translated(pcurve.origin) }
                    : { ...pcurve, controlPoints: pcurve.controlPoints.map(translated) }
            evaluate.surfacePcurve = pcurve
        }
        return evaluate
    }

    /**
     * Samples one spherical circular edge from ordered retained pcurve parameters.
     *
     * @param {object} edge Circular trim edge.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[], parameter: number}[]} Retained pcurve-aware edge samples.
     * @internal
     */
    static sampleProjectedCircleEdgeSamples(edge, circle, surface, settings) {
        const parameters = SphericalCircleProjection.resolveProjectedCircleParameters(edge, circle, surface, settings)
        return SphericalCircleProjection.sampleProjectedCircleEdge(edge, circle, surface, parameters, settings)
    }

    /**
     * Resolves ordered curve-on-surface split parameters for one spherical circular edge.
     *
     * curve tessellator seeds the 3D circular walk with half the requested angular deflection.
     * Each owning pcurve then refines the prefix of that original size in generated meshing order.
     * The spherical gate evaluates the repaired pcurve, which preserves the projected pole endpoints.
     *
     * @param {object} edge Circular trim edge.
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number[]} Retained circle parameters in edge direction.
     * @internal
     */
    static resolveProjectedCircleParameters(edge, circle, surface, settings) {
        const amplified = SphericalEdgeAmplification.resolveSphericalEdgeAmplification(edge, settings)
        if (amplified) {
            return edge.curveMatchesEdgeOrientation === false ? amplified.parameters.toReversed() : amplified.parameters.slice()
        }
        const { startParameter, endParameter } = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, settings)
        // Mesh deflection includes the distance from each retained curve endpoint to its vertex.
        settings = resolveEdgeEndpointDeflectionSettings(edge, circle, settings, [startParameter, endParameter])
        const baseSegmentCount = CircularRailSampling.resolveCurveLevelCircleSegmentCount(circle.radius, Math.abs(endParameter - startParameter), settings)
        const baseParameters = []
        const first = Math.min(startParameter, endParameter)
        const last = Math.max(startParameter, endParameter)
        const step = (last - first) / baseSegmentCount
        for (let index = 0, parameter = first; index < baseSegmentCount; index += 1, parameter += step) {
            baseParameters.push(parameter)
        }
        baseParameters.push(last)
        if (endParameter < startParameter) {
            baseParameters.reverse()
        }

        const evaluateUv = SphericalCircleProjection.buildProjectedCircleUvEvaluator(circle, surface, first, last, settings)
        const sharedParameters = CircularOwnerSplits.refineSharedSphericalCircleParameters(edge, circle, surface, settings, baseParameters, evaluateUv)
        if (sharedParameters) {
            return sharedParameters
        }
        return TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(
            baseParameters,
            circle,
            surface,
            settings,
            evaluateUv
                ? {
                      evaluation: {
                          evaluateUv
                      }
                  }
                : {}
        )
    }

    /**
     * Builds the projected 23-point source lattice used by pcurve generation.
     *
     * @param {object} circle Circle descriptor.
     * @param {object} surface Spherical support surface.
     * @param {number} startParameter First source parameter.
     * @param {number} endParameter Last source parameter.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @returns {{parameter: number, uv: number[], position: number[]}[]} Projected lattice.
     * @private
     */
    static #buildProjectedSphericalCircleInterpolationSamples(circle, surface, startParameter, endParameter, settings) {
        // STEP transfer scales the stored geometry before pcurve construction projects it. Scaling
        // a previously evaluated point changes subtraction and spherical angle rounding.
        const scale = Number(settings?.lengthUnitScale) || 1
        const workingCircle = circle.projectionWorkingGeometry ? circle : transferCurveGeometry(circle, scale)
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const samples = []
        for (let index = 0; index < SphericalCircleProjection.#PROJECTED_CURVE_SAMPLE_COUNT; index += 1) {
            const step = (endParameter - startParameter) / (SphericalCircleProjection.#PROJECTED_CURVE_SAMPLE_COUNT - 1)
            const parameter = index === SphericalCircleProjection.#PROJECTED_CURVE_SAMPLE_COUNT - 1 ? endParameter : startParameter + index * step
            const position = CurveGeometry.evaluatePoint(circle, parameter)
            const workingPosition = CurveGeometry.evaluatePoint(workingCircle, parameter * (circle.type === 'line' ? scale : 1))
            WorkingPoint.retain(position, workingPosition, scale)
            samples.push({
                parameter,
                position,
                uv: AnalyticGeometry.projectToSurface(workingSurface, workingPosition)
            })
        }

        return samples
    }

    /**
     * Runs line fitting on the unrepaired projected endpoints before singularity repair.
     * @param {object[]} samples Uniform source projection samples.
     * @param {object} surface Spherical support.
     * @param {object} settings Projection precision, units and endpoint cache.
     * @param {object} state Receives periodic correction and cache state.
     * @returns {Function|null} Accepted straight pcurve evaluator.
     */
    static #buildProjectedSphericalEndpointLineEvaluator(samples, surface, settings, state) {
        const first = samples[0]
        const last = samples.at(-1)
        const probeSamples = [first, samples[1], samples.at(-2), last]
        const probes = probeSamples.map((sample) => sample.uv.slice())
        const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
        const requested = Number(settings?.repairPrecision ?? settings?.modelPrecision) || 1e-7
        const tolerance = requested * scale > 1 ? 1e-7 / scale : requested
        const cacheToleranceSquared = Math.max(tolerance * tolerance, 1e-14 / (scale * scale))
        let savedIndex = -1
        let savedUv = null
        for (const index of [0, 3, 1, 2]) {
            const cached = settings?.sphericalProjectionContext?.endpoints.find(
                (entry) => SphericalCircleProjection.#squaredDistance3(entry.position, probeSamples[index].position) < cacheToleranceSquared
            )
            if (cached) {
                savedIndex = index
                savedUv = cached.uv
                if (index === 0) {
                    state.firstCachedUv = cached.uv.slice()
                }
            }
        }
        state.recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, SPHERICAL_PERIOD, savedIndex, savedUv?.[0] ?? 0)
        if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_LINE_FIT === '1') {
            console.error(
                'TRACE_SPHERICAL_LINE_FIT',
                JSON.stringify({
                    firstParameter: first.parameter,
                    lastParameter: last.parameter,
                    probes,
                    savedIndex,
                    savedUv,
                    recompute: state.recompute,
                    scale,
                    tolerance
                })
            )
        }
        if (state.recompute) {
            return null
        }
        first.uv = probes[0].slice()
        last.uv = probes[3].slice()
        const span = last.parameter - first.parameter
        if (Math.abs(span) < 1e-9) {
            return null
        }
        const derivative = probes[3].map((value, axis) => (value - probes[0][axis]) / span)
        let regular = true
        const distances = []
        for (const sample of samples) {
            const uv = probes[0].map((value, axis) => value + derivative[axis] * (sample.parameter - first.parameter))
            const evaluated = AnalyticGeometry.evaluateSurface(surface, uv)
            const offset = sample.position.map((value, axis) => value - evaluated.position[axis])
            distances.push(Vector3.dot(offset, offset))
            if (regular) {
                const normalMagnitude = (surface.radius * scale) ** 2 * Math.cos(uv[1])
                if (normalMagnitude * normalMagnitude < 1e-14) {
                    regular = false
                } else {
                    const normal = evaluated.normal
                    const cross = [
                        offset[1] * normal[2] - offset[2] * normal[1],
                        offset[2] * normal[0] - offset[0] * normal[2],
                        offset[0] * normal[1] - offset[1] * normal[0]
                    ]
                    if (Math.sqrt(Vector3.dot(cross, cross)) > tolerance) {
                        return null
                    }
                }
            }
        }
        const toleranceSquared = Math.max(tolerance * tolerance, 1e-14 / (scale * scale))
        const distanceTolerance = Math.max(toleranceSquared, toleranceSquared * 2 * distances[0] * scale * scale)
        if (!regular && distances.slice(1, -1).some((distance) => Math.abs(distance - distances[0]) > distanceTolerance)) {
            return null
        }
        const pcurve = StraightPcurve.buildOrderedPcurve(probes[0], probes[3], first.parameter, last.parameter)
        return SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve)
    }

    /**
     * Builds the stored evaluator used for a non-isoparametric analytic projection.
     *
     * @param {object} curve Source analytic curve.
     * @param {{parameter: number, uv: number[]}[]} samples Dense projected samples.
     * @param {number} startParameter First source parameter.
     * @param {number} endParameter Last source parameter.
     * @param {object} settings Transfer precision and working units.
     * @returns {((parameter: number) => number[])|null} Cubic UV evaluator.
     * @private
     */
    static #buildProjectedSphericalCirclePcurveEvaluator(curve, samples, startParameter, endParameter, settings) {
        const source = { domain: [startParameter, endParameter] }
        const projected = samples.map(({ parameter, uv }) => ({ parameter, uv }))
        const pcurve =
            curve.type === 'line'
                ? PcurveInterpolation.buildInterpolatedPcurve(source, projected, {
                      modelPrecision:
                          (Number(settings.repairPrecision ?? settings.modelPrecision) || 1e-7) * (Number(settings.lengthUnitScale) || 1)
                  })
                : PcurveInterpolation.buildInterpolatedFromSamples(source, projected)
        return pcurve ? SphericalCircleProjection.createSphericalPcurveEvaluator(pcurve) : null
    }

    /**
     * Applies projection at a surface singularity at both ends of a projected walk.
     *
     * A spherical pole has arbitrary U. The solver replaces that coordinate with the closest
     * non-degenerate neighbor's U while retaining the endpoint's projected V value.
     *
     * @param {{position: number[], uv: number[]}[]} samples Projected curve samples.
     * @param {object} surface Spherical support surface.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @returns {void}
     * @private
     */
    static #repairProjectedSphericalDegenerateEndpointUvs(samples, surface, settings) {
        const tolerance = SphericalCircleProjection.#resolveSphericalProjectionTolerance(surface, settings)
        SphericalCircleProjection.#repairProjectedSphericalDegenerateEndpointUv(samples, surface, tolerance, true)
        SphericalCircleProjection.#repairProjectedSphericalDegenerateEndpointUv(samples, surface, tolerance, false)
    }

    /**
     * Repairs one end of a projected spherical curve from its nearest ordinary sample.
     *
     * @param {{position: number[], uv: number[]}[]} samples Projected curve samples.
     * @param {object} surface Spherical support surface.
     * @param {number} tolerance Linear comparison tolerance.
     * @param {boolean} fromStart Whether to scan from the first sample.
     * @returns {void}
     * @private
     */
    static #repairProjectedSphericalDegenerateEndpointUv(samples, surface, tolerance, fromStart) {
        const endpointIndex = fromStart ? 0 : samples.length - 1
        if (!SphericalCircleProjection.isSphericalSingularPoint(surface, samples[endpointIndex].position, tolerance)) {
            return
        }

        const step = fromStart ? 1 : -1
        let neighborIndex = endpointIndex + step
        while (
            neighborIndex >= 0 &&
            neighborIndex < samples.length &&
            SphericalCircleProjection.isSphericalSingularPoint(surface, samples[neighborIndex].position, tolerance)
        ) {
            neighborIndex += step
        }
        if (neighborIndex < 0 || neighborIndex >= samples.length) {
            return
        }

        for (let index = endpointIndex; index !== neighborIndex; index += step) {
            samples[index].uv[0] = samples[neighborIndex].uv[0]
        }
    }

    /**
     * Computes 3D point squared distance without changing arithmetic order.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {unknown[]} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance3(a, b) {
        const x = a[0] - b[0]
        const y = a[1] - b[1]
        const z = a[2] - b[2]
        return x * x + y * y + z * z
    }

    /**
     * Preserves the topological vertex used by at a spherical singularity.
     *
     * The repaired pcurve supplies the pole's UV branch, but meshing still stores the shared
     * topological vertex as its 3D node. Evaluating the almost-pole UV on the analytic sphere moves that
     * vertex by the transfer tolerance and changes every incident triangle area.
     *
     * @param {object} surface Spherical support surface.
     * @param {number[]} sourcePosition Source edge position.
     * @param {number} tolerance Linear comparison tolerance.
     * @returns {number[]} Stored 3D boundary position.
     * @private
     */
    static #resolveSphericalSingularStoredPosition(surface, sourcePosition, tolerance) {
        return SphericalCircleProjection.#resolveSphericalPole(surface, sourcePosition, tolerance) ? sourcePosition.slice() : sourcePosition
    }

    /**
     * Resolves the matching spherical pole and its exact V parameter.
     *
     * @param {object} surface Spherical support surface.
     * @param {number[]} point Candidate 3D point.
     * @param {number} tolerance Linear comparison tolerance.
     * @returns {{position: number[], v: number}|null} Matching pole descriptor.
     * @private
     */
    static #resolveSphericalPole(surface, point, tolerance) {
        const northPosition = surface.origin.map((value, axis) => value + surface.zAxis[axis] * surface.radius)
        const southPosition = surface.origin.map((value, axis) => value - surface.zAxis[axis] * surface.radius)
        const northDistance = SphericalCircleProjection.#distance3(point, northPosition)
        const southDistance = SphericalCircleProjection.#distance3(point, southPosition)
        if (northDistance <= tolerance && northDistance <= southDistance) {
            return { position: northPosition, v: Math.PI / 2 }
        }
        if (southDistance <= tolerance) {
            return { position: southPosition, v: -Math.PI / 2 }
        }
        return null
    }

    /**
     * Resolves the working precision used by curve projection.
     *
     * @param {{radius?: number}} surface Spherical support surface.
     * @param {{modelPrecision?: number}} settings Meshing settings.
     * @returns {number} Linear projection tolerance.
     * @private
     */
    static #resolveSphericalProjectionTolerance(surface, settings) {
        // Wire repair passes its face precision through missing pcurve construction to
        // Projection at a surface singularity.
        return Math.max(
            Number(settings?.repairPrecision ?? settings?.modelPrecision) || 0,
            Math.max(Number(surface?.radius) || 0, 1) * 1e-7,
            1e-9
        )
    }

    /**
     * Computes Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Distance.
     * @private
     */
    static #distance3(first, second) {
        return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    }
}

const SPHERICAL_PERIOD = Math.PI * 2
