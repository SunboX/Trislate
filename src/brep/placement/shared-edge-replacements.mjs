import { PeriodicCircleSeam, PeriodicReplacementRange } from '../../mesh/sampler/periodic/seam-edge-sampling.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../mesh/sampler/periodic/wire-domain.mjs'

/**
 * Applies shared replacements while retaining each recipient face's own pcurve and source geometry.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`, `pcurveTransferBounds`.
 * @param {Map<number, import('./types.mjs').SharedReplacement>} replacements Parts of the divided edges by the identity of the edge.
 * @param {number} [faceIndex=0] Place of the face in the shell.
 * @returns {object} Face with the parts instead of the divided edges.
 */
export function applySharedReplacements(face, replacements, faceIndex = 0) {
    if (replacements.size === 0 || !face.bounds.some((bound) => bound.edges.some((edge) => replacements.has(edge.id)))) {
        return face
    }
    // The mesher sorts the edges of a wire by their ends in the parameter plane. A wire through a pole of a ball first needs edges between
    // the branches of this pole, which only the neighbors on the way along the wire show.
    const isTraversed = AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'sphere'
    return {
        ...face,
        // A face creates its pcurves before a later face divides its edges. A
        // replacement trims that stored curve rather than projecting a new
        // curve over each shortened interval.
        pcurveTransferBounds: face.pcurveTransferBounds ?? face.bounds,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            ...(bound.edges.some((edge) => replacements.get(edge.id)?.physicalWire) ? { physicalWireReplacements: true } : {}),
            edges: bound.edges.flatMap((edge) => expandSharedEdge(edge, replacements, isTraversed, faceIndex))
        }))
    }
}

/**
 * Applies topology replacement recursively when one replacement child was subsequently split.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`, `curveMatchesEdgeOrientation`.
 * @param {Map<number, import('./types.mjs').SharedReplacement>} replacements Parts of the divided edges by the identity of the edge.
 * @param {boolean} isTraversed Whether the parts follow each other in the direction of the wire. Otherwise they keep the order of the
 *     curve.
 * @param {number} faceIndex Place of the face in the shell.
 * @returns {object[]} Parts of the edge, or the edge itself.
 */
function expandSharedEdge(edge, replacements, isTraversed, faceIndex) {
    const replacement = replacements.get(edge.id)
    if (!replacement) {
        return [edge]
    }
    const reversed = edge.curveMatchesEdgeOrientation !== replacement.forward
    // Replacement lookup reverses the replacement wire's orientation.
    // Topology replacement then iterates its stored children: composition
    // reverses each occurrence without reversing the child allocation order.
    const pieces = reversed ? replacement.pieces.map(reverseSharedEdgeOccurrence) : replacement.pieces.slice()
    if (reversed && isTraversed) {
        pieces.reverse()
    }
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
        // A face behind the dividing one meets the parts before it creates its pcurves.
        ...(replacement.faceIndex < faceIndex ? { transferredOwnerPcurve: undefined } : {}),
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
    return occurrences.flatMap((piece) => (piece.id === edge.id ? [piece] : expandSharedEdge(piece, replacements, isTraversed, faceIndex)))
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

/**
 * Copies incident curve ranges when shell assembly protects a split analytic edge's endpoints.
 * Wire splitting along a line replaces both original vertices before its first
 * split. Rebuild every incident edge after replacing the vertices and
 * copy its range, including uncut lines and ellipses whose geometric endpoints do not move.
 * @param {object[]} faces Healed faces sharing one topology replacement context.
 * @param {object} options STEP transfer units and precision.
 * @returns {object[]} Faces retaining the copied incident curve intervals.
 */
export function retainPeriodicVertexReplacementRanges(faces, options = {}) {
    // Missing seam repair returns before shell assembly for an open
    // support. The analytic range-copy pass has no donor on a plane or spline.
    if (!faces.some((face) => isPeriodicCutOwner(AnalyticGeometry.describeSurface(face.surface?.entity)?.type))) {
        return faces
    }
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
    const settings = { ...options, edgeOwnerSamplingInputs: owners }
    // Face repair composes one physical face at the current topology replacement revision.
    // This first pass reads the same owner wires for all incident circles. It ends
    // before any copied range is published. Explicit projection histories and
    // seam traces keep their individual face visits.
    const circleCutOptions = {
        preparedOwners: options.activeHealingFaceIds?.size || options.periodicPcurveOccurrences ||
            options.storedPcurveProjectionCache || globalThis.process?.env?.TRACE_CAD_PERIODIC_MISSING_SEAM
            ? null
            : new WeakMap()
    }
    const splitEdges = new Set()
    const replacedVertices = new Set()
    for (const [id, entries] of owners) {
        const edge = entries[0].edge
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const domain = curve?.type === 'ellipse' ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings) : null
        const isSplit =
            curve?.type === 'circle'
                ? PeriodicCircleSeam.resolveMissingSeamCuts(edge, curve, settings, circleCutOptions)
                : curve?.type === 'ellipse'
                  ? domain && CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts(edge, domain, settings).length > 0
                  : false
        if (!isSplit) {
            continue
        }
        splitEdges.add(id)
        for (const vertex of [edge.startVertexId, edge.endVertexId]) {
            if (Number.isFinite(vertex)) {
                replacedVertices.add(vertex)
            }
        }
    }
    if (!replacedVertices.size) {
        return faces
    }
    const ranges = new Map()
    for (const [id, entries] of owners) {
        const edge = entries[0].edge
        if (splitEdges.has(id) || ![edge.startVertexId, edge.endVertexId].some((vertex) => replacedVertices.has(vertex))) {
            continue
        }
        const { curve, range } = transferParametricEdge(edge, options)
        if (!curve || !range.every(Number.isFinite) || range[1] <= range[0]) {
            continue
        }
        const copied = ['circle', 'ellipse'].includes(curve.type)
            ? PeriodicReplacementRange.copyRange(...range, ...range, 2 * Math.PI)
            : PeriodicReplacementRange.copyEdgeReplacementRange(...range, ...range)
        const scale = ['line', 'parabola'].includes(curve.type) ? (options.lengthUnitScale ?? 1) : 1
        ranges.set(id, {
            transferredParameterRange: copied.map((parameter) => parameter / scale),
            // Edge range copy works in working units. Converting a copied line range
            // back to document units and scaling it again can lose its final ULP.
            workingParameterRange: copied,
            workingParameterScale: options.lengthUnitScale ?? 1
        })
    }
    return faces.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            edges: bound.edges.map((edge) => (ranges.has(edge.id) ? { ...edge, ...ranges.get(edge.id) } : edge))
        }))
    }))
}


/**
 * Supports whose analytic shell assembly cuts can copy a circular or elliptic edge and its incident vertices.
 * @param {unknown} type Type used by the operation.
 * @returns {boolean} Whether the input meets the periodic cut owner condition.
 */
function isPeriodicCutOwner(type) {
    return type === 'cylinder' || type === 'cone' || type === 'sphere' || type === 'torus'
}
