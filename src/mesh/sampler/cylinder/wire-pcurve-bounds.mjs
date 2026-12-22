import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { PcurveApproximation } from '../bspline/projected-pcurves/approximation.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { CylinderStoredPcurve } from './stored-pcurve.mjs'
import { EllipseCylinderPcurve } from '../pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { ValidatedCylinderFace } from './validated-cylinder-face.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CylinderBoundaryPcurves } from './boundary-pcurve-endpoints.mjs'
import { CylinderEndpointPcurve } from './generated-endpoint-pcurve.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { PeriodicSeam } from '../periodic/missing-seam.mjs'
import { CylinderSplineCuts } from './periodic-spline-cuts.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { trimMatchingDomainPcurve } from '../pcurves/matching-domains.mjs'
import { resolvePlanarBsplineBounds } from '../../../brep/planar/geometry/bspline-bounds.mjs'
import { resolveCylinderPcurveDomain } from './pcurve-domain.mjs'
import { NumericOrder } from '../../../runtime/numeric-order.mjs'

/**
 * Bounds the physical pcurve pieces left by missing-seam repair on a cylinder.
 * Planar B-spline bounds calculation segments each retained interval before it
 * unions poles. Inserting the seam knot can tighten the V hull of an ellipse
 * projection, so bounding its original unsplit poles overstates the face box.
 * @param {object} face Complete cylindrical face and wire orientations.
 * @param {object} surface Cylinder in document units.
 * @param {object} options Working-unit projection and shared owner settings.
 * @returns {number[][]|null} Working UV support corners, or no periodic repair.
 */
export function resolveCylinderFacePcurveBoundingUvs(face, surface, options = {}) {
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const settings = { ...options, lengthUnitScale: scale }
    const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, Math.PI * 2, { ...settings, includeSingleClosedRail: true })
    if (!Number.isFinite(seam)) {
        return null
    }
    const context = CylinderWirePcurveContext.buildContext(face, surface, {
        ...settings,
        replaySharedEdgeReplacements: true,
        samplePolygons: false
    })
    if (!context) {
        return null
    }
    const points = []
    for (const entry of context.entries) {
        const curve = entry.pcurve
        const limits = NumericOrder.ascending(entry.domain)
        const cuts = CylinderSplineCuts.resolvePeriodicPcurveCutParameters(curve, limits, seam)
        // UV bounding box expansion bounds the final edge intervals on this face.
        // A later owner can split this stored pcurve without reprojecting it.
        const owners = settings.edgeOwnerSamplingInputs?.get(entry.edge.id)
        const shared = curve.type === 'bspline_curve' && owners?.some((owner) => owner.faceId !== face.id)
            ? CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(entry.edge, limits, settings)
            : []
        const parameters = [
            limits[0],
            ...cuts,
            ...shared.map((cut) => cut.parameter).filter((parameter) => !cuts.some((value) => Math.abs(value - parameter) <= 1e-9)),
            limits[1]
        ].sort((first, last) => first - last)
        for (let index = 1; index < parameters.length; index += 1) {
            const interval = parameters.slice(index - 1, index + 1)
            if (curve.type === 'line') {
                points.push(...interval.map((parameter) => StraightPcurve.evaluateSurfaceCurve(curve, parameter)))
            } else {
                const segmented = trimMatchingDomainPcurve(curve, interval, interval)
                points.push(...segmented.controlPoints.map((point) => point.slice(0, 2)))
            }
        }
    }
    if (!points.length) {
        return null
    }
    // Missing seam repair and shell assembly retain one complete U period. Its V
    // support comes from the actual copied curve pieces, including their poles.
    return [
        [seam, Math.min(...points.map((point) => point[1]))],
        [seam + Math.PI * 2, Math.max(...points.map((point) => point[1]))]
    ]
}

/**
 * Bounds complete stored pcurve pole hulls after periodic alignment of the continuous wire.
 *
 * Periodic wire shift correction translates each whole pcurve before UV bounding box expansion
 * unions its poles. Canonical endpoint projection or a union of independently generated
 * pcurve branches can otherwise include the complementary side of the cylinder. Retaining
 * every translated pole also preserves curves which cover a complete period or overshoot.
 * UV bounding box expansion applies this to analytic and spline edges alike; neither the
 * wire edge count nor the sequence of curve types changes that support-box contract.
 * @param {object} bound Connected topological wire.
 * @param {object} surface Cylindrical support surface in document coordinates.
 * @param {object} [options={}] Transfer precision, length factor and optional workingUvOutput.
 * @returns {number[][]|null} Translated pcurve pole and endpoint UVs, or null for unsupported wires.
 */
export function resolveCylinderWirePcurveBoundingUvs(bound, surface, options = {}) {
    if (surface?.type !== 'cylinder' || !(bound?.edges?.length > 0)) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale) || 1
    const face = options.computedFace
    const base = { ...options, lengthUnitScale: scale }
    // UV bounding box expansion obtains the final pcurve lookup. When the
    // transfer is not private, reconstruct that wire with the same repair precision.
    const settings =
        face?.wireOrientationHealed && options.repairPrecision == null && options.workingRepairPrecision == null
            ? resolveFaceRepairSettings(face, base)
            : base
    const retained = face && ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound)
    const entries = retained
        ? bound.edges.map((edge) => retained.get(edge))
        : CylinderWirePcurveContext.buildContext(
              face ?? { sameSense: options.computedFaceSameSense, bounds: [bound] },
              surface,
              { ...settings, samplePolygons: false }
          )?.entries.filter((entry) => bound.edges.includes(entry.edge))
    if (entries) {
        // Boundary analysis bounds the stored curves after topology repair has projected the
        // complete forward wire. Its endpoint cache selects the periodic branch
        // of a later seam-coincident line; independent projection loses that state.
        const points = []
        for (const entry of entries) {
            const domain = NumericOrder.ascending(entry.domain)
            const bounds =
                entry.pcurve.type === 'line'
                    ? {
                          min: StraightPcurve.evaluateSurfaceCurve(entry.pcurve, domain[0]),
                          max: StraightPcurve.evaluateSurfaceCurve(entry.pcurve, domain[1])
                      }
                    : resolvePlanarBsplineBounds(entry.pcurve, ...domain, 0)
            if (!bounds) {
                return null
            }
            const factor = options.workingUvOutput ? 1 : 1 / scale
            points.push([bounds.min[0], bounds.min[1] * factor], [bounds.max[0], bounds.max[1] * factor])
        }
        return points
    }
    const chains = []
    for (const edge of bound.edges) {
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        let domain = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        let pcurve
        if (curve?.type === 'bspline_curve') {
            if (!domain) {
                const parameters = [edge.start, edge.end]
                    .map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings))
                    .sort((first, last) => first - last)
                // STEP topology transfer restores the full interval for a closed edge
                // whose two vertices project to the same supporting parameter.
                domain = parameters.every(Number.isFinite) && parameters[1] > parameters[0] ? parameters : curve.domain
            }
            domain ??= curve.domain
            // Pcurve construction projects the topology access edge interval, independently
            // of the larger supporting 3D spline domain.
            pcurve = PcurveApproximation.build({ ...curve, domain }, surface, settings)
        } else if (curve?.type === 'ellipse') {
            // UV bounding box expansion unions the stored projected ellipse's pole
            // hull just as it does a projected B-spline edge. Keep transfer-unit
            // projection before surface support evaluation and occurrence placement.
            pcurve = EllipseCylinderPcurve.buildProjectedEdgePcurve(edge, curve, surface, settings)
            domain = pcurve?.domain
        } else if (curve?.type === 'circle' || curve?.type === 'line') {
            const lineDomain = curve.type === 'line' ? resolveCylinderPcurveDomain(edge, curve, settings) : null
            if (!domain && curve.type === 'circle') {
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings)
                domain = [range.startParameter, range.endParameter].sort((first, last) => first - last)
            }
            if (lineDomain) {
                domain = lineDomain.domain
            }
            const retained = domain && CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, settings, domain)
            pcurve = retained
                ? {
                      ...retained,
                      ...(retained.type === 'line'
                          ? { origin: [retained.origin[0], retained.origin[1] / scale, 0],
                              direction: [retained.direction[0], retained.direction[1] / scale, 0] }
                          : { controlPoints: retained.controlPoints.map(([u, v]) => [u, v / scale, 0]) }),
                      ...(options.workingUvOutput ? { workingUnitPcurve: retained, parameterScaleFactor: [1, scale] } : {})
                  }
                : (CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, {
                      ...settings,
                      ...(lineDomain ? { workingCurveDomain: lineDomain.workingCurveDomain } : {})
                  }) ??
                  (curve.type === 'line'
                      ? AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, surface, {
                            ...settings,
                            workingCurveDomain: lineDomain.workingCurveDomain
                        })
                      : null))
            if (pcurve && curve.type === 'line') {
                domain = retained?.edgeDomain ?? lineDomain.workingCurveDomain
            }
        }
        if (!pcurve || !domain || domain.some((parameter) => !Number.isFinite(parameter))) {
            return null
        }
        const samples = [domain[0], 0.5 * (domain[0] + domain[1]), domain[1]].map((parameter) => ({
            parameter,
            pcurve,
            uv: options.workingUvOutput
                ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                : pcurve.type === 'line'
                  ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                  : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        }))
        chains.push(edge.curveMatchesEdgeOrientation === false ? samples.reverse() : samples)
    }
    // Topology repair visits the forward working face, composing the face and wire
    // orientations before translating complete pcurves. New pcurves cause both
    // Edge curve repair and Perform to call periodic wire shift correction on that same working wire.
    const reversed = (options.computedFaceSameSense !== false) !== (bound.sameSense !== false)
    let aligned = reversed ? chains.toReversed().map((chain) => chain.toReversed()) : chains
    const passes = bound.edges.some((edge) => !edge.pcurve) ? 2 : 1
    for (let pass = 0; pass < passes; pass += 1) {
        aligned = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(aligned)
    }
    const points = []
    for (const samples of aligned) {
        const pcurve = samples[0].pcurve
        points.push(
            ...samples.map((sample) =>
                options.workingUvOutput
                    ? (WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale])
                    : sample.uv
            )
        )
        if (pcurve.type === 'line') {
            continue
        }
        const working = options.workingUvOutput && pcurve.workingUnitPcurve
        const bounded = working || pcurve
        const parameters = samples.map((sample) => sample.parameter)
        // UV bounding box expansion delegates the retained pcurve interval to
        // 2D curve bounding box, which segments before taking its pole hull.
        const bounds = resolvePlanarBsplineBounds(bounded, Math.min(...parameters), Math.max(...parameters), 0)
        if (!bounds) {
            return null
        }
        const factor = options.workingUvOutput && !working ? scale : 1
        points.push([bounds.min[0], bounds.min[1] * factor], [bounds.max[0], bounds.max[1] * factor])
    }
    return points
}
