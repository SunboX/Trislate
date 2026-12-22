import { PlanarAnalyticPcurve } from '../geometry/analytic-pcurve.mjs'
import { StepMeshingScope } from '../../transfer/private-step-meshing-scope.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { transferPolyloopLine } from '../../curves/polyloop-line.mjs'
import { buildPlanarBsplinePcurve } from '../geometry/bspline-pcurve.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'

/**
 * Creates transferred planar edge adaptors in working units before topology repair.
 * STEP edge sense establishes the ordered projection vertices; 3D edge parameter adjustment can
 * then change their curve interval without changing those topology vertices.
 *
 * @param {object} face Planar topology face.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options] Document transfer units.
 * @param {boolean} [areaOnly=false] Whether signed wire area is the only consumer.
 * @returns {object[][]} Oriented wire edge adaptors with shared vertex objects.
 */
export function transferPlanarFaceWires(face, options = {}, areaOnly = false) {
    const scale = options.lengthUnitScale ?? 1
    const plane = AnalyticGeometry.describeSurface(face.surface.entity)
    const computedPlane = { ...plane, origin: plane.origin.map((value) => value * scale) }
    const vertices = options.transferVertices ?? new Map()
    /**
     * Gets one shared vertex in working units.
     * @param {unknown} id Identity used to look up or register this item.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(id, point) {
        if (!vertices.has(id)) {
            vertices.set(id, { id, point: WorkingPoint.read(point, scale) ?? point.map((value) => value * scale), tolerance: 1e-7 })
        }
        return vertices.get(id)
    }
    return face.bounds.map((bound) => {
        const occurrences = bound.sameSense === false ? bound.edges.toReversed().map(reverseOccurrence) : bound.edges
        return occurrences.map((edge) => {
            const polygon = transferPolyloopLine(edge, plane, scale)
            const { sourceCurve, curve, range, value3d } = polygon ?? transferParametricEdge(edge, options)
            const reversed = polygon?.reversed ?? !edge.curveMatchesEdgeOrientation
            // When the edge and pcurve share their parameterization, evaluate the 3D curve
            // directly. This evaluation is independent of the adaptor's cached polynomial.
            /** Evaluates the unadapted 3D curve support for shared parameterization intersection points. */
            const directValue3d =
                curve?.type === 'bspline_curve'
                    ? (parameter) => BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
                    : value3d
            let orderedVertices, projectionVertices
            if (!areaOnly) {
                orderedVertices = [vertex(edge.startVertexId, edge.start), vertex(edge.endVertexId, edge.end)]
                // Topology repair has already repaired shared owner pcurve endpoints before
                // this later planar intersection stage constructs its local adaptors.
                for (const [index, vertex] of orderedVertices.entries()) {
                    vertex.tolerance = Math.max(vertex.tolerance, (edge.vertexTolerances?.[index] ?? 0) * scale)
                }
                projectionVertices = reversed ? orderedVertices.toReversed() : orderedVertices
            }
            // Geometric projection first projects the 3D poles onto the plane, then
            // Curve projection converts those poles to UV. Omitting the first operation
            // perturbs near-tangent intersection parameters even for coplanar input.
            const projection =
                curve?.type === 'bspline_curve'
                    ? buildPlanarBsplinePcurve(
                          curve,
                          computedPlane,
                          { adaptorBounds: range },
                          StepMeshingScope.capturePrivateStepGeometryInput(sourceCurve)
                      )
                    : null
            // Planar pcurve projection projects the complete analytic curve before
            // evaluating its pcurve. Projecting individual 3D samples loses that
            // retained conic's parameterization and coefficient arithmetic.
            const analyticProjection =
                polygon?.pcurve ?? PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(sourceCurve, plane, { lengthUnitScale: scale }, { adaptorBounds: range })
            const projected = projection?.pcurve ?? (analyticProjection?.type === 'bspline_curve' ? analyticProjection : null)
            const value2d =
                projection?.evaluateUv ?? analyticProjection?.evaluateUv ?? ((parameter) => AnalyticGeometry.projectToSurface(computedPlane, directValue3d(parameter)))
            // Outer boundary test uses signed wire area on a single wire.
            // Its local 2D curve adaptor needs the range and pcurve, without a
            // vertex-tolerance pass or 3D endpoints for the wire explorer.
            if (areaOnly) {
                return { curve: projected, curveType: curve?.type ?? 'line', radius: curve?.radius, range, value2d, reversed }
            }
            const adaptor = projected
                ? {
                      ...projected,
                      value: projection?.evaluateUv ?? analyticProjection.evaluateUv,
                      /**
                       * Computes derivatives for wire transfer.
                       * @param {number} parameter Parameter on the input curve, in its own parameterization.
                       * @returns {{ point: number[], d1: number[], d2: number[] }} Value.
                       */
                      derivatives: (parameter) => {
                          // Second derivative uses local adaptor boundaries and permits extrapolation.
                          const [point, d1, d2] = BsplineCurve.evaluateDerivatives(projected, parameter, 2, {
                              clampParameter: false,
                              adaptorBounds: range
                          })
                          return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
                      }
                  }
                : null
            for (let endpoint = 0; endpoint < 2; endpoint += 1) {
                const projectedPoint = directValue3d(range[endpoint])
                const vertex = projectionVertices[endpoint]
                vertex.tolerance = Math.max(
                    vertex.tolerance,
                    Math.hypot(...projectedPoint.map((value, axis) => value - vertex.point[axis])) * 1.000001
                )
            }
            return {
                id: edge.id,
                sourceEdge: edge,
                spatialCurve: curve,
                sourcePlane: plane,
                curve:
                    adaptor ??
                    (analyticProjection?.type === 'line'
                        ? {
                              ...analyticProjection,
                              value: analyticProjection.evaluateUv,
                              /**
                               * Evaluates the exact derivatives of the retained planar line.
                               * @param {number} parameter Parameter on the input curve, in its own parameterization.
                               * @returns {{ point: unknown, d1: unknown, d2: number[] }} Value.
                               */
                              derivatives(parameter) {
                                  return { point: analyticProjection.evaluateUv(parameter), d1: analyticProjection.direction, d2: [0, 0] }
                              }
                          }
                        : null),
                pcurve: adaptor ?? analyticProjection,
                curveType: curve?.type ?? 'line',
                radius: curve?.radius,
                range,
                value3d: directValue3d,
                value2d,
                vertices: orderedVertices,
                reversed,
                sharedParameter: edge.sharedParameter !== false,
                scale
            }
        })
    })
}

/**
 * Reverses a STEP bound occurrence into the forward face traversal.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseOccurrence(edge) {
    return {
        ...edge,
        sameSense: !edge.sameSense,
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        start: edge.end,
        end: edge.start,
        ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}
