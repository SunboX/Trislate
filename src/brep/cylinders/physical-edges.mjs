import { ParameterAlignment } from '../../mesh/sampler/pcurves/parameter-alignment/repair.mjs'
import { AnalyticSurfacePosition } from '../surfaces/analytic/position.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { selectSharedParameterCurve } from '../../mesh/sampler/pcurves/parameter-alignment/curve-selection.mjs'
import { trimMatchingDomainPcurve } from '../../mesh/sampler/pcurves/matching-domains.mjs'

/**
 * Converts a trimmed constant-U line on a cylinder to a degree-one B-spline.
 * @param {object} physical Input physical supplying `domain`, `buildU`.
 * @param {object} surface Support surface descriptor for this operation with `zAxis`, `radius`, `origin`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {object} Seam curve.
 */
function buildSeamCurve(physical, surface, scale) {
    const domain = physical.domain
    const working = { ...surface, radius: surface.radius * scale, origin: surface.origin.map((value) => value * scale) }
    const origin = AnalyticSurfacePosition.evaluateCylinderPosition(working, physical.buildU, 0)
    const [x, y, z] = surface.zAxis
    const squared = x * x + y * y + z * z
    const direction = squared === 1 ? surface.zAxis : surface.zAxis.map((axis) => axis / Math.sqrt(squared))
    const controlPoints = domain.map((parameter) => origin.map((value, axis) => value + parameter * direction[axis]))
    const workingUnitCurve = {
        type: 'bspline_curve',
        degree: 1,
        periodic: false,
        domain: domain.slice(),
        knotVector: [domain[0], domain[0], domain[1], domain[1]],
        controlPoints,
        weights: null
    }
    return {
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        repairedBsplineCurve: {
            ...workingUnitCurve,
            controlPoints: controlPoints.map((pole) => pole.map((value) => value / scale)),
            workingUnitCurve,
            workingCurveScale: scale
        }
    }
}

/**
 * Builds an oriented edge occurrence from the physical child, its placed 2D curve and its replacement vertices.
 * @param {import("./types.mjs").PhysicalChain} chain Ordered samples and parameter range for one edge occurrence.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {{ lengthUnitScale: number, vertexToleranceById: Map<number, number> }} settings Meshing settings for the current face or occurrence.
 * @param {boolean} [publish=false] Whether to publish.
 * @param {null} [singleOwnerBounds=null] Single owner bounds used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
export function materializeCylinderEdge(chain, surface, settings, publish = false, singleOwnerBounds = null) {
    const { physical, reversed } = chain
    const domain = physical.domain
    // Periodic wire shift correction and wire gap repair use the attached physical 2D curve's own interval.
    // Edge range alignment later reparameterizes the placed curve to the transferred 3D curve interval.
    const matchingDomainTolerance = physical.sharedParameter === false ? 1e-9 : 1e-7
    let pcurve =
        publish && chain.domain.some((value, index) => Math.abs(value - domain[index]) > matchingDomainTolerance)
            ? trimMatchingDomainPcurve(chain.pcurve.workingUnitPcurve ?? chain.pcurve, chain.domain, domain, matchingDomainTolerance)
            : chain.pcurve
    const scale = settings.lengthUnitScale
    const source = physical.sourceEdge ?? chain.edge
    const curve = physical.seam ? (physical.curve ??= buildSeamCurve(physical, surface, scale)) : source.curve
    let tolerance = physical.seam ? 1e-5 / scale : (settings.edgeToleranceById?.get(source.id) ?? source.healedEdgeTolerance)
    if (singleOwnerBounds && pcurve.type === 'bspline_curve') {
        const repaired = fixSingleOwnerPcurve(chain, surface, singleOwnerBounds, pcurve, scale, tolerance)
        pcurve = repaired.pcurve
        tolerance = repaired.tolerance
    }
    const curveType = curve.name
    const parameterScale = curveType === 'LINE' || curveType === 'PARABOLA' ? scale : 1
    const endpoints = reversed ? physical.endpoints.toReversed() : physical.endpoints
    const result = {
        ...source,
        id: physical.id,
        sourceEdgeId: physical.seam ? 0 : (source.sourceEdgeId ?? source.id),
        physicalEdgeIdentity: physical.id,
        curve,
        curveType: physical.seam ? curveType : source.curveType,
        curveMatchesEdgeOrientation: !reversed,
        sameSense: physical.seam ? !reversed : (source.curveSameSense !== false) !== reversed,
        curveSameSense: physical.seam ? true : source.curveSameSense,
        start: endpoints[0].position,
        end: endpoints[1].position,
        startVertexId: endpoints[0].id,
        endVertexId: endpoints[1].id,
        transferredParameterRange: domain.map((value) => value / parameterScale),
        workingParameterRange: domain.slice(),
        workingParameterScale: scale,
        healedEdgeTolerance: tolerance,
        vertexTolerances: endpoints.map((vertex) => vertex.tolerance / scale),
        composedCylinderPcurve: { sourceCurve: curve, surface, scale, pcurve, domain: domain.map((value) => value / parameterScale) }
    }
    return WorkingPoint.retainEdgeVertices(
        result,
        endpoints.map((vertex) => vertex.point),
        scale
    )
}

/**
 * Applies the post-shell edge parameter alignment copy/original comparison to one
 * complete physical 2D curve. Its cylindrical patch supplies the actual geometry evaluation bounds.
 * @param {object} chain Ordered samples and parameter range for one edge occurrence with `physical`, `transfer`.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `origin`.
 * @param {object} bounds Input bounds supplying `rangeU`, `rangeV`.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @returns {{ pcurve: unknown, tolerance: unknown }} Value.
 */
function fixSingleOwnerPcurve(chain, surface, bounds, pcurve, scale, tolerance) {
    const domain = chain.physical.domain
    const workingCurve = { ...chain.transfer.curve, domain }
    const workingSurface = {
        ...surface,
        radius: surface.radius * scale,
        origin: surface.origin.map((coordinate) => coordinate * scale),
        uDomain: bounds.rangeU,
        vDomain: bounds.rangeV,
        uPeriodic: true,
        vPeriodic: false
    }
    const retained = { ...(pcurve.workingUnitPcurve ?? pcurve), domain }
    const workingTolerance = Math.max(1e-7, (tolerance ?? 0) * scale)
    const repair = ParameterAlignment.alignBsplineParameters(workingCurve, workingSurface, retained, workingTolerance)
    if (!repair) {
        return { pcurve, tolerance }
    }
    const selected = selectSharedParameterCurve(workingCurve, workingSurface, retained, repair)
    if (selected.curve === retained) {
        return { pcurve, tolerance }
    }
    return {
        pcurve: { ...selected.curve, controlPoints: selected.curve.controlPoints.map(([u, v]) => [u, v, 0]) },
        tolerance: selected.tolerance / scale
    }
}

/**
 * Publishes faces and their oriented outer and inner wires in child traversal order.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`, `sameSense`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `edgeOwnerSamplingInputs`.
 * @param {unknown[]} groups Input groups supplying `flat`.
 * @param {unknown[]} roots Roots used by the operation.
 * @param {unknown} surfaceBounds Surface bounds used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
export function materializeCylinderRoots(face, surface, settings, groups, roots, surfaceBounds) {
    const representationCounts = new Map()
    for (const chain of groups.flat()) {
        if (chain.physical.sharedParameter === false || chain.physical.sourceEdge?.sharedParameter === false) {
            representationCounts.set(chain.physical, (representationCounts.get(chain.physical) ?? 0) + 1)
        }
        if (chain.physical.seam && !chain.reversed) {
            chain.physical.buildU ??= chain.pcurve.origin[0]
        }
    }
    return roots.map((indexes, splitFaceIndex) => ({
        ...face,
        splitFaceIndex,
        composedCylinderSurfaceBounds: surfaceBounds,
        bounds: indexes.map((groupIndex, wireIndex) => ({
            ...(groups[groupIndex].find((chain) => chain.sourceBound)?.sourceBound ?? face.bounds[0]),
            type: wireIndex === 0 ? 'outer' : 'inner',
            sameSense: face.sameSense !== false,
            edges: groups[groupIndex].map((chain) => {
                // The decision reads all pcurves on this topology record, including other surfaces or the second curve of a seam.
                const singleOwner =
                    representationCounts.get(chain.physical) === 1 &&
                    settings.edgeOwnerSamplingInputs?.get(chain.physical.sourceEdge?.id)?.length === 1
                return materializeCylinderEdge(chain, surface, settings, true, singleOwner ? surfaceBounds : null)
            })
        }))
    }))
}
