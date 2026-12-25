import { adjustPeriodicParameterRange } from '../../../../../brep/curves/curve-transfer.mjs'
import { AnalyticGeometry } from '../../../../../brep/surfaces/analytic/core.mjs'
import { SphericalCircleProjection, SphericalCircleTransfer } from './circle-transfer.mjs'
import { PcurveEvaluation } from '../../../bspline/rails/curve-on-surface-evaluation.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../../periodic/wire-domain.mjs'
import { LengthUnitUtils } from '../../../../settings/length-unit-utils.mjs'
import { C1CurveApproximation } from '../../../pcurves/ellipse-pcurves.mjs'
import { Trigonometry, InverseTrigonometry } from '../../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { LineRevolutionGeometry } from '../../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { Vector3 } from '../../../../../brep/placement/vector3-utils.mjs'
import { CircularArcApproximation } from '../../../torus/trimmed-faces/missing-seam.mjs'
import { TangentialDeflection } from '../../../bspline/rails/tangential-deflection.mjs'
import { EdgeSamplingSettings, resolveEdgeEndpointDeflectionSettings } from '../../../sampling/edge-settings.mjs'
import { BsplineCurve } from '../../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { WorkingPoint } from '../../../geometry/working-point.mjs'
import { PeriodicOwnerWalk, PeriodicReplacementRange } from '../../../periodic/seam-edge-sampling.mjs'
import { NumericOrder, LongLists } from '../../../../../runtime/data-utils.mjs'
import { AffineTransform } from '../../../../../brep/placement/transforms.mjs'
import { SphericalTriangles } from '../triangles.mjs'
import { BsplineRangeScale } from '../../../bspline/refinement/range-scale.mjs'
import { PlanarGeometry } from '../../../planar/geometry-utils.mjs'
import { DelaunayTriangles } from '../../../bspline/polygons/triangle-cleanup.mjs'
import { StructuredBsplinePolygon } from '../../../bspline/polygons/sample.mjs'
import { buildPeriodicSphericalWire, resolveSphericalCircleIntervals } from '../wire-pcurves.mjs'
import { allocateSurfaceFrontier } from '../../../triangulation/mutable-triangle-edge-index.mjs'
import { resolveFaceRepairSettings } from '../../../wires/shape-tolerances.mjs'

/** Resolves seam anchors and ranges at a spherical pole. */
export class SphericalPoleSeam {
    /**
     * Applies missing seam repair's comparison with the fictive spherical pole wire.
     * A common endpoint within parameter tolerance takes precedence over the
     * pole wire's exact zero; otherwise zero is the nearest endpoint to the origin.
     * @param {number} endingU Oriented original wire's stored pcurve endpoint U.
     * @returns {number} shell assembly's periodic grid lower bound.
     */
    static resolvePoleSeamAnchor(endingU) {
        const candidate = SphericalPoleSeam.#normalizeEndingU(endingU)
        return Math.abs(candidate) < 1e-9 ? candidate : 0
    }

    /**
     * Selects missing seam repair's nearest common endpoint across an original wire.
     * Common endpoints within parameter tolerance outrank the fictive pole wire's zero;
     * otherwise that pole endpoint supplies the cut without identifying a model.
     * @param {number[]} endingUs Raw oriented pcurve endpoint U values.
     * @returns {number} shell assembly lower U.
     */
    static #resolveWirePoleSeamAnchor(endingUs) {
        let common = null
        for (const endingU of endingUs) {
            const candidate = SphericalPoleSeam.#normalizeEndingU(endingU)
            if (Math.abs(candidate) < 1e-9 && (common === null || Math.abs(candidate) < Math.abs(common))) {
                common = candidate
            }
        }
        return common ?? 0
    }

    /**
     * Retains missing seam repair's selected cut through rectangular-surface construction.
     * Face repair first moves a negative cut into the natural period, then
     * Rectangularly trimmed surface applies periodic interval adjustment to both bounds.
     * Adding the period before this normalization changes the upper bound's rounding.
     * @param {number[]} endingUs Original oriented pcurve endpoint parameters.
     * @returns {number[]} Rectangular support's increasing U bounds.
     */
    static resolveWirePoleSeamRange(endingUs) {
        let selected = SphericalPoleSeam.#resolveWirePoleSeamAnchor(endingUs)
        if (selected < 0) {
            selected += PERIOD
        }
        return adjustPeriodicParameterRange([selected, selected + PERIOD], [0, PERIOD])
    }

    /**
     * Normalizes an endpoint around the fictive pole wire's zero in operation order.
     * @param {number} endingU Ending u used by the operation.
     * @returns {number} Value produced by the current ending u.
     */
    static #normalizeEndingU(endingU) {
        return endingU + (Math.abs(endingU) <= PERIOD / 2 ? 0
            : (endingU > 0 ? -PERIOD : PERIOD) * Math.floor(Math.abs(endingU) / PERIOD + 0.5))
    }
}

const PERIOD = Math.PI * 2

const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

/**
 * Propagates tolerances from a spherical pole-opening seam onto its incident topology.
 *
 * Wire validation recognizes a periodic opening from the sum of oriented
 * pcurve endpoint deltas (within 10% of the period). Missing seam repair supplies the
 * opposite pole wire, whose zero-longitude endpoint selects the periodic cut.
 * 3D edge curve reconstruction uses at least 1e-5 working units for the generated
 * meridian; vertex tolerance correction then raises any existing vertex at that cut.
 * @param {object} face Source spherical face.
 * @param {object} surface Source spherical support.
 * @param {object} settings Transfer units and precision.
 * @param {Map<number, number>} vertices Mutable vertex tolerance map in source units.
 * @param {Map<number, number>} [faces] Mutable face shape tolerance map in source units.
 * @returns {void}
 */
export function updateSphericalSeamTolerances(face, surface, settings, vertices, faces) {
    if (face.bounds.length !== 1) {
        return
    }
    const edges = face.bounds[0].edges
    const seen = new Set()
    for (const edge of edges) {
        if (edge.degenerated || seen.has(edge.id)) {
            return
        }
        seen.add(edge.id)
    }
    const projectionSettings = { ...settings, sphericalProjectionContext: { endpoints: [], evaluators: new WeakMap() } }
    const chains = []
    for (const edge of edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        if (!['circle', 'bspline_curve'].includes(curve?.type)) {
            return
        }
        const domain = curve.type === 'circle' ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) : curve.domain
        if (!domain) {
            return
        }
        const evaluation =
            curve.type === 'bspline_curve' ? PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, projectionSettings) : null
        const evaluate =
            curve.type === 'circle'
                ? SphericalCircleProjection.buildProjectedCircleUvEvaluator(curve, surface, domain[0], domain[1], projectionSettings)
                : evaluation?.evaluateUv
        if (!evaluate) {
            return
        }
        const uvs = domain.map(evaluate)
        if (edge.curveMatchesEdgeOrientation === false) {
            uvs.reverse()
        }
        chains.push({ edge, uvs })
    }
    const delta = chains.reduce((sum, chain) => sum + chain.uvs[1][0] - chain.uvs[0][0], 0)
    if (Math.abs(Math.abs(delta) - PERIOD) >= 0.1 * PERIOD) {
        return
    }
    const tolerance = 1e-5 / LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    if (faces) {
        faces.set(face.id, Math.max(Number(faces.get(face.id)) || 0, tolerance))
    }
    for (const { edge, uvs } of chains) {
        for (const [index, vertex] of [edge.startVertexId, edge.endVertexId].entries()) {
            if (!Number.isFinite(vertex)) {
                continue
            }
            // Existing vertices away from the selected cut are untouched: shell assembly
            // creates a separate vertex where its meridian intersects that edge.
            const u = uvs[index][0]
            if (Math.abs(u - PERIOD * Math.round(u / PERIOD)) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
                vertices.set(vertex, Math.max(Number(vertices.get(vertex)) || 0, tolerance))
            }
        }
    }
}

/**
 * Applies boundary construction's C1 approximation of a healed spherical meridian.
 *
 * The approximator consumes the transferred circle with its center and radius before the
 * topological edge location is applied. Fitting a unit circle and placing its poles afterward
 * changes the stored coefficients and the tangential-deflection walk.
 * @param {object} surface Spherical support in document coordinates.
 * @param {number} firstParameter First meridian parameter.
 * @param {number} lastParameter Last meridian parameter.
 * @param {object} settings Transfer units.
 * @param {number} [meridianU=0] Constant pcurve U coordinate.
 * @returns {object} Document-coordinate B-spline with its authoritative working curve.
 */
export function approximateSphericalMeridianCurve(surface, firstParameter, lastParameter, settings, meridianU = 0) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const origin = (surface.origin ?? [0, 0, 0]).map((value) => value * scale)
    const radius = surface.radius * scale
    const xAxis = surface.xAxis ?? [1, 0, 0]
    const yAxis = surface.yAxis ?? [0, 1, 0]
    const zAxis = surface.zAxis ?? [0, 0, 1]
    // Curve-on-surface evaluator constructs constant-U meridian of the sphere at U=0, then rotates the
    // orthonormal frame by the pcurve's V and U origins. Even a full-period rotation changes
    // low bits of the axes; evaluating the original sphere frame directly loses them.
    const initialX = normalizeDirection(xAxis)
    let normal = normalizeDirection(Vector3.cross(initialX, zAxis))
    let radial = normalizeDirection(Vector3.cross(normal, Vector3.cross(initialX, normal)))
    let vertical = normalizeDirection(Vector3.cross(normal, radial))
    let center = origin
    for (const [axis, angle] of [
        [normalizeDirection(Vector3.cross(xAxis, zAxis)), 0],
        [normalizeDirection(Vector3.cross(xAxis, yAxis)), meridianU]
    ]) {
        const { matrix, translation } = LineRevolutionGeometry.buildRevolutionRotation({ origin, zAxis: axis }, angle)
        center = matrix.map((row, index) => Vector3.dot(row, center) + translation[index])
        radial = matrix.map((row) => Vector3.dot(row, radial))
        vertical = matrix.map((row) => Vector3.dot(row, vertical))
        normal = normalizeDirection(Vector3.cross(radial, vertical))
    }
    /**
     * Evaluates the recognized circle in analytic curve evaluation's multiplication and addition order.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {unknown} derivative Derivative used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    const evaluate = (parameter, derivative) => {
        const cosine = radius * Trigonometry.cos(parameter)
        const sine = radius * Trigonometry.sin(parameter)
        return center.map((value, axis) =>
            derivative === 1 ? -sine * radial[axis] + cosine * vertical[axis] : cosine * radial[axis] + sine * vertical[axis] + value
        )
    }
    const approximation = C1CurveApproximation.approximateC1Curve(
        Math.min(firstParameter, lastParameter),
        Math.max(firstParameter, lastParameter),
        evaluate
    )
    const workingCurve = {
        type: 'bspline_curve',
        degree: approximation.degree,
        domain: [Math.min(firstParameter, lastParameter), Math.max(firstParameter, lastParameter)],
        knotVector: approximation.knots.flatMap((knot, index) => Array(approximation.multiplicities[index]).fill(knot)),
        controlPoints: approximation.controlPoints
    }
    return {
        ...workingCurve,
        workingUnitCurve: workingCurve,
        workingCurveScale: scale,
        controlPoints: workingCurve.controlPoints.map((point) => point.map((value) => value / scale))
    }
}

/**
 * Normalizes a unit direction, preserving its exact-unit fast path.
 * @param {number[]} vector Direction or displacement components used by the computation.
 * @returns {number[]} Direction components after normalization.
 */
function normalizeDirection(vector) {
    const squared = Vector3.dot(vector, vector)
    const length = squared === 1 ? 1 : Math.sqrt(squared)
    return vector.map((value) => value / length)
}

/**
 * Tessellates the artificial meridian from a periodic pcurve seam to a sphere pole.
 *
 * @param {object} surface Spherical surface descriptor.
 * @param {number} seamV Pcurve endpoint V coordinate.
 * @param {number} poleV Selected pole coordinate.
 * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength?: number}} settings Meshing settings.
 * @param {number} [meridianU=0] Stored meridian's constant U coefficient.
 * @param {number[]} [ownerUs=[meridianU, meridianU+2*pi]] Retained pcurve branches of the physical seam.
 * @param {number[][]|null} [endpointVertices=null] Independent seam and pole vertices before curve approximation.
 * @returns {number[]} Retained meridian parameters including both endpoints.
 */
export function resolveSphericalMeridianParameters(
    surface,
    seamV,
    poleV,
    settings,
    meridianU = 0,
    ownerUs = [meridianU, meridianU + 2 * Math.PI],
    endpointVertices = null
) {
    const radius = Math.max(Number(surface?.radius) || 0, 0)
    if (surface?.type !== 'sphere' || radius <= 0 || !Number.isFinite(seamV) || !Number.isFinite(poleV)) {
        return []
    }
    if (Math.abs(seamV - poleV) <= 1e-12) {
        return []
    }

    if (Array.isArray(surface.origin)) {
        const curve = approximateSphericalMeridianCurve(surface, seamV, poleV, settings, meridianU)
        const gateSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const edgeSettings = endpointVertices
            ? resolveEdgeEndpointDeflectionSettings(
                  { start: endpointVertices[0], end: endpointVertices[1] }, curve, gateSettings, [seamV, poleV]
              )
            : gateSettings
        // Curve tessellation takes the owning free shape's edge budget. A face's
        // separately recomputed support box can differ after source-unit conversion;
        // retain the authoritative transferred deflection and minimum segment length.
        const parameters = TangentialDeflection.resolveBsplineParameters(curve, seamV, poleV, edgeSettings)
        return refineSphericalMeridianPcurves(parameters, curve, surface, edgeSettings, ownerUs)
    }

    // Boundary construction builds the C1 approximation after STEP transfer to millimetres. The
    // returned poles remain on the unit circle; only its absolute tolerance uses this scale.
    const approximation = CircularArcApproximation.approximateCircularArcAsC1Bezier(seamV, poleV, radius * (settings?.lengthUnitScale || 1))
    const circularEvaluation = CircularArcApproximation.createApproximationEvaluation(approximation, seamV, poleV)

    /**
     * Evaluates one point on the healed three-dimensional meridian.
     *
     * @param {number} parameter Source angular parameter.
     * @returns {number[]} Local three-dimensional curve point.
     */
    const evaluatePoint = (parameter) => {
        const point = circularEvaluation.evaluatePoint(parameter)
        return [radius * point[0], 0, radius * point[1]]
    }
    const evaluation = {
        evaluatePoint,
        /**
         * Evaluates derivative state.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
         */
        evaluateDerivativeState(parameter) {
            const state = circularEvaluation.evaluateDerivativeState(parameter)
            return {
                point: [radius * state.point[0], 0, radius * state.point[1]],
                tangent: [radius * state.tangent[0], 0, radius * state.tangent[1]],
                secondDerivative: [radius * state.secondDerivative[0], 0, radius * state.secondDerivative[1]]
            }
        },
        /**
         * Resolves continuity intervals.
         * @param {unknown} firstParameter First parameter used by the operation.
         * @param {unknown} lastParameter Last parameter used by the operation.
         * @returns {unknown} Value produced by the current continuity intervals.
         */
        resolveContinuityIntervals(firstParameter, lastParameter) {
            return [firstParameter, lastParameter]
        }
    }

    // Shape healing adds a great-circle edge at the periodic cut. The mesher sends that analytic
    // meridian through the ordinary curve sampling tangential-deflection walker, including its final
    // penultimate-node midpoint adjustment, so reuse the shared replay rather than spacing it evenly.
    const curve = { type: 'sphere_meridian', degree: 2, domain: [Math.min(seamV, poleV), Math.max(seamV, poleV)] }
    const parameters = TangentialDeflection.resolveBsplineParameters(curve, seamV, poleV, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), {
        evaluation
    })
    return refineSphericalMeridianPcurves(parameters, curve, surface, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings), ownerUs)
}

/**
 * Applies pcurve deflection refinement for each retained meridian pcurve.
 * The mesher receives the transferred local sphere and snapshots the original node
 * count before visiting the two UV branches of the physical seam.
 * @param {number[]} parameters Initial three-dimensional curve discretization.
 * @param {object} curve Artificial meridian curve.
 * @param {object} surface Source spherical support.
 * @param {object} settings Edge deflection and working-unit transfer settings.
 * @param {number[]} ownerUs Retained constant-U pcurve coefficients.
 * @returns {number[]} Parameters after all owner pcurves have refined the polygon.
 */
function refineSphericalMeridianPcurves(parameters, curve, surface, settings, ownerUs) {
    const scale = Number(settings.lengthUnitScale) || 1
    const edgeSettings = settings
    const workingDeflection =
        Number.isFinite(edgeSettings.workingLinearDeflection) &&
        edgeSettings.workingDeflectionSource === edgeSettings.linearDeflection
            ? edgeSettings.workingLinearDeflection
            : edgeSettings.linearDeflection * scale
    const workingSurface = {
        ...surface,
        origin: (surface.origin ?? [0, 0, 0]).map((value) => value * scale),
        radius: surface.radius * scale,
        xAxis: surface.xAxis ?? [1, 0, 0],
        yAxis: surface.yAxis ?? [0, 1, 0],
        zAxis: surface.zAxis ?? [0, 0, 1]
    }
    const workingSettings = TangentialDeflection.workingSplitSettings(edgeSettings, scale, workingDeflection)
    const initialNodeCount = parameters.length
    for (const u of ownerUs) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, workingSurface, workingSettings, {
            initialNodeCount,
            evaluation: {
                /**
                 * Evaluates 2D line's retained constant-U meridian.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    return [u, parameter]
                }
            }
        })
    }
    return parameters
}

/**
 * Evaluates one artificial classifier-boundary UV on the sphere.
 *
 * @param {object} surface Spherical surface descriptor.
 * @param {number[]} uv Surface coordinates.
 * @param {{controlPoints: number[][]}} approximation Curve-on-surface approximation.
 * @param {number} firstParameter Approximation-domain start parameter.
 * @param {number} lastParameter Approximation-domain end parameter.
 * @param {number} meridianU Fixed meridian U used by both healed seam edges.
 * @returns {{position: number[], uv: number[]}} Boundary sample.
 * @private
 */
export function evaluateSphericalMeridianSample(surface, uv, approximation, firstParameter, lastParameter, meridianU) {
    if (approximation?.type === 'bspline_curve') {
        const position = BsplineCurve.evaluateParametricPosition(approximation, uv[1], { clampParameter: false })
        if (approximation.workingUnitCurve && Number.isFinite(approximation.workingCurveScale)) {
            const domain = [Math.min(firstParameter, lastParameter), Math.max(firstParameter, lastParameter)]
            WorkingPoint.retain(
                position,
                BsplineCurve.evaluateAdaptorPoint(approximation.workingUnitCurve, uv[1], domain),
                approximation.workingCurveScale
            )
        }
        return { position, uv }
    }
    const circularPoint = CircularArcApproximation.evaluateApproximationPoint(approximation, uv[1], firstParameter, lastParameter)
    const radialAxis = Vector3.add(Vector3.scale(surface.xAxis, Math.cos(meridianU)), Vector3.scale(surface.yAxis, Math.sin(meridianU)))
    const position = Vector3.add(
        surface.origin,
        Vector3.add(
            Vector3.scale(radialAxis, surface.radius * circularPoint[0]),
            Vector3.scale(surface.zAxis, surface.radius * circularPoint[1])
        )
    )
    return {
        position,
        uv
    }
}

/**
 * Builds both pcurves of the shared generated seam and its degenerate pole bridge.
 * @param {object} surface Spherical support.
 * @param {object} settings Meshing and transfer settings.
 * @param {number} seam shell assembly grid U.
 * @param {object} end Previous trim endpoint.
 * @param {object} start Following trim endpoint.
 * @param {number} poleV Singular latitude.
 * @param {number[]} [rangeU=[seam,seam+2pi]] Retained rectangular support bounds.
 * @returns {{physical: object[], classifier: object[]}|null} Physical edge allocation and oriented classifier walk.
 */
export function buildSphericalPoleMeridian(surface, settings, seam, end, start, poleV, rangeU = [seam, seam + PERIOD]) {
    // Missing seam repair constructs the physical vertex before wire assignment to surface patches
    // copies its pcurve range. Edge range copy can move the parameter by one ULP;
    // that later parameter belongs to tessellation, not to vertex position.
    const vertexPoleV = poleV
    const endDeviation = end.uv[0] - seam - Math.round((end.uv[0] - seam) / PERIOD) * PERIOD
    const startDeviation = start.uv[0] - seam - Math.round((start.uv[0] - seam) / PERIOD) * PERIOD
    // Line intersection parameters averages both line parameters when
    // adjacent pcurve endpoints lie on the cutting line within parameter tolerance.
    // Wire splitting along a line retains 2D curve intersection's parameter on the cutting line before
    // trimming or copying either pcurve. Its adaptor value can differ from
    // the later local position evaluation endpoint used by the mesh polygon.
    const endV = end.compositionLineParameter ?? end.uv[1]
    const startV = start.compositionLineParameter ?? start.uv[1]
    let seamV = Math.abs(endDeviation) < 1e-9 && Math.abs(startDeviation) < 1e-9 ? 0.5 * (endV + startV) : endV
    // Wire assignment to surface patches copies the seam representation before 3D edge curve reconstruction.
    // Edge range copy evaluates alpha=0 and beta=1 even for the complete interval.
    // Keep the resulting endpoint rounding before approximation and sampling.
    const lower = Math.min(seamV, poleV)
    const upper = Math.max(seamV, poleV)
    const copied = PeriodicReplacementRange.copyEdgeReplacementRange(lower, upper, lower, upper)
    const poleFirst = poleV < seamV
    seamV = copied[poleFirst ? 1 : 0]
    poleV = copied[poleFirst ? 0 : 1]
    // Pcurve reassignment moves the first seam occurrence onto the patch.
    // 3D edge curve reconstruction visits the remaining original-support representation,
    // selected by missing seam repair's oriented fictive pole wire: the
    // lower U branch for a north pole and the upper branch for a south pole.
    const supportU = rangeU[poleV < seamV ? 1 : 0]
    const endpointVertices = [end.position, AnalyticGeometry.evaluateSurface(surface, [vertexPoleV > 0 ? PERIOD : 0, vertexPoleV]).position]
    const parameters = resolveSphericalMeridianParameters(surface, seamV, poleV, settings, supportU, rangeU, endpointVertices)
    if (parameters.length < 2) {
        return null
    }
    const approximation = approximateSphericalMeridianCurve(surface, seamV, poleV, settings, supportU)
    const ascending = NumericOrder.ascending(parameters)
    // Missing seam repair creates its degenerate pole vertex from surface point evaluation
    // before boundary construction approximates the new 3D meridian. Curve tessellation retains
    // that topological endpoint, independently of approximation residuals.
    const poleUv = [vertexPoleV > 0 ? PERIOD : 0, vertexPoleV]
    const scale = Number(settings.lengthUnitScale) || 1
    const polePosition = AnalyticGeometry.evaluateSurface(surface, poleUv).position
    const workingPolePosition = AnalyticGeometry.evaluateSurface(
        {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            radius: surface.radius * scale
        },
        poleUv
    ).position
    WorkingPoint.retain(polePosition, workingPolePosition, scale)
    /**
     * Evaluates one stored meridian pcurve in increasing three-dimensional curve order.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {object} vertex Input vertex supplying `position`.
     * @returns {{ parameter: number, position: unknown, uv: number[] }[]} Value.
     */
    const samples = (u, vertex) =>
        ascending.map((v) => ({
            ...evaluateSphericalMeridianSample(surface, [u, v], approximation, seamV, poleV, supportU),
            ...(v === poleV ? { position: polePosition } : {}),
            ...(v === seamV ? { position: vertex.position } : {}),
            parameter: v
        }))
    const firstSamples = samples(rangeU[Math.round((end.uv[0] - seam) / PERIOD)], end)
    const secondSamples = samples(rangeU[Math.round((start.uv[0] - seam) / PERIOD)], start)
    const down = poleV < seamV
    const firstOriented = down ? firstSamples.toReversed() : firstSamples
    const secondOriented = down ? secondSamples : secondSamples.toReversed()
    const bridge = [firstOriented.at(-1), secondOriented[0]]
    const physical = [
        { samples: firstSamples, reversed: down },
        { samples: secondSamples, reversed: !down },
        { samples: bridge, reversed: false }
    ]
    return { physical, classifier: [physical[0], physical[2], physical[1]] }
}

/** Prepares periodic seam samples and boundaries for spherical patches. */
export class SphericalSeam {
    /**
     * Samples a spherical patch whose classifier expands a periodic U seam through the pole.
     *
     * The mesher does not connect a trim jump from `2*pi` back to `0` directly in classifier space. It inserts
     * a pole-side seam walk, then accepts the usual shifted sphere range-splitter nodes inside that
     * expanded UV polygon.
     *
     * @param {object} face Face descriptor.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number, minimumCurveLength: number}} settings Meshing settings.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Ordered sample or an empty sample.
     * @internal
     */
    static sampleSeamPatch(face, surface, settings) {
        if (surface?.type !== 'sphere' || (face?.bounds?.length ?? 0) !== 1) {
            return PlanarGeometry.createEmptySample()
        }

        const edges = face.bounds[0].edges ?? []
        if (edges.length < 1 || edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return PlanarGeometry.createEmptySample()
        }

        const boundaryLoop = SphericalSeam.#buildSeamBoundaryLoop(face, surface, settings)
        if (boundaryLoop.length < 4) {
            return PlanarGeometry.createEmptySample()
        }

        surface = boundaryLoop.surfaceDomain ? { ...surface, ...boundaryLoop.surfaceDomain } : surface
        const boundaryUvs = boundaryLoop.map((sample) => sample.uv)
        const interiorUvs = SphericalTriangles.resolveSurfaceNodeSourceUvs(boundaryUvs, surface, settings)
        if (!interiorUvs) {
            return PlanarGeometry.createEmptySample()
        }

        const geometryScale = SphericalSeam.resolveSeamGeometryScale(surface, boundaryUvs, settings)
        const allocated = allocateSurfaceFrontier(boundaryLoop.computedFrontierChains, geometryScale)
        const computedBoundary = allocated?.samples ?? boundaryLoop
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(
            computedBoundary.map((sample) => sample.uv),
            interiorUvs,
            {
                constraintMode: 'replay',
                retainReplayState: false,
                constraintEdges: allocated?.links,
                constraintBoundaryEdges: allocated?.links,
                boundaryInsertionOrder: 'sum',
                interiorInsertionOrder: 'sum',
                preserveReplayTriangleOrder: true,
                geometryScale
            }
        )
        // The mesher drops rejected range candidates when collecting the final node table.
        // Allocating a candidate does not require the constrained triangulator to accept it.
        const retained = SphericalTriangles.collectReplayNodes(triangulation, computedBoundary.length)
        const scale = Number(settings.lengthUnitScale) || 1
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const workingUnitPositions = retained.positions.map((uv, index) =>
            computedBoundary[index]
                ? (WorkingPoint.read(computedBoundary[index].position, scale) ??
                  computedBoundary[index].position.map((value) => value * scale))
                : AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        )
        if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_PERIODIC_FACE_ID === String(face.id)) {
            console.error(
                'TRACE_SPHERICAL_PERIODIC',
                JSON.stringify({
                    faceId: face.id,
                    surface,
                    settings,
                    boundaryLoop,
                    computedBoundary,
                    interiorUvs,
                    geometryScale,
                    retained,
                    workingUnitPositions,
                    pcurves: boundaryLoop.computedFrontierChains?.map((chain) => chain.samples[0]?.projectedUvEvaluator?.surfacePcurve)
                })
            )
        }
        const sample = DelaunayTriangles.buildTrimmedSurfacePolygonSample(surface, face.sameSense, computedBoundary, retained, null, {
            triangleOrientation: 'parametric-winding',
            preserveVertices: true
        })
        return { ...sample, workingUnitPositions, retainedBoundaryVertexCount: computedBoundary.length }
    }

    /**
     * Builds the expanded spherical seam classifier loop.
     *
     * @param {object} face Circular trim with source face and bound orientations.
     * @param {{type: string, radius: number}} surface Spherical surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Expanded boundary loop, or an empty loop for other shapes.
     * @private
     */
    static #buildSeamBoundaryLoop(face, surface, settings) {
        const wire = SphericalCircleTransfer.buildProjectedSphericalCircleWire(face, surface, settings, SphericalCircleProjection.sampleProjectedCircleEdgeSamples)
        if (!wire) {
            return []
        }
        // Wire validation and shell assembly consume the forward face's wire. The
        // shared replay retains that orientation when selecting the pole and
        // registering each stored circular edge and generated seam occurrence.
        return buildPeriodicSphericalWire(wire.face, surface, settings, wire.chains)
    }

    /**
     * Resolves the range-splitter scale used for spherical seam Delaunay predicates.
     *
     * surface parameter subdivision inserts nodes in a face-basis coordinate system where each UV
     * axis is divided by a chord-length delta. Replaying that scale keeps spherical pole-seam diagonal
     * choices aligned with the mesh while still exporting raw surface UVs.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @param {object} [settings={}] Surface placement used by face surface adaptor.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, toleranceU: number, toleranceV: number, replaySquaredTolerance: number}|null} Splitter scale and UV tolerances, or `null` for an invalid domain.
     * @internal
     */
    static resolveSeamGeometryScale(surface, boundaryUvs, settings = {}) {
        if (surface?.type !== 'sphere' || (boundaryUvs?.length ?? 0) < 3) {
            return null
        }

        // Face surface adaptor measures the transferred geometry in the requested working unit,
        // before applying the occurrence placement used by its chord-length samples.
        const scale = Number(settings.lengthUnitScale) || 1
        surface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }

        // Mesh face constructs an unrestricted face surface adaptor. The
        // default splitter limits periodic spans and intersects nonperiodic ranges
        // with that natural domain before generating or normalizing any nodes.
        const rangeU = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 0)
        const rangeV = BsplineRangeScale.resolveSurfaceRange(surface, boundaryUvs, 1)
        const lengthU = SphericalSeam.#computeSphericalRangeSplitterLengthU(
            surface,
            rangeU,
            rangeV,
            settings.workingSurfaceTransform ?? settings.supportTransform
        )
        const lengthV = SphericalSeam.#computeSphericalRangeSplitterLengthV(
            surface,
            rangeU,
            rangeV,
            settings.workingSurfaceTransform ?? settings.supportTransform
        )
        const diffU = rangeU[1] - rangeU[0]
        const diffV = rangeV[1] - rangeV[0]
        if (
            !Number.isFinite(lengthU) ||
            !Number.isFinite(lengthV) ||
            !Number.isFinite(diffU) ||
            !Number.isFinite(diffV) ||
            lengthU <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            lengthV <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            diffU <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE ||
            diffV <= SPHERICAL_RANGE_COINCIDENCE_TOLERANCE
        ) {
            return null
        }

        const [toleranceU, toleranceV] = SphericalSeam.resolveRangeTolerance(surface.radius, settings.faceTolerance, rangeU, rangeV)
        const deltaU = diffU / (lengthU < toleranceU ? 1 : lengthU)
        const deltaV = diffV / (lengthV < toleranceV ? 1 : lengthV)
        return {
            rangeU,
            rangeV,
            deltaU,
            deltaV,
            toleranceU,
            toleranceV,
            replaySquaredTolerance: (toleranceU / deltaU) ** 2 + (toleranceV / deltaV) ** 2
        }
    }

    /**
     * Resolves parameter tolerance calculation for a spherical adaptor.
     * The classifier uses these angular tolerances in the unscaled UV domain, and the
     * Delaunay node registry uses the same values divided by the splitter's deltas.
     * @param {number} workingRadius Sphere radius in the mesher's working length unit.
     * @param {number|undefined} faceTolerance Face tolerance in that unit, defaulting to linear tolerance.
     * @param {number[]} rangeU Adjusted longitude limits in radians.
     * @param {number[]} rangeV Adjusted latitude limits in radians.
     * @returns {number[]} U and V tolerances in radians.
     */
    static resolveRangeTolerance(workingRadius, faceTolerance, rangeU, rangeV) {
        const tolerance = Number(faceTolerance) > 0 ? Number(faceTolerance) : 1e-7
        const ratio = workingRadius > 1e-7 ? tolerance / (2 * workingRadius) : 0
        const resolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : Math.PI * 2
        const angularTolerance = Math.min(1e-5, resolution * 1.1)
        return [Math.max(angularTolerance, 1e-7 * (rangeU[1] - rangeU[0])), Math.max(angularTolerance, 1e-7 * (rangeV[1] - rangeV[0]))]
    }

    /**
     * Computes the default range-splitter chord length along U.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[]} rangeU U range.
     * @param {number[]} rangeV V range.
     * @param {number[][]} transform Surface placement.
     * @returns {number} Average U chord length.
     * @private
     */
    static #computeSphericalRangeSplitterLengthU(surface, rangeU, rangeV, transform) {
        let length = 0
        const du = 0.05 * (rangeU[1] - rangeU[0])
        const averageV = 0.5 * (rangeV[1] + rangeV[0])
        let first = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[0]], transform)
        let middle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], averageV], transform)
        let last = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[1]], transform)

        for (let index = 1, u = rangeU[0] + du; index <= 20; index += 1, u += du) {
            const nextFirst = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, rangeV[0]], transform)
            const nextMiddle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, averageV], transform)
            const nextLast = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [u, rangeV[1]], transform)
            length += SphericalSeam.#pointDistance3d(first, nextFirst) + SphericalSeam.#pointDistance3d(middle, nextMiddle) + SphericalSeam.#pointDistance3d(last, nextLast)
            first = nextFirst
            middle = nextMiddle
            last = nextLast
        }

        return length / 3
    }

    /**
     * Computes the default range-splitter chord length along V.
     *
     * @param {object} surface Spherical surface descriptor.
     * @param {number[]} rangeU U range.
     * @param {number[]} rangeV V range.
     * @param {number[][]} transform Surface placement.
     * @returns {number} Average V chord length.
     * @private
     */
    static #computeSphericalRangeSplitterLengthV(surface, rangeU, rangeV, transform) {
        let length = 0
        const dv = 0.05 * (rangeV[1] - rangeV[0])
        const averageU = 0.5 * (rangeU[1] + rangeU[0])
        let first = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], rangeV[0]], transform)
        let middle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [averageU, rangeV[0]], transform)
        let last = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[1], rangeV[0]], transform)

        for (let index = 1, v = rangeV[0] + dv; index <= 20; index += 1, v += dv) {
            const nextFirst = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[0], v], transform)
            const nextMiddle = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [averageU, v], transform)
            const nextLast = SphericalSeam.#evaluateLocatedSphericalRangePoint(surface, [rangeU[1], v], transform)
            length += SphericalSeam.#pointDistance3d(first, nextFirst) + SphericalSeam.#pointDistance3d(middle, nextMiddle) + SphericalSeam.#pointDistance3d(last, nextLast)
            first = nextFirst
            middle = nextMiddle
            last = nextLast
        }

        return length / 3
    }

    /**
     * Computes the Euclidean distance between two 3D points.
     *
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} 3D distance.
     * @private
     */
    static #pointDistance3d(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }

    /**
     * Evaluates the located face surface adaptor point used by the range splitter.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @param {number[][]} transform Transform used by the operation.
     * @returns {number[]} Located spherical range point.
     */
    static #evaluateLocatedSphericalRangePoint(surface, uv, transform) {
        const point = AnalyticGeometry.evaluateSurface(surface, uv).position
        return Array.isArray(transform) ? AffineTransform.point(point, transform) : point
    }
}

export const SPHERICAL_RANGE_COINCIDENCE_TOLERANCE = 1e-7

/** Resolves a spherical circle owner's transfer, cuts, and resulting pieces. */
export class SphericalCircleOwnerCuts {
    /**
     * Returns a shell assembly sphere owner's interior cut parameters and the created working vertices.
     * @param {object} owner Spherical owner including face orientation and ordered bounds.
     * @param {number} edgeId Original shared circle.
     * @param {number[]} domain Increasing parameter range of the circle.
     * @param {object} settings Transfer units, precision and owner context.
     * @param {WeakMap<object[][], Map<string, unknown>>|null} [preparedOwners=null] Values that the current walk has derived.
     * @returns {{parameter: number, position: number[]}[]} Cuts strictly inside of the range with their vertices.
     */
    static resolveOwnerCuts(owner, edgeId, domain, settings, preparedOwners = null) {
        const transfer = SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, false, edgeId, preparedOwners)
        const cuts = []
        for (const { parameter: found, position } of transfer?.edges.get(edgeId).cuts ?? []) {
            // The seams of earlier faces have divided the circle. A part behind its closing point lies in the natural turn of the circle.
            const parameter = found + PeriodicReplacementRange.measureTurns({ type: 'circle' }, found, domain)
            if (parameter > domain[0] + 1e-9 && parameter < domain[1] - 1e-9) {
                cuts.push({ parameter, position })
            }
        }
        return cuts
    }

    /**
     * Returns the independently projected and placed pcurve owned by each physical circular child.
     * @param {object} owner Spherical owner including face orientation and ordered bounds.
     * @param {number} edgeId Original shared circle.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {object[]} Parts of the circle with their pcurve and its evaluator. Empty when the face has no seam.
     */
    static resolveOwnerPieces(owner, edgeId, settings) {
        const pieces = SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, true, edgeId)?.edges.get(edgeId)?.pieces ?? []
        return pieces.map((piece) => ({ ...piece, evaluator: SphericalCircleProjection.createSphericalPcurveEvaluator(piece.pcurve) }))
    }

    /**
     * Reconstructs the sphere's complete transferred pcurve list for face-wide consumers such as UV bounds.
     * @param {object} owner Located sphere owner and its source wire.
     * @param {object} settings Transfer precision, working units and ordered face incidence.
     * @param {boolean} [includeLater=true] Apply final shared topology replacements after projecting the sphere.
     * @returns {{edges: Map<number, object>, seamRange: number[], pole: number}|null} Physical trim curves and the constructed pole wire.
     */
    static resolveOwnerTransfer(owner, settings, includeLater = true) {
        return SphericalCircleOwnerCuts.#collectOwnerTransfer(owner, settings, includeLater)
    }

    /**
     * Divides the circles of a face around a pole at the seam to this pole.
     * @param {object} owner Spherical owner including face orientation and ordered bounds.
     * @param {object} settings Transfer units, precision and owner context.
     * @param {boolean} includeLater Whether to apply the replacements that the following owners of the circles add.
     * @param {number|null} [selectedEdgeId=null] Circle to divide, or null for all circles of the face.
     * @param {WeakMap<object[][], Map<string, unknown>>|null} [preparedOwners=null] Values that the current walk has derived.
     * @returns {{
     *     edges: Map<number, {pieces: object[], cuts: {parameter: number, position: number[]}[]}>, seamRange: number[], pole: number
     * }|null} Parts and cuts of each circle, both ends of the seam and the latitude of the pole. Null when the face has no such seam.
     */
    static #collectOwnerTransfer(owner, settings, includeLater, selectedEdgeId = null, preparedOwners = null) {
        const edges = owner.faceBoundEdges?.[0]
        if (owner.surface?.type !== 'sphere' || owner.faceBoundEdges?.length !== 1 || !edges?.length) {
            return null
        }
        const { surface, representationPrecision } = owner
        const wire = PeriodicOwnerWalk.derive('sphere circles', owner, settings, preparedOwners, (face, faceSettings) =>
            SphericalCircleOwnerCuts.#projectWire({ ...face, representationPrecision }, surface, faceSettings)
        )
        if (!wire) {
            return null
        }
        const { chainsByEdge, seamRange, pole } = wire
        const result = new Map()
        for (const edgeId of selectedEdgeId === null ? chainsByEdge.keys() : [selectedEdgeId]) {
            const record = { pieces: [], cuts: [] }
            for (const { edge, chain } of chainsByEdge.get(edgeId) ?? []) {
                let later = null
                if (includeLater) {
                    const curve = AnalyticGeometry.describeCurve(edge.curve)
                    later = SphericalCircleTransfer.resolveLaterSphericalCircleReplacements(edge, curve, owner.faceId, settings)
                }
                const physical = resolveSphericalCircleIntervals(chain, edge, seamRange[0], surface, settings, later)
                record.pieces.push(...physical.pieces)
                for (const { parameter } of physical.intersections) {
                    record.cuts.push({ parameter, position: physical.positions.get(parameter) })
                }
            }
            result.set(edgeId, record)
        }
        return { edges: result, seamRange, pole }
    }

    /**
     * Projects all circles of a wire with one endpoint cache. Each circle depends on the preceding ones, so no edge can do this alone.
     * @param {object} face Face with one wire.
     * @param {object} surface Spherical support.
     * @param {object} settings Transfer units, precision and owner context.
     * @returns {{chainsByEdge: Map<number, {edge: object, chain: object[]}[]>, seamRange: number[], pole: number}|null} Projected circles
     *     by the identity of their edge, both ends of the seam and the latitude of the pole. Null for a wire with other curves, and
     *     when the wire does not lead around a pole.
     */
    static #projectWire(face, surface, settings) {
        if (face.bounds[0].edges.some((edge) => edge.curveType !== 'CIRCLE')) {
            return null
        }
        const wire = SphericalCircleTransfer.buildProjectedSphericalCircleWire(face, surface, resolveFaceRepairSettings(face, settings))
        if (!wire) {
            return null
        }
        const winding = wire.working.reduce((sum, chain) => sum + chain.at(-1).uv[0] - chain[0].uv[0], 0)
        if (Math.abs(Math.abs(winding) - PERIOD) >= 0.1 * PERIOD) {
            return null
        }
        const endpoints = wire.working.map((chain) => chain[0].projectedUvEvaluator.evaluateRaw(chain.at(-1).parameter)[0])
        const entries = wire.chains.map((chain, index) => ({ edge: wire.face.bounds[0].edges[index], chain }))
        return {
            chainsByEdge: LongLists.group(entries, ({ edge }) => edge.id),
            seamRange: SphericalPoleSeam.resolveWirePoleSeamRange(endpoints),
            pole: (Math.sign(winding) * Math.PI) / 2
        }
    }
}
