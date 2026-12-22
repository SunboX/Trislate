import { PlanarWireOrder } from '../planar/wires/wire-order.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { CircularCurveParameters } from '../curves/circular-point-parameter.mjs'
import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { CircularRailSampling } from '../../mesh/sampler/bands/circular-rail-parameters.mjs'

/**
 * Splits circular edges crossing spherical singularities before pcurve regeneration.
 * Edge curve repair projects each surface singularity onto a curve
 * reported as crossing a degenerate boundary, installs physical child edges in
 * Topology replacement, then retries missing pcurve construction separately on those children. All owners
 * receive the same 3D curve intervals and vertices through that shared context.
 * @param {object[]} faces Transferred shell faces.
 * @param {object} options Source-to-working unit conversion.
 * @returns {object[]} Faces with shared singularity replacements.
 */
export function splitSphericalSingularEdges(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const replacements = new Map()
    let identity = 0
    const wireOwners = new Map()
    for (const face of faces) {
        const type = AnalyticGeometry.describeSurface(face.surface?.entity)?.type
        for (const bound of face.bounds) {
            if (bound.sourceLoopId) {
                wireOwners.set(bound.sourceLoopId, type)
            }
            for (const edge of bound.edges) {
                identity = Math.min(identity, edge.id, edge.startVertexId ?? 0, edge.endVertexId ?? 0)
            }
        }
    }
    identity -= 1
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
        if (surface?.type !== 'sphere') {
            continue
        }
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            if (replacements.has(edge.id)) {
                continue
            }
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (curve?.type !== 'circle') {
                continue
            }
            const workingCurve = { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
            const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve, { ...options, lengthUnitScale: scale })
            const first = Math.min(range.startParameter, range.endParameter)
            const last = Math.max(range.startParameter, range.endParameter)
            const cuts = []
            for (const sign of [1, -1]) {
                // Surface singularity detection uses sphere point evaluation at
                // the natural UV boundary, including cos(pi/2)'s residue.
                const pole = AnalyticGeometry.evaluateSurface(
                    { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale },
                    [0, (sign * Math.PI) / 2]
                ).position
                const parameter = CircularCurveParameters.projectPointParameterInRange(workingCurve, pole, first, last)
                if (parameter === null || parameter - first <= 1e-9 || last - parameter <= 1e-9) {
                    continue
                }
                const point = AnalyticGeometry.evaluateCirclePoint(workingCurve, parameter)
                if (Math.sqrt(point.reduce((sum, value, axis) => sum + (value - pole[axis]) ** 2, 0)) >= 1e-7) {
                    continue
                }
                cuts.push({ parameter, point, vertexId: identity-- })
            }
            cuts.sort((a, b) => a.parameter - b.parameter)
            if (!cuts.length) {
                continue
            }
            const forward = edge.curveMatchesEdgeOrientation !== false
            const endpoints = [
                { parameter: first, position: forward ? edge.start : edge.end, vertexId: forward ? edge.startVertexId : edge.endVertexId },
                ...cuts.map((cut) => ({
                    ...cut,
                    position: WorkingPoint.retain(
                        cut.point.map((value) => value / scale),
                        cut.point,
                        scale
                    )
                })),
                { parameter: last, position: forward ? edge.end : edge.start, vertexId: forward ? edge.endVertexId : edge.startVertexId }
            ]
            const children = endpoints.slice(1).map((end, index) => {
                const start = endpoints[index]
                return {
                    id: identity--,
                    transferredParameterRange: [start.parameter, end.parameter],
                    start: start.position,
                    end: end.position,
                    startVertexId: start.vertexId,
                    endVertexId: end.vertexId,
                    storedWorkingVertices: {
                        scale,
                        points: [start, end].filter((endpoint) => endpoint.point).map((endpoint) => [endpoint.position, endpoint.point])
                    }
                }
            })
            replacements.set(edge.id, {
                children,
                owner: face,
                loopIds: new Set(face.bounds.filter((bound) => bound.edges.includes(edge)).map((bound) => bound.sourceLoopId))
            })
        }
    }
    if (!replacements.size) {
        return faces
    }
    return faces.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => {
            const expanded = {
                ...bound,
                // STEP edge loop transfer caches the wire by source loop identity. A
                // later planar owner's degenerate edge repair removes its unsupported pole
                // bridges, and topology replacement publishes that same wire to earlier owners.
                ...(wireOwners.get(bound.sourceLoopId) === 'plane' ? { publishedWireSurfaceType: 'plane' } : {}),
                edges: bound.edges.flatMap((edge) => {
                    const replacement = replacements.get(edge.id)
                    if (!replacement) {
                        return [edge]
                    }
                    const { children } = replacement
                    const forward = edge.curveMatchesEdgeOrientation !== false
                    // Edge curve repair reverses its replacement ordered wire data for a reversed
                    // source occurrence before wire update publishes that owner.
                    // Wire update uses the splitting owner's oriented ordered wire data. A
                    // different source wire receives topology replacement's stored child
                    // container; the occurrence composes directions, not order.
                    const updatedWire = face === replacement.owner || replacement.loopIds.has(bound.sourceLoopId)
                    return (forward || !updatedWire ? children : children.toReversed()).map((child) => ({
                        ...edge,
                        ...child,
                        sourceEdgeId: edge.sourceEdgeId ?? edge.id,
                        workingParameterRange: undefined,
                        workingParameterScale: undefined,
                        start: forward ? child.start : child.end,
                        end: forward ? child.end : child.start,
                        startVertexId: forward ? child.startVertexId : child.endVertexId,
                        endVertexId: forward ? child.endVertexId : child.startVertexId
                    }))
                })
            }
            // Wire reordering runs after a different wire receives topology replacement children,
            // before wire orientation correction reverses its material side. Keeping the
            // unsorted replacement order changes the first stored planar edge.
            if (AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'plane' && bound.edges.some((edge) => replacements.has(edge.id))) {
                expanded.edges = PlanarWireOrder.reorderPlanarWire(expanded.edges)
            }
            return expanded
        })
    }))
}
