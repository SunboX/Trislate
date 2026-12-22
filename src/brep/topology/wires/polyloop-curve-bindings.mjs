import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { transferPolyloopLine } from '../../curves/polyloop-line.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../mesh/sampler/pcurves/shared-parameter-validation.mjs'

/**
 * Retains polygon loop transfer's first-owner line and later bound-edge orientation.
 * STEP's point-pair binder shares generated edges by point identity. Later owners
 * reuse the first 3D line and compose the stored edge orientation with their face.
 * Run before shell grouping so subsequent face reordering cannot change ownership.
 * @param {object[]} faces Faces in source transfer order.
 * @param {{edges: Map, conflictingRanges: Set<number>}} [transfer] Point pairs owned by one STEP builder invocation.
 * @returns {Set<number>} Shared edges whose geometric and owner-pcurve endpoints run in opposite directions.
 */
export function bindPolyloopCurves(faces, transfer = { edges: new Map(), conflictingRanges: new Set() }) {
    const { edges: bindings, conflictingRanges } = transfer
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                if (edge.sourceCurveType !== 'POLY_LOOP' || edge.startVertexId == null || edge.endVertexId == null) {
                    continue
                }
                const key = [Math.min(edge.startVertexId, edge.endVertexId), Math.max(edge.startVertexId, edge.endVertexId)].join(':')
                const binding = bindings.get(key)
                if (binding) {
                    edge.polylineCurveForward = binding.faceForward !== (face.sameSense !== false)
                    edge.id = binding.id
                    const forward = edge.polylineCurveForward
                    const start = forward ? binding.from : binding.to
                    if (edge.startVertexId !== start) {
                        conflictingRanges.add(binding.id)
                    }
                    edge.startVertexId = start
                    edge.endVertexId = forward ? binding.to : binding.from
                    edge.start = forward ? binding.origin : binding.end
                    edge.end = forward ? binding.end : binding.origin
                    edge.polylineCurveOrigin = binding.origin
                    edge.polylineCurveEnd = binding.end
                } else {
                    bindings.set(key, {
                        id: edge.id,
                        from: edge.startVertexId,
                        to: edge.endVertexId,
                        origin: edge.start,
                        end: edge.end,
                        faceForward: face.sameSense !== false
                    })
                    edge.polylineCurveForward = true
                    edge.polylineCurveOrigin = edge.start
                    edge.polylineCurveEnd = edge.end
                }
            }
        }
    }
    return conflictingRanges
}

/**
 * Applies edge parameter alignment after shell repair to a shared chord and its incident vertices.
 * @param {unknown} groups Groups used by the operation.
 * @param {Set<unknown>} conflictingRanges Input conflicting ranges supplying `size`.
 * @param {{ fixPlanarIntersections?: boolean, topologyDocumentInputs?: object, lengthUnitScale: unknown, diagnostics: unknown, modelPrecision: unknown }} options Optional overrides for this operation with `lengthUnitScale`.
 * @returns {unknown} Value produced by the current operation.
 */
export function publishPolyloopTolerances(groups, conflictingRanges, options) {
    if (!conflictingRanges.size) {
        return groups
    }
    const scale = options.lengthUnitScale ?? 1
    const edges = new Map()
    const vertices = new Map()
    for (const faces of groups) {
        for (const face of faces) {
            const plane = AnalyticGeometry.describeSurface(face.surface?.entity)
            if (plane?.type !== 'plane') {
                continue
            }
            const workingPlane = { ...plane, origin: plane.origin.map((coordinate) => coordinate * scale) }
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    if (!conflictingRanges.has(edge.sourceEdgeId ?? edge.id)) {
                        continue
                    }
                    const line = transferPolyloopLine(edge, plane, scale)
                    if (!line) {
                        continue
                    }
                    const measured = measureSharedParameterPcurveTolerance(line.curve, workingPlane, line.pcurve, {
                        domain: line.range,
                        evaluateUv: line.pcurve.evaluateUv
                    })
                    if (measured === null) {
                        continue
                    }
                    const tolerance = Math.max(measured / scale, edge.healedEdgeTolerance ?? 0, edges.get(edge.id) ?? 0)
                    edges.set(edge.id, tolerance)
                    for (const id of [edge.startVertexId, edge.endVertexId]) {
                        vertices.set(id, Math.max(vertices.get(id) ?? 0, tolerance))
                    }
                }
            }
        }
    }
    for (const faces of groups) {
        for (const face of faces) {
            for (const bound of face.bounds) {
                for (const edge of bound.edges) {
                    if (edges.has(edge.id)) {
                        edge.healedEdgeTolerance = edges.get(edge.id)
                    }
                    const ids = [edge.startVertexId, edge.endVertexId]
                    if (ids.some((id) => vertices.has(id))) {
                        edge.vertexTolerances = ids.map((id, index) => Math.max(edge.vertexTolerances?.[index] ?? 0, vertices.get(id) ?? 0))
                    }
                }
            }
        }
    }
    return groups
}
