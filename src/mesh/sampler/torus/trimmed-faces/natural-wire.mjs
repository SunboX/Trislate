import { TorusSeamCurve } from './pcurves/seam-curve.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { RailCurveDerivatives } from '../../bspline/rails/curve-derivative-state.mjs'
import { buildWorkingToroidalSurface } from './polygon-sample.mjs'

/**
 * Allocates the two physical seam edges of face construction's torus rectangle.
 * UV wire translation rebuilds each shared 3D edge after translating its two pcurves;
 * Meshing then registers both occurrences before visiting the next physical edge.
 * @param {object} surface Toroidal support.
 * @param {object} settings Meshing settings.
 * @param {object} natural Natural rectangle and hole coefficient translations.
 * @param {object} hole Existing wire, or the combined frontier of several wires, after coefficient translation and mesh repair.
 * @returns {object|null} Combined outer and inner frontier in allocation order.
 */
export function buildToroidalNaturalWire(surface, settings, natural, hole) {
    const [[left, right], [bottom, top]] = natural.bounds
    const edgeSettings = EdgeSamplingSettings.resolveTransferredShapeMeshingSettings(settings)
    // Face construction stores the meridian's right pcurve first and the
    // latitude's bottom pcurve first. 3D edge curve reconstruction consumes that representation.
    const meridian = buildIsoEdge(surface, [right, bottom], 1, edgeSettings, [
        [left, bottom],
        [right, bottom]
    ])
    const latitude = buildIsoEdge(surface, [left, bottom], 0, edgeSettings, [
        [left, bottom],
        [left, top]
    ])
    if (!meridian || !latitude) {
        return null
    }
    const frontierLoop = []
    const vertexNodes = new Map()
    const polygons = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const scale = Number(settings.lengthUnitScale) || 1
    // Face construction uses the (0, 0) vertex at all four corners. When UV wire translation runs,
    // its last edge is the reversed upper latitude, whose first parameter is its upper end.
    // Natural boundary insertion skips that update for shifts smaller than parameter tolerance.
    const cornerUv = Math.sqrt(left * left + bottom * bottom) < 1e-9 ? [0, 0] : [right, top]
    const cornerPosition = AnalyticGeometry.evaluateSurface(surface, cornerUv).position
    const workingCorner =
        scale === 1 ? cornerPosition : AnalyticGeometry.evaluateSurface(buildWorkingToroidalSurface(surface, scale), cornerUv).position
    for (const [edge, origin, reversed] of [
        [meridian, [left, bottom], true],
        [meridian, [right, bottom], false],
        [latitude, [left, bottom], false],
        [latitude, [left, top], true]
    ]) {
        const polygon = []
        for (let index = 0; index < edge.parameters.length; index++) {
            const parameter = edge.parameters[index]
            const uv = origin.slice()
            uv[edge.axis] += parameter
            const endpoint = index === 0 || index === edge.parameters.length - 1
            const key = endpoint ? `${uv[0]}:${uv[1]}` : null
            let node = endpoint ? vertexNodes.get(key) : undefined
            if (node === undefined) {
                node = frontierLoop.length
                const position = endpoint ? cornerPosition.slice() : BsplineCurve.evaluatePoint(edge.curve, parameter)
                let working = endpoint ? workingCorner : position
                // Curve sampling evaluates the transferred spline poles for the mesh's 3D polygon.
                if (!endpoint && scale !== 1) {
                    working = BsplineCurve.evaluatePoint(edge.curve.workingUnitCurve, parameter)
                }
                frontierLoop.push({ uv, position: WorkingPoint.retain(position, working, scale) })
                if (endpoint) {
                    vertexNodes.set(key, node)
                }
            }
            polygon.push(node)
        }
        polygons.push(polygon)
        for (let index = 0; index + 1 < polygon.length; index++) {
            const pair = [polygon[index], polygon[index + 1]]
            constraintEdges.push(pair)
            boundaryConstraintEdges.push(reversed ? pair.toReversed() : pair)
        }
    }
    const [leftPolygon, rightPolygon, bottomPolygon, topPolygon] = polygons
    const outerCycle = [
        ...leftPolygon.toReversed().slice(0, -1),
        ...bottomPolygon.slice(0, -1),
        ...rightPolygon.slice(0, -1),
        ...topPolygon.toReversed().slice(0, -1)
    ]
    const classifierLoop = outerCycle.map((index) => frontierLoop[index])
    const offset = frontierLoop.length
    frontierLoop.push(...hole.frontierLoop)
    constraintEdges.push(...hole.constraintEdges.map((pair) => pair.map((index) => index + offset)))
    // The isolated analytic allocator puts material on the left of its wire.
    // Natural-bound repair retains that original trim as a hole in the outer face.
    boundaryConstraintEdges.push(...hole.boundaryConstraintEdges.map(([a, b]) => [b + offset, a + offset]))
    classifierLoop.parameterSamples = frontierLoop
    return {
        classifierLoop,
        classifierBoundaryUvs: classifierLoop.map((sample) => sample.uv),
        innerBoundaryUvs: hole.innerBoundaryUvs ?? [hole.classifierBoundaryUvs],
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        edgePolygons: [...polygons, ...hole.edgePolygons.map((polygon) => polygon.map((index) => index + offset))],
        edgeParameters: [meridian.parameters, meridian.parameters, latitude.parameters, latitude.parameters, ...hole.edgeParameters]
    }
}

/**
 * Samples a rebuilt natural seam and applies every owner-pcurve midpoint split.
 * @param {object} surface Toroidal support.
 * @param {number[]} origin Line origin used to rebuild the shared 3D edge.
 * @param {number} axis Varying parametric axis.
 * @param {object} settings Transferred shape meshing budget.
 * @param {number[][]} pcurveOrigins Both occurrences in stored order.
 * @returns {object|null} Rebuilt curve and retained parameters.
 */
function buildIsoEdge(surface, origin, axis, settings, pcurveOrigins) {
    const period = Math.PI * 2
    const curve = TorusSeamCurve.approximateIsoCurve(surface, origin, axis, 0, period, settings)
    // The shared approximator currently supports a single polynomial span.
    // Fall back when adaptive approximation would need additional spans rather than accepting an inaccurate curve.
    if (curve.maximumApproximationError > 1e-5) {
        return null
    }
    // 3D edge curve reconstruction creates poles directly in transferred coordinates. Preserve that
    // lattice; dividing poles into source units and multiplying them back changes
    // Curve sampling step estimates at non-unit output scales.
    const evaluation = {
        coordinatesInWorkingUnits: true,
        derivativesInWorkingUnits: true,
        /**
         * Evaluates the rebuilt curve before any public-unit conversion.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} XYZ position at the requested parameter.
         */
        evaluatePoint(parameter) {
            return BsplineCurve.evaluatePoint(curve.workingUnitCurve, parameter)
        },
        /**
         * Evaluates the derivative cache on its retained working poles.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
         */
        evaluateDerivativeState(parameter) {
            return RailCurveDerivatives.evaluateBsplineCurveDerivativeState(curve.workingUnitCurve, parameter)
        }
    }
    let parameters = TangentialDeflection.resolveBsplineParameters(curve, 0, period, settings, { evaluation })
    // Pcurve deflection refinement records the original node count before visiting any owners,
    // then reads that many entries from the evolving sorted discretization.
    const initialCount = parameters.length
    for (const pcurveOrigin of pcurveOrigins) {
        parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings, {
            initialNodeCount: initialCount,
            evaluation: {
                /**
                 * Evaluates the raw translated 2D line used by segment refinement.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv(parameter) {
                    const uv = pcurveOrigin.slice()
                    uv[axis] += parameter
                    return uv
                }
            }
        })
    }
    return { curve, parameters, axis }
}
