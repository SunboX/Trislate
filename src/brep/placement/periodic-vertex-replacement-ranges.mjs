import { PeriodicCircleSeam } from '../../mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { CylinderSplineCuts } from '../../mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { PeriodicReplacementRange } from '../../mesh/sampler/periodic/replacement-range.mjs'
import { transferParametricEdge } from '../transfer/parametric-edge-transfer.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../mesh/sampler/periodic/analytic-edge-domain.mjs'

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
