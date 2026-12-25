import { TransferredEdgeRange } from '../../../brep/transfer/edge-ranges.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection, StepMeshingScope } from '../../../brep/transfer/step-meshing-scope.mjs'
import { WirePcurveSupport, buildDegeneratedPcurveSamples } from '../pcurves/wire-pcurves.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { RevolutionTips } from '../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'

/**
 * Applies the STEP transfer projection tolerance for one shared topological vertex.
 *
 * @param {object} previousEdge Previous incident edge.
 * @param {object} currentEdge Current incident edge.
 * @param {number} sharedVertexId Shared STEP vertex id.
 * @param {number} baseTolerance Base tolerance in document coordinates.
 * @param {object} settings Transfer units and projection precision.
 * @returns {number} Largest local vertex-to-curve projection tolerance.
 * @private
 */
export function resolveTransferredCurveVertexTolerance(previousEdge, currentEdge, sharedVertexId, baseTolerance, settings) {
    let tolerance = baseTolerance
    for (const edge of [previousEdge, currentEdge]) {
        const point = edge?.startVertexId === sharedVertexId ? edge?.start : edge?.endVertexId === sharedVertexId ? edge?.end : null
        let curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (!Array.isArray(point) || !curve) {
            continue
        }

        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (curve.type === 'line' && range) {
            curve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
        }
        const parameter = range?.[edge.startVertexId === sharedVertexId ? 0 : 1] ??
            (curve.type === 'bspline_curve'
                ? StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings)
                : CurveGeometry.findClosestParameter(curve, point))
        if (!Number.isFinite(parameter)) {
            continue
        }
        const curvePoint = CurveGeometry.evaluatePoint(curve, parameter)
        const distance = Math.hypot(
            curvePoint[0] - point[0],
            curvePoint[1] - point[1],
            curvePoint[2] - point[2]
        )
        if (Number.isFinite(distance)) {
            tolerance = Math.max(tolerance, distance * 1.000001)
        }
    }
    return tolerance
}

/**
 * Inserts missing degenerate edges using wire degeneracy check.
 *
 * A bounded surface can map a complete parameter boundary to one 3D vertex. The solver
 * preserves a line between the incident pcurve endpoints instead of joining those
 * endpoints through wire gap repair. The generated edge has no source STEP curve.
 *
 * @param {object[]} edges Edges in topological wire order.
 * @param {object[][]} chains Retained pcurve samples in the same order.
 * @param {object} surface B-spline, conical or revolution support surface.
 * @param {{lengthUnitScale?: number, repairPrecision?: number, modelPrecision?: number,
 *     vertexToleranceById?: Map<number, number>, surfaceProjectionResult?: object}} settings STEP transfer units,
 *     precision, vertex tolerances and optional mutable curve projection output.
 * @param {boolean} [reverseWire=false] Whether the face visits the wire in reverse orientation.
 * @returns {{edges: object[], chains: object[][], insertedCount: number}} Wire with generated degenerate edges.
 */
export function insertDegeneratedSurfaceWireEdges(edges, chains, surface, settings, reverseWire = false) {
    if (
        !['bspline_surface', 'cone', 'surface_of_revolution'].includes(surface?.type) ||
        edges.length !== chains.length ||
        edges.length < 2
    ) {
        return { edges, chains, insertedCount: 0 }
    }
    const workingScale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-18)
    const baseTolerance = 1e-7 / workingScale
    const precision = Math.max(Number(settings?.repairPrecision) || Number(settings?.modelPrecision) || 0, baseTolerance)
    const uResolution = WirePcurveSupport.resolvePcurveResolution(surface, 0, 1, settings)
    const vResolution = WirePcurveSupport.resolvePcurveResolution(surface, 1, 1, settings)
    const parameterTolerance = Math.max(uResolution, vResolution) * precision
    // Wire degeneracy check rejects a bridge within the surface's
    // resolution at the working precision, independently of any transferred vertex tolerance.
    // On private wires defer curve projection to pairs that can pass this last test.
    const canReject = StepMeshingScope.getUnobservedGeometryState(surface) && !settings?.surfaceProjectionResult
    let singularities = null
    const resultEdges = []
    const resultChains = []
    let closingEdge = null
    let closingChain = null
    for (let index = 0; index < edges.length; index += 1) {
        const previousIndex = (index + edges.length - 1) % edges.length
        const previous = chains[previousIndex]?.at(-1)
        const current = chains[index]?.[0]
        if (
            canReject &&
            previous?.uv &&
            current?.uv &&
            Math.hypot(previous.uv[0] - current.uv[0], previous.uv[1] - current.uv[1]) <= parameterTolerance
        ) {
            resultEdges.push(edges[index])
            resultChains.push(chains[index])
            continue
        }
        const vertexId = edges[index]?.startVertexId
        const previousVertex = edges[previousIndex]?.end ?? previous?.position
        const currentVertex = edges[index]?.start ?? current?.position
        // Wire degeneracy check precedes the final vertex tolerance repair. 3D edge parameter adjustment can
        // retain an interval whose endpoint is far from the unchanged topological vertex;
        // that original transfer tolerance controls singularity detection here.
        const vertexTolerance = Math.max(
            Number(settings?.vertexToleranceById?.get?.(vertexId)) || 0,
            resolveTransferredCurveVertexTolerance(edges[previousIndex], edges[index], vertexId, baseTolerance, settings)
        )
        const firstTolerance = Math.min(precision, vertexTolerance)
        const joinedTolerance = Math.max(precision, vertexTolerance)
        const degeneratedTolerance = precision < vertexTolerance ? 2 * joinedTolerance : joinedTolerance
        if (
            previous?.uv &&
            current?.uv &&
            previousVertex &&
            currentVertex &&
            distance(previousVertex, currentVertex) <= joinedTolerance &&
            Math.hypot(previous.uv[0] - current.uv[0], previous.uv[1] - current.uv[1]) > parameterTolerance
        ) {
            singularities ??= collectBoundedSurfaceSingularities(surface, settings)
            // Wire degeneracy check does not insert another singularity edge after an unmarked
            // closed edge whose first vertex already lies at the same singularity.
            const previousStart = edges[previousIndex]?.start
            const previousClosesAtSingularity =
                !edges[previousIndex]?.degenerated &&
                previousStart &&
                distance(currentVertex, previousStart) <= firstTolerance &&
                singularities.some(
                    (singularity) => singularity.gap <= firstTolerance && distance(singularity.position, previousStart) <= firstTolerance
                )
            const atSingularity = singularities.some(
                (singularity) =>
                    singularity.gap <= degeneratedTolerance && distance(singularity.position, currentVertex) <= degeneratedTolerance
            )
            if (
                !previousClosesAtSingularity &&
                atSingularity &&
                isDegeneratedParameterSegment(
                    surface,
                    previous.uv,
                    current.uv,
                    degeneratedTolerance,
                    uResolution,
                    vResolution,
                    workingScale,
                    settings
                )
            ) {
                const inserted = {
                    id: null,
                    curveType: 'DEGENERATED',
                    degenerated: true,
                    // The generated pcurve follows the oriented wire, while the
                    // retained edge descriptor remains in source-wire order.
                    curveMatchesEdgeOrientation: !reverseWire,
                    sameSense: true,
                    startVertexId: edges[previousIndex]?.endVertexId,
                    endVertexId: vertexId,
                    start: previous.position,
                    end: current.position
                }
                // Wire repair constructs the line in its oriented traversal, even
                // when the retained JavaScript chains are stored in source order.
                const samples = reverseWire
                    ? buildDegeneratedPcurveSamples(current, previous).reverse()
                    : buildDegeneratedPcurveSamples(previous, current)
                if (reverseWire && index === 0) {
                    // The wraparound insertion follows the final source edge; after
                    // reversing the wire it is the first edge visited by shape traversal.
                    closingEdge = inserted
                    closingChain = samples
                } else {
                    resultEdges.push(inserted)
                    resultChains.push(samples)
                }
            }
        }
        resultEdges.push(edges[index])
        resultChains.push(chains[index])
    }
    if (closingEdge) {
        resultEdges.push(closingEdge)
        resultChains.push(closingChain)
    }
    return { edges: resultEdges, chains: resultChains, insertedCount: resultEdges.length - edges.length }
}

/**
 * Computes bounded-surface singularity gaps from corner and midpoint probes.
 *
 * @param {object} surface B-spline, conical or revolution support surface.
 * @param {object} settings Working-unit context.
 * @returns {{position: number[], gap: number}[]} The four natural boundary singularity candidates and the tips of a turned line or circle.
 * @private
 */
function collectBoundedSurfaceSingularities(surface, settings) {
    if (surface.type === 'cone') {
        const v = (-surface.radius * (settings.lengthUnitScale ?? 1)) / Trigonometry.sin(surface.semiAngle)
        return [{ position: WirePcurveSupport.evaluatePcurvePoint(surface, [0, v], settings), gap: 0 }]
    }
    const [uFirst, uLast] = surface.type === 'surface_of_revolution' ? [0, Math.PI * 2] : (surface.uDomain ?? [])
    const [vFirst, vLast] = surface.type === 'surface_of_revolution' ? (surface.basisCurve.domain ?? []) : (surface.vDomain ?? [])
    const tips = surface.type === 'surface_of_revolution' ? RevolutionTips.collect(surface) : []
    if (![uFirst, uLast, vFirst, vLast].every(Number.isFinite)) {
        return tips
    }
    const boundaries = [
        [
            [uFirst, vFirst],
            [uFirst, vLast]
        ],
        [
            [uLast, vFirst],
            [uLast, vLast]
        ],
        [
            [uFirst, vFirst],
            [uLast, vFirst]
        ],
        [
            [uFirst, vLast],
            [uLast, vLast]
        ]
    ].map(([firstUv, lastUv]) => {
        const first = WirePcurveSupport.evaluatePcurvePoint(surface, firstUv, settings)
        const last = WirePcurveSupport.evaluatePcurvePoint(surface, lastUv, settings)
        const position = WirePcurveSupport.evaluatePcurvePoint(
            surface,
            firstUv.map((value, axis) => (value + lastUv[axis]) / 2),
            settings
        )
        return { position, gap: Math.max(distance(first, last), distance(position, first), distance(position, last)) }
    })
    return [...boundaries, ...tips]
}

/**
 * Applies degeneracy test to an incident pcurve parameter gap.
 *
 * @param {object} surface B-spline or conical support surface.
 * @param {number[]} firstUv Previous pcurve endpoint.
 * @param {number[]} lastUv Next pcurve endpoint.
 * @param {number} tolerance Shared vertex precision in document units.
 * @param {number} uResolution Surface U resolution for one document unit.
 * @param {number} vResolution Surface V resolution for one document unit.
 * @param {number} workingScale Working units per document unit.
 * @param {object} settings Working-unit context.
 * @returns {boolean} Whether the parameter gap collapses onto the shared 3D vertex.
 * @private
 */
function isDegeneratedParameterSegment(surface, firstUv, lastUv, tolerance, uResolution, vResolution, workingScale, settings) {
    if (uResolution / workingScale < 1e-9 || vResolution / workingScale < 1e-9) {
        return false
    }
    const first = WirePcurveSupport.evaluatePcurvePoint(surface, firstUv, settings)
    const last = WirePcurveSupport.evaluatePcurvePoint(surface, lastUv, settings)
    const middle = WirePcurveSupport.evaluatePcurvePoint(
        surface,
        firstUv.map((value, axis) => (value + lastUv[axis]) / 2),
        settings
    )
    const maxDistance = Math.max(distance(first, last), distance(middle, first), distance(middle, last))
    const du = Math.abs(firstUv[0] - lastUv[0]) / uResolution
    const dv = Math.abs(firstUv[1] - lastUv[1]) / vResolution
    return maxDistance <= tolerance && du * du + dv * dv > (10 * maxDistance) ** 2
}

/**
 * Measures a 3D distance with the arithmetic used by 3D distance.
 *
 * @param {number[]} first First point.
 * @param {number[]} second Second point.
 * @returns {number} Euclidean distance.
 * @private
 */
function distance(first, second) {
    return Math.sqrt(first.reduce((sum, value, axis) => sum + (value - second[axis]) ** 2, 0))
}

/**
 * Retains each owning physical face once per edge or vertex identity, in traversal order.
 * @param {Map<unknown, unknown>} adjacencies Adjacencies used by the operation.
 * @param {unknown} id Identity used to look up or register this item.
 * @param {number} face Transferred face or face occurrence being processed.
 * @returns {void}
 */
function recordOwner(adjacencies, id, face) {
    let faces = adjacencies.get(id)
    if (!faces) {
        adjacencies.set(id, (faces = []))
    }
    if (faces.at(-1) !== face) {
        faces.push(face)
    }
}

/**
 * Indexes the topology of the provenance-checked, shape-owned tolerance publication.
 * @param {object} owners Owners used by the operation.
 * @returns {{ edges: Map<unknown, unknown>, vertices: Map<unknown, unknown>, faces: unknown[] }} Face tolerances.
 */
function indexFaceTolerances(owners) {
    const edges = new Map()
    const vertices = new Map()
    const faces = []
    const encountered = new Set()
    for (const adjacent of owners.values()) {
        for (const owner of adjacent) {
            if (encountered.has(owner.faceId)) {
                continue
            }
            encountered.add(owner.faceId)
            const face = faces.length
            faces.push(owner)
            for (const bound of owner.faceBoundEdges ?? [owner.boundEdges ?? []]) {
                for (const edge of bound) {
                    recordOwner(edges, edge.id, face)
                    recordOwner(vertices, edge.startVertexId, face)
                    recordOwner(vertices, edge.endVertexId, face)
                }
            }
        }
    }
    return { edges, vertices, faces }
}

/**
 * Recomputes face maxima whose edge or vertex input increased after the preceding full publication.
 * @param {Map<number, unknown[]>} owners Owners used by the operation.
 * @param {never[]|null} raisedEdges Raised edges used by the operation.
 * @param {never[]|null} raisedVertices Raised vertices used by the operation.
 * @param {(owner: unknown) => void} publishFace Publish face used by the operation.
 * @param {null} [previousIndex=null] Index or identity for previous.
 * @returns {{ edges: Map<unknown, unknown>, vertices: Map<unknown, unknown>, faces: unknown[] }|null} Value, or null when unavailable.
 */
export function publishRaisedIncidentTolerances(owners, raisedEdges, raisedVertices, publishFace, previousIndex = null) {
    if (raisedEdges.length === 0 && raisedVertices.length === 0) {
        return previousIndex
    }
    const index = previousIndex ?? indexFaceTolerances(owners)
    const affected = new Set()
    for (const edge of raisedEdges) {
        for (const face of index.edges.get(edge) ?? []) {
            affected.add(face)
        }
    }
    for (const vertex of raisedVertices) {
        for (const face of index.vertices.get(vertex) ?? []) {
            affected.add(face)
        }
    }
    // Preserve insertion order when a formerly invalid input becomes a finite face tolerance for the first time.
    for (const face of [...affected].sort((first, second) => first - second)) {
        publishFace(index.faces[face])
    }
    return index
}
