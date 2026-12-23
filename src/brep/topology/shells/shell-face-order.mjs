import { inspectShellOrientation } from './shell-orientation.mjs'
import { resolvePeriodicShellEdgeOrientations } from './periodic-shell-edge-orientations.mjs'
import { PlanarWireReversal } from '../../planar/wires/wire-orientation-state.mjs'

/**
 * Groups shell faces with the ordered edge walk and stack traversal.
 *
 * Connected face grouping visits faces in source order, pushes neighbors in
 * stored edge order, and marks them when pushed. Equal-sized groups retain discovery order.
 * Face orientation correction replaces a shell only when it splits or its face orientations need repair;
 * otherwise the transferred shell keeps its original face order.
 *
 * @param {object[]} faces Transferred face descriptors in source shell order.
 * @returns {object[][]} Connected face groups in traversal order.
 */
export function collectShellFaceGroups(faces) {
    const polygonEdgeOrientations = new Map()
    const records = faces.map((face) => ({ face, edges: collectShellFaceEdges(face, polygonEdgeOrientations) }))
    const ownersByEdge = new Map()
    for (const record of records) {
        for (const edge of record.edges) {
            const owners = ownersByEdge.get(edge.key) ?? []
            const existingOwner = owners.find((owner) => owner.record === record)
            if (existingOwner) {
                existingOwner.occurrences += 1
            } else {
                owners.push({ record, forward: edge.forward, occurrences: 1 })
            }
            ownersByEdge.set(edge.key, owners)
        }
    }

    const visited = new Set()
    const components = []
    for (const first of records) {
        if (visited.has(first)) {
            continue
        }
        const component = []
        const stack = [first]
        visited.add(first)
        while (stack.length > 0) {
            const current = stack.pop()
            component.push(current)
            for (const edge of current.edges) {
                for (const { record } of ownersByEdge.get(edge.key)) {
                    if (!visited.has(record)) {
                        visited.add(record)
                        stack.push(record)
                    }
                }
            }
        }
        components.push(component)
    }

    const multiConnectedEdges = new Set(
        [...ownersByEdge].filter(([, owners]) => owners.reduce((count, owner) => count + owner.occurrences, 0) > 2).map(([key]) => key)
    )
    const orientations = components.map((component) => inspectShellOrientation(component, multiConnectedEdges))
    if (globalThis.process?.env?.TRACE_CAD_SHELL_ORIENTATION === '1') {
        console.error(
            'TRACE_SHELL_ORIENTATION',
            JSON.stringify({
                records: records.map((record) => ({ faceId: record.face.id, sameSense: record.face.sameSense, edges: record.edges })),
                components: components.map((component, index) => ({
                    faces: component.map((record) => record.face.id),
                    changed: orientations[index].changed,
                    failed: orientations[index].failed,
                    reversed: [...orientations[index].reversedRecords].map((record) => record.face.id)
                }))
            })
        )
    }
    // A face orientation error prevents shell replacement. A failed attempt
    // therefore preserves the healed input shell rather than publishing its DFS order.
    if (orientations.some((orientation) => orientation.failed) || (components.length === 1 && !orientations[0].changed)) {
        return [faces.slice()]
    }

    const reversedRecords = new Set(orientations.flatMap((orientation) => [...orientation.reversedRecords]))
    components.sort((left, right) => right.length - left.length)
    return components.map((component) =>
        component.map((record) => (reversedRecords.has(record) ? reverseShellFace(record.face) : record.face))
    )
}

/**
 * Publishes shell extraction' face reversal while retaining its forward working-wire orientation.
 * @param {object} face Transferred face or face occurrence being processed with `sameSense`, `bounds`.
 * @returns {object} Value.
 */
function reverseShellFace(face) {
    return {
        ...face,
        sameSense: face.sameSense === false,
        bounds: face.bounds.map((bound) => ({ ...bound, sameSense: bound.sameSense === false }))
    }
}

/**
 * Collects the topological edge identities and composed orientations of a face.
 *
 * STEP EDGE_CURVE entities have their own transferred edge identity. POLY_LOOP segments are
 * identified by their first physical binding, or by endpoint identities before binding. Geometrically coincident
 * endpoints alone do not make two distinct EDGE_CURVE entities the same edge.
 *
 * @param {object} face Transferred face descriptor.
 * @param {Map<string, boolean>} polygonEdgeOrientations Orientations stored by the polygon edge binding.
 * @returns {{key: string, forward: boolean}[]} Edges in stored topology order.
 * @private
 */
function collectShellFaceEdges(face, polygonEdgeOrientations) {
    const result = []
    const surfaceReversed = isTransferredSurfaceReversed(face.surface?.entity)
    const healedOrientations = resolvePeriodicShellEdgeOrientations(face)
    for (const bound of face.bounds ?? []) {
        let edges = bound.edges ?? []
        // A repaired wire stores its occurrences for the forward face, independent of the STEP bound flag.
        const wireReversed = PlanarWireReversal.resolveWireReversal(face, bound)
        // Prepend reversed wire children to the traversal. Publish the resulting
        // order only if the wire actually needed repair.
        if ((bound.shellWireRebuilt || bound.shellWireReversed) && wireReversed !== surfaceReversed) {
            edges = edges.toReversed()
        }
        if (bound.shellWireReversed) {
            edges = edges.toReversed()
        }
        for (const edge of edges) {
            let key
            if (Number.isFinite(edge.id) && (edge.sourceCurveType !== 'POLY_LOOP' || edge.polylineCurveForward !== undefined)) {
                key = `edge:${edge.id}`
            } else if (edge.startVertexId != null && edge.endVertexId != null) {
                const low = Math.min(edge.startVertexId, edge.endVertexId)
                const high = Math.max(edge.startVertexId, edge.endVertexId)
                key = `vertices:${low}:${high}`
            } else {
                continue
            }
            const edgeForward = (edge.sameSense !== false) === (edge.curveSameSense !== false)
            // Topology traversal composes the working wire with its face. For an EDGE_LOOP that has not
            // been repaired, the two face terms cancel and leave its original STEP orientation.
            const boundForward = wireReversed !== (face.sameSense !== false)
            // Compose the ORIENTED_EDGE orientation with EDGE_CURVE.same_sense.
            // STEP face transfer reverses EDGE_LOOP wires when the face is reversed, so the
            // face orientation cancels again during topology traversal's cumulative edge traversal.
            let forward
            if (edge.sourceCurveType === 'POLY_LOOP') {
                // Topology repair may reverse an occurrence independently of its first owner.
                // Unbound topology descriptors still need the point-pair transfer walk.
                if (edge.polylineCurveForward !== undefined) {
                    forward = boundForward === (edgeForward === edge.polylineCurveForward)
                } else if (polygonEdgeOrientations.has(key)) {
                    forward = polygonEdgeOrientations.get(key) !== boundForward
                } else {
                    const firstFaceForward = face.sameSense !== false
                    polygonEdgeOrientations.set(key, firstFaceForward)
                    forward = firstFaceForward === boundForward
                }
            } else {
                forward = boundForward === (edgeForward !== surfaceReversed)
            }
            result.push({
                key,
                forward: bound.shellWireReversed
                    ? !(healedOrientations.get(edge.id) ?? forward)
                    : (healedOrientations.get(edge.id) ?? forward)
            })
        }
    }
    return result
}

/**
 * Applies STEP face transfer's support-surface reversal for negative-major-radius STEP tori.
 *
 * @param {object|undefined} entity STEP surface entity.
 * @returns {boolean} Whether transfer reverses the surface's natural orientation.
 * @private
 */
function isTransferredSurfaceReversed(entity) {
    const visited = new Set()
    while (entity?.name === 'RECTANGULAR_TRIMMED_SURFACE' && !visited.has(entity)) {
        visited.add(entity)
        entity = entity.linkedArgs?.[1]
    }
    return entity?.name === 'TOROIDAL_SURFACE' && Number(entity.linkedArgs?.[2]) < 0
}
