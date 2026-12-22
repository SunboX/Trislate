/**
 * Applies shared replacements while retaining each recipient face's own pcurve and source geometry.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`, `pcurveTransferBounds`.
 * @param {Map<unknown, unknown>} replacements Input replacements supplying `size`.
 * @returns {object} Value.
 */
export function applySharedReplacements(face, replacements) {
    if (replacements.size === 0 || !face.bounds.some((bound) => bound.edges.some((edge) => replacements.has(edge.id)))) {
        return face
    }
    return {
        ...face,
        // STEP creates every owner's pcurve before a neighboring face applies
        // Topology replacement cuts. A replacement trims that stored curve rather than
        // projecting a new curve over each shortened interval.
        pcurveTransferBounds: face.pcurveTransferBounds ?? face.bounds,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            ...(bound.edges.some((edge) => replacements.get(edge.id)?.physicalWire) ? { physicalWireReplacements: true } : {}),
            edges: bound.edges.flatMap((edge) => expandSharedEdge(edge, replacements))
        }))
    }
}

/**
 * Applies topology replacement recursively when one replacement child was subsequently split.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`, `curveMatchesEdgeOrientation`.
 * @param {Map<unknown, unknown>} replacements Replacements used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function expandSharedEdge(edge, replacements) {
    const replacement = replacements.get(edge.id)
    if (!replacement) {
        return [edge]
    }
    const reversed = edge.curveMatchesEdgeOrientation !== replacement.forward
    // Replacement lookup reverses the replacement wire's orientation.
    // Topology replacement then iterates its stored children: composition
    // reverses each occurrence without reversing the child allocation order.
    const pieces = reversed ? replacement.pieces.map(reverseSharedEdgeOccurrence) : replacement.pieces
    // Topology replacement reverses a parent occurrence while preserving the forward wire of its physical children.
    // Repeated occurrences of one source edge own separate replacement groups.
    const parent = replacement.physicalWire && pieces.length > 1 ? edge.physicalParentOccurrence ?? {} : null
    const occurrences = pieces.map((piece) => ({
        ...edge,
        ...(replacement.physicalWire
            ? {
                  physicalEdgeIdentity: piece.id,
                  curve: piece.curve,
                  curveType: piece.curveType,
                  curveSameSense: piece.curveSameSense,
                  sameSense: (piece.curveSameSense !== false) === (piece.curveMatchesEdgeOrientation !== false)
              }
            : {}),
        ...(parent ? { physicalParentOccurrence: parent } : {}),
        id: piece.id,
        sourceEdgeId: piece.sourceEdgeId,
        sharedParameter: piece.sharedParameter,
        transferredParameterRange: piece.transferredParameterRange,
        // A replacement's trimmed interval supersedes its parent's
        // retained 3D curve range in both document and working units.
        workingParameterRange: piece.workingParameterRange,
        workingParameterScale: piece.workingParameterScale,
        startVertexId: piece.startVertexId,
        endVertexId: piece.endVertexId,
        start: piece.start,
        end: piece.end,
        vertexTolerance: piece.vertexTolerance,
        vertexTolerances: piece.vertexTolerances,
        storedWorkingVertices: piece.storedWorkingVertices,
        curveMatchesEdgeOrientation: piece.curveMatchesEdgeOrientation
    }))

    if (!replacement.physicalWire || !occurrences.some((piece) => piece.id !== edge.id && replacements.has(piece.id))) {
        return occurrences
    }
    return occurrences.flatMap((piece) => (piece.id === edge.id ? [piece] : expandSharedEdge(piece, replacements)))
}

/**
 * Reverses a shared replacement occurrence for its opposite owner.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `storedWorkingVertices`, `vertexTolerances`, `transferredVertexTolerances`.
 * @returns {object} Value.
 */
export function reverseSharedEdgeOccurrence(edge) {
    return {
        ...edge,
        sameSense: !edge.sameSense,
        ...(edge.storedWorkingVertices
            ? { storedWorkingVertices: { ...edge.storedWorkingVertices, points: edge.storedWorkingVertices.points.toReversed() } }
            : {}),
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        start: edge.end,
        end: edge.start,
        ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}
