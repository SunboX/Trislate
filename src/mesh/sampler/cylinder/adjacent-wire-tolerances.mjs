import { InverseTrigonometry } from '../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { AdjacentPlanarWireHealing } from '../../../brep/planar/healing/adjacent-wire-healing.mjs'
import { ValidatedCylinderFace } from './validated-cylinder-face.mjs'
import { CylinderWirePcurveContext } from './wire-pcurve-context.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'

/**
 * Retains cylindrical wire repairs that change only the tolerance at an intersection.
 * Intersections take place in the stored 2D pcurves, while their error radii and
 * local chord deviations use the original 3D curves. These edge tolerances are
 * subsequently visible to planar owners in shape bounding box expansion, before meshing.
 * @param {object[]} faces Complete shared topology in transfer order. Updates the edge and vertex tolerances in place.
 * @param {object} settings Transfer length factor and model precision.
 * @param {((face: object, surface: object, options: object, context: object, tolerances: Map<object, number>|null) => void)|null} [retainFace=null]
 *     Receives the complete pcurve context and optional working tolerance map before measurement. The loop fills that map in place.
 * @returns {void}
 */
export function prepareCylinderAdjacentWireTolerances(faces, settings, retainFace = null) {
    const scale = Number(settings.lengthUnitScale) || 1
    const state = { scale, edgeToleranceById: new Map(), vertexToleranceById: new Map() }
    const vertices = new Map()
    const contexts = []
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'cylinder') {
            continue
        }
        const options = resolveFaceRepairSettings(face, settings)
        // An external observer can retain or mutate the supplied context. Only the private
        // validation pass takes ownership of the original projection coefficients.
        const transferred =
            retainFace === ValidatedCylinderFace.retainFace ? ValidatedCylinderFace.takeTransferredWire(face, surface, options) : null
        const context = transferred ?? CylinderWirePcurveContext.buildContext(face, surface, options)
        if (!context) {
            continue
        }
        // Shape bounding box calculation's later spline-owner query reads the physical shared edge topology tolerance from this pass.
        const workingTolerances = retainFace && context.entries.some((entry) => entry.workingCurve.type === 'bspline_curve') ? new Map() : null
        retainFace?.(face, surface, options, context, workingTolerances)
        contexts.push({ face, context, options })
        for (const entry of context.entries) {
            const edge = entry.edge
            const previousTolerance = state.edgeToleranceById.get(edge.id) ?? 1e-7 / scale
            const healedTolerance = edge.healedEdgeTolerance ?? 0
            const workingTolerance = measureSharedParameterPcurveTolerance(entry.workingCurve, context.workingSurface, entry.pcurve, {
                domain: entry.domain
            })
            if (workingTolerances && entry.workingCurve.type === 'bspline_curve' && workingTolerance !== null) {
                workingTolerances.set(edge, workingTolerance)
            }
            state.edgeToleranceById.set(edge.id, Math.max(previousTolerance, healedTolerance, (workingTolerance ?? 0) / scale))
            const ids = [edge.startVertexId, edge.endVertexId]
            const points = [edge.start, edge.end]
            const parameters = edge.curveMatchesEdgeOrientation === false ? entry.domain.toReversed() : entry.domain
            for (let endpoint = 0; endpoint < 2; endpoint++) {
                const id = ids[endpoint]
                if (!Number.isFinite(id)) {
                    continue
                }
                if (!vertices.has(id)) {
                    vertices.set(id, { id, point: points[endpoint].map((value) => value * scale), tolerance: 1e-7 })
                }
                const vertex = vertices.get(id)
                const parameter = parameters[endpoint]
                const point = CurveGeometry.evaluatePoint(entry.workingCurve, parameter)
                const uv = value2d(entry.pcurve, parameter)
                const projected = AnalyticGeometry.evaluateSurface(context.workingSurface, uv).position
                vertex.tolerance = Math.max(
                    vertex.tolerance,
                    1.000001 * distance(vertex.point, point),
                    1.000001 * distance(vertex.point, projected),
                    (edge.vertexTolerances?.[endpoint] ?? 0) * scale
                )
                if (globalThis.process?.env?.TRACE_CAD_WIRE_TOLERANCE_VERTEX === String(id)) {
                    console.error(
                        'TRACE_CYLINDER_VERTEX_TOLERANCE',
                        JSON.stringify({
                            faceId: face.id,
                            edgeId: edge.id,
                            vertexId: id,
                            point,
                            uv,
                            projected,
                            vertex: vertex.point,
                            tolerance: vertex.tolerance
                        })
                    )
                }
                state.vertexToleranceById.set(id, vertex.tolerance / scale)
            }
        }
    }
    for (const { face, context, options } of contexts) {
        const wires = face.bounds.map((bound) => {
            const entries = context.entries.filter((entry) => bound.edges.includes(entry.edge))
            const wire = entries.map((entry) => {
                const edge = entry.edge
                const pcurve = entry.pcurve
                const adaptor =
                    pcurve.type === 'bspline_curve'
                        ? {
                              ...pcurve,
                              /**
                               * Evaluates the retained pcurve adaptor.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {number[]} Value.
                               */
                              value(parameter) {
                                  return BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, entry.domain).slice(0, 2)
                              },
                              /**
                               * Evaluates the intersector's first two UV derivatives.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
                               */
                              derivatives(parameter) {
                                  const [point, d1, d2] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 2, {
                                      adaptorBounds: entry.domain
                                  })
                                  return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                              }
                          }
                        : null
                return {
                    id: edge.id,
                    pcurve,
                    curve: adaptor,
                    range: entry.domain,
                    vertices: [vertices.get(edge.startVertexId), vertices.get(edge.endVertexId)],
                    reversed: edge.curveMatchesEdgeOrientation === false,
                    sharedParameter: edge.sharedParameter !== false,
                    /**
                     * Computes value2d for adjacent wire tolerances.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} UV coordinates at the requested curve parameter.
                     */
                    value2d: (parameter) => value2d(pcurve, parameter),
                    // Wire analysis and local deviation calculation read curve point evaluation,
                    // independently of the cached geometry evaluation used by intersections.
                    /**
                     * Computes value3d for adjacent wire tolerances.
                     * @param {number} parameter Parameter on the input curve, in its own parameterization.
                     * @returns {number[]} XYZ coordinates at the requested curve parameter.
                     */
                    value3d: (parameter) =>
                        entry.workingCurve.type === 'bspline_curve'
                            ? BsplineCurve.evaluateParametricPosition(entry.workingCurve, parameter)
                            : CurveGeometry.evaluatePoint(entry.workingCurve, parameter)
                }
            })
            return (face.sameSense !== false) !== (bound.sameSense !== false)
                ? wire.toReversed().map((edge) => ({ ...edge, reversed: !edge.reversed, vertices: edge.vertices.toReversed() }))
                : wire
        })
        if (wires.some((wire) => wire.some((edge) => edge.vertices.some((vertex) => !vertex)))) {
            continue
        }
        // Wire analysis compares twice the larger U/V surface resolution.
        const radius = context.workingSurface.radius
        AdjacentPlanarWireHealing.healPlanarAdjacentWireTolerances(wires, options, state, (tolerance) => {
            const ratio = radius > 1e-7 ? tolerance / (2 * radius) : 0
            const uResolution = ratio <= 1 ? 2 * InverseTrigonometry.asin(ratio) : 2 * Math.PI
            return 2 * Math.max(uResolution, tolerance)
        })
    }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                const tolerance = state.edgeToleranceById.get(edge.id)
                if (tolerance > (edge.healedEdgeTolerance ?? 0)) {
                    edge.healedEdgeTolerance = tolerance
                }
                edge.vertexTolerances = [edge.startVertexId, edge.endVertexId].map((id, index) =>
                    Math.max(edge.vertexTolerances?.[index] ?? 0, state.vertexToleranceById.get(id) ?? 0)
                )
            }
        }
    }
}

/**
 * Evaluates a stored direct pcurve, independently of its polygon samples.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number[]} UV coordinates at the requested curve parameter.
 */
function value2d(pcurve, parameter) {
    return pcurve.type === 'line'
        ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter, false)
        : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
}

/**
 * Computes 3D point's component-ordered distance.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} last Last sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, last) {
    const delta = first.map((value, axis) => value - last[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
