import { CylinderStoredPcurve } from '../cylinder/stored-pcurve.mjs'
import { ConeEndpointPcurve } from '../cone/generated-endpoint-pcurve.mjs'
import { StepGeometryScope } from '../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CylinderEndpointPcurve } from '../cylinder/generated-endpoint-pcurve.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { EllipsePcurveTransfer } from './prepared-ellipse-pcurve.mjs'
import { EllipseProjections } from './ellipse-projections.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'
import { resolveCylinderBoundaryIsoEndpointUvs } from '../bspline/projected-pcurves/endpoints/cylinder-boundary-iso.mjs'

/** Constructs and evaluates an ellipse pcurve projected to a cylinder. */
export class EllipseCylinderPcurve {
    // Projection sample count seeds analytic curves with 23 points.
    static #PROJECTION_POINT_COUNT = 23

    /**
     * Builds the generated pcurve over one topological ellipse edge's increasing curve range.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} ellipse Ellipse curve descriptor.
     * @param {object} surface Cylindrical or conical support surface.
     * @param {object} [settings={}] Working-unit settings.
     * @param {object|null} [preparedTransfer=null] Original edge transfer requesting a continuation witness.
     * @returns {object|null} Generated B-spline pcurve descriptor.
     */
    static buildProjectedEdgePcurve(edge, ellipse, surface, settings = {}, preparedTransfer = null) {
        if (edge?.curveType !== 'ELLIPSE' || ellipse?.type !== 'ellipse' || !['cylinder', 'cone'].includes(surface?.type)) {
            return null
        }

        const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
        // Topology replacement retains this occurrence's already placed 2D curve while another owner's
        // child endpoints can change the projection walk. Edge discretization reads the former.
        const transferred = CylinderStoredPcurve.readComposedPcurve(edge, surface, settings, domain)
        if (transferred) {
            // Shape traversal reads the already placed curve on a surface of this occurrence.
            // Preserve that owner when exposing its ellipse adaptor to wire meshing.
            const scale = Number(settings.lengthUnitScale) || 1
            return { ...CylinderStoredPcurve.exposePcurve(transferred, scale, domain, edge.composedCylinderPcurve), domain }
        }
        return EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, domain[0], domain[1], settings, preparedTransfer)
    }

    /**
     * Interpolates an ellipse's periodic analytic pcurve using surface projection and band arithmetic.
     * 2D B-spline interpolation obtains endpoint tangents through Lagrange interpolation and factors
     * B-spline curve evaluation's band matrix. Its parameter lattice divides the interval once before multiplication.
     * @param {object} ellipse Analytic ellipse in document coordinates.
     * @param {object} surface Supporting cylinder or cone in document coordinates.
     * @param {number} startParameter Increasing interval start.
     * @param {number} endParameter Increasing interval end.
     * @param {object} [settings={}] Working-unit settings.
     * @param {object|null} [preparedTransfer=null] Receives the result of the original line fitting continuation check.
     * @returns {object|null} Stored B-spline pcurve, or null for an unsupported projection.
     */
    static buildProjectedPcurve(ellipse, surface, startParameter, endParameter, settings = {}, preparedTransfer = null) {
        if (
            !['cylinder', 'cone'].includes(surface?.type) ||
            ellipse?.type !== 'ellipse' ||
            !Number.isFinite(startParameter) ||
            !Number.isFinite(endParameter) ||
            endParameter - startParameter <= 1e-12
        ) {
            return null
        }
        // Curve projection onto a surface generates its 3D curve lattice once for line fitting and interpolation.
        // Only the current import's immutable converted geometry can share these point evaluations.
        const trace = globalThis.process?.env?.TRACE_CAD_PROJECTED_ELLIPSE === '1' ? {} : null
        let cylinderProjection = null
        const owner = StepGeometryScope.descriptorOwner(ellipse)
        const sharesOwner = owner && owner === StepGeometryScope.descriptorOwner(surface) && surface.type === 'cylinder'
        const query =
            surface.type === 'cylinder' && !trace
                ? EllipseProjections.find(ellipse, surface, startParameter, endParameter, settings)
                : null
        const repeated = query && EllipseProjections.repeat(query, preparedTransfer)
        if (repeated) {
            return repeated
        }
        // The lattice captured below is only read by the cylinder projector and the boundary-iso test
        // in this call, before any other projection starts. It can borrow line fitting's retained points.
        const retained = sharesOwner || query ? { readOnlySamples: true, capturesLattice: query !== null } : null
        if (retained && preparedTransfer) {
            retained.preparedTransfer = preparedTransfer
        }
        if (surface.type === 'cone') {
            const line = ConeEndpointPcurve.buildOrderedPcurve(ellipse, surface, settings, [startParameter, endParameter])
            if (line) {
                return line
            }
        } else {
            // Pcurve construction tests line fitting for every source curve, including an
            // ellipse whose projected chord is within transfer precision.
            cylinderProjection = CylinderEndpointPcurve.preparePcurve(ellipse, surface, [startParameter, endParameter], settings, retained, trace)
            if (cylinderProjection?.pcurve) {
                return cylinderProjection.pcurve
            }
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
        const workingEllipse =
            scale === 1
                ? ellipse
                : {
                      ...ellipse,
                      origin: ellipse.origin.map((value) => value * scale),
                      majorRadius: ellipse.majorRadius * scale,
                      minorRadius: ellipse.minorRadius * scale
                  }
        const workingSurface =
            scale === 1 ? surface : { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const prepared = CylinderEndpointPcurve.readPreparedCylinderSamples(
            retained?.samples ? retained : null,
            ellipse,
            scale,
            EllipseCylinderPcurve.#PROJECTION_POINT_COUNT,
            startParameter,
            endParameter,
            false
        )
        const step = (endParameter - startParameter) / (EllipseCylinderPcurve.#PROJECTION_POINT_COUNT - 1)
        const samples = []
        const endpointSeeds = cylinderProjection?.endpointSeeds ?? settings.endpointProjectionSeeds
        const firstEndpointSeed = endpointSeeds?.[0]
        for (let index = 0; index < EllipseCylinderPcurve.#PROJECTION_POINT_COUNT; index += 1) {
            const parameter =
                index === 0 ? startParameter : index === EllipseCylinderPcurve.#PROJECTION_POINT_COUNT - 1 ? endParameter : startParameter + index * step
            const project = surface.type === 'cone' ? ConeEndpointPcurve.projectConeParameters : CylinderEndpointPcurve.projectCylinderParameters
            const uv = project(workingSurface, prepared ? prepared[index].point : AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
            if (EllipseCylinderPcurve.#hasNonFiniteCoordinate(uv)) {
                return null
            }
            samples.push({ parameter, uv })
        }
        // line fitting probes the two endpoints and their adjacent stations first. When
        // periodic repair does not request recomputation, the projection walk reuses its
        // endpoint values, including the cached upper representative of a seam.
        if (cylinderProjection) {
            if (!cylinderProjection.recompute) {
                const endpoints = cylinderProjection.endpoints.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale])
                samples[0].uv = endpoints[0]
                samples.at(-1).uv = endpoints[1]
            }
        } else {
            const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map(({ uv }) => uv.slice())
            const savedIndex = endpointSeeds?.[1] ? 3 : firstEndpointSeed ? 0 : -1
            const savedSeed = endpointSeeds?.[savedIndex === 3 ? 1 : 0]
            const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, Math.PI * 2, savedIndex, savedSeed?.[0] ?? 0)
            if (trace) {
                // The continuity walk below can mutate the two endpoint UVs. Trace the repaired line fitting values.
                trace.probes = probes.map((uv) => uv.slice())
                trace.recompute = recompute
            }
            if (!recompute) {
                samples[0].uv = probes[0]
                samples.at(-1).uv = probes[3]
            }
        }
        // Pcurve fitting gives boundary-iso projection precedence over line fitting's
        // repaired/cached probes, even when only one endpoint lies on that iso.
        const boundaryPoints = prepared
            ? [prepared[0].point, prepared.at(-1).point]
            : [startParameter, endParameter].map((parameter) => AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
        const boundaryIsoUvs = resolveCylinderBoundaryIsoEndpointUvs(workingSurface, boundaryPoints)
        if (boundaryIsoUvs[0]) {
            samples[0].uv = boundaryIsoUvs[0]
        }
        if (boundaryIsoUvs[1]) {
            samples.at(-1).uv = boundaryIsoUvs[1]
        }
        const isFromCache = Array.isArray(firstEndpointSeed) && !boundaryIsoUvs[0]
        for (let index = 0; index < samples.length; index += 1) {
            const uv = samples[index].uv
            if (index === 0 && !isFromCache) {
                // The projection walk normalizes an uncached first endpoint before the
                // continuity walk. Line fitting can have placed it in an adjacent interval;
                // shifting the entire fitted curve afterward loses different low bits.
                while (uv[0] < 0) {
                    uv[0] += Math.PI * 2
                }
                while (uv[0] > Math.PI * 2) {
                    uv[0] -= Math.PI * 2
                }
            }
            if (index === 0 && isFromCache) {
                // The projection walk retains the cached endpoint's whole periodic interval
                // before making its projected sample array continuous. Translating fitted
                // poles afterward does not retain the interpolation arithmetic.
                const period = Math.PI * 2
                let first = 0
                let last = period
                while (first > firstEndpointSeed[0]) {
                    first -= period
                    last -= period
                }
                while (last < firstEndpointSeed[0]) {
                    first += period
                    last += period
                }
                const storedPeriod = last - first
                const difference = uv[0] - 0.5 * (first + last)
                if (Math.abs(difference) > 0.5 * storedPeriod) {
                    uv[0] += (difference > 0 ? -storedPeriod : storedPeriod) * Math.floor(Math.abs(difference) / storedPeriod + 0.5)
                }
            }
            if (index > 0) {
                const previous = samples[index - 1].uv[0]
                if (Math.abs(uv[0] - previous) > Math.PI) {
                    uv[0] = AnalyticPcurveProjection.computedInPeriod(uv[0], previous - Math.PI, previous + Math.PI)
                }
            }
        }
        // Sampled curve projection recenters its projected
        // point array before interpolation, rather than translating the resulting poles.
        // Folding from the identities visits U in sample order and yields the same extrema as one variadic
        // Math.min/Math.max call, including NaN propagation and the ordering of signed zeros.
        let minimumU = Infinity
        let maximumU = -Infinity
        for (let index = 0; index < samples.length; index += 1) {
            const u = samples[index].uv[0]
            minimumU = Math.min(minimumU, u)
            maximumU = Math.max(maximumU, u)
        }
        const middle = 0.5 * (minimumU + maximumU)
        const shift = isFromCache ? 0 : middle > Math.PI * 2 ? -Math.PI * 2 : middle < 0 ? Math.PI * 2 : 0
        if (shift !== 0) {
            for (const { uv } of samples) {
                uv[0] += shift
            }
        }
        const workingPcurve = EllipsePcurveTransfer.fitProjectedSamples(samples, trace !== null)
        if (trace) {
            console.error('PROJECTED_ELLIPSE_INPUT', JSON.stringify({ workingEllipse, samples, ...trace, firstEndpointSeed, workingPcurve }))
        }
        const uvScale = surface.type === 'cone' ? scale / Trigonometry.cos(surface.semiAngle) : scale
        if (!workingPcurve) {
            return null
        }
        const pcurve =
            uvScale === 1
                ? workingPcurve
                : {
                      ...workingPcurve,
                      controlPoints: workingPcurve.controlPoints.map((pole) => [pole[0], pole[1] / uvScale, 0]),
                      workingUnitPcurve: workingPcurve,
                      parameterScaleFactor: [1, uvScale]
                  }
        if (query && retained.lattice) {
            EllipseProjections.retain(query, retained.lattice, cylinderProjection, pcurve)
        }
        return pcurve
    }

    /**
     * Checks a freshly projected UV for a coordinate that is not a finite number.
     * The cylinder and cone projectors return dense array literals, so visiting every index
     * matches Array.prototype.some over the same pair without allocating a predicate per sample.
     * @param {number[]} uv Dense projected UV pair in working coordinates.
     * @returns {boolean} True when at least one coordinate is NaN, infinite or not a number.
     */
    static #hasNonFiniteCoordinate(uv) {
        for (let axis = 0; axis < uv.length; axis += 1) {
            if (!Number.isFinite(uv[axis])) {
                return true
            }
        }
        return false
    }

    /**
     * Evaluates a stored ellipse pcurve at its authoritative retained source parameter.
     * @param {object} pcurve Generated B-spline pcurve.
     * @param {number} parameter Original ellipse parameter.
     * @returns {number[]|null} Document UV preserving exact working coordinates.
     */
    static evaluateProjectedPcurve(pcurve, parameter) {
        if (!['bspline_curve', 'line'].includes(pcurve?.type) || !Number.isFinite(parameter)) {
            return null
        }
        return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
    }
}
