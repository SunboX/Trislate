import { PeriodicSeam } from '../../mesh/sampler/periodic/missing-seam.mjs'
import { AnalyticGeometry } from '../surfaces/analytic/core.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { PlanarWireReversal } from '../planar/wires/wire-transfer.mjs'
import { LongLists } from '../../runtime/data-utils.mjs'

/**
 * Determines whether a nondegenerate edge has only one face occurrence in a shell.
 * Shell orientation check lists such an edge as free. An edge that occurs
 * twice in the same direction is a bad edge there, but no free one.
 * @param {{bounds: {edges: {id: number, startVertexId: number, endVertexId: number, curveType: string, sourceCurveType?: string, degenerated?: boolean}[]}[]}[]} faces
 * Transferred component faces and their oriented edge occurrences.
 * @returns {boolean} Whether a nondegenerate edge belongs to only one face in this component.
 */
export function hasFreeShellBoundary(faces) {
    const owners = new Map()
    for (const face of faces) {
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (edge.degenerated || (edge.startVertexId === edge.endVertexId && edge.curveType === 'LINE')) {
                    continue
                }
                // Polygon loop transfer reuses the edge bound to a vertex pair.
                // Its per-face synthetic descriptor ID is not that shared
                // Topological edge identity (the shell traversal uses the same pair).
                const first = edge.startVertexId
                const last = edge.endVertexId
                const key =
                    edge.sourceCurveType === 'POLY_LOOP' ? `vertices:${Math.min(first, last)}:${Math.max(first, last)}` : `edge:${edge.id}`
                owners.set(key, (owners.get(key) ?? 0) + 1)
            }
        }
    }
    for (const count of owners.values()) {
        if (count === 1) {
            return true
        }
    }
    return false
}

/**
 * Resolves cumulative edge orientations after missing seam repair repairs coaxial circular wires.
 *
 * Face repair makes two periodic wires contraversal, then makes the lower V wire
 * run in positive U on the forward support. Topology traversal subsequently composes that
 * repaired working wire with the face orientation before shell extraction.
 * Raw STEP bound flags no longer describe those cumulative edge orientations.
 * @param {object} face Transferred face and its original bounds.
 * @returns {Map<number, boolean>} Repaired cumulative orientations by edge identity.
 */
export function resolvePeriodicShellEdgeOrientations(face) {
    const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
    if (surface?.type === 'linear_extrusion' && ['circle', 'ellipse'].includes(surface.basisCurve?.type)) {
        return PeriodicSeam.resolvePeriodicRepairedWireDirections(face, surface, Math.PI * 2)
    }
    if (!['cylinder', 'cone'].includes(surface?.type)) {
        return new Map()
    }
    const isMirrored = AnalyticGeometry.isMirrored(surface)
    const rails = []
    for (const bound of face.bounds ?? []) {
        const edge = bound.edges?.length === 1 ? bound.edges[0] : null
        if (!edge || !Array.isArray(edge.start) || !Array.isArray(edge.end) || edge.start.some((value, axis) => value !== edge.end[axis])) {
            continue
        }
        const circle = AnalyticGeometry.describeCurve(edge.curve)
        if (circle?.type !== 'circle') {
            continue
        }
        const alignment = Vector3.dot(circle.zAxis, surface.zAxis)
        // A constant-V circular wire on a cone/cylinder is normal to its axis.
        if (Math.abs(Math.abs(alignment) - 1) > 1e-12) {
            continue
        }
        const offset = circle.origin.map((value, axis) => value - surface.origin[axis])
        rails.push({ edge, row: Vector3.dot(offset, surface.zAxis), increasingU: alignment > 0 !== isMirrored })
    }
    let result = new Map()
    // Missing seam repair selects exactly two period-open wires; contractible holes
    // do not participate in choosing or orienting that repaired outer frontier.
    if (rails.length === 2 && rails[0].row !== rails[1].row) {
        const lower = rails[0].row < rails[1].row ? rails[0] : rails[1]
        for (const rail of rails) {
            const workingForward = rail === lower ? rail.increasingU : !rail.increasingU
            result.set(rail.edge.id, workingForward === (face.sameSense !== false))
        }
    } else if (face.bounds?.length > 1) {
        result = PeriodicSeam.resolvePeriodicRepairedWireDirections(face, surface, Math.PI * 2)
    }
    // The rows above count along the axis. V follows a revolved line, which can run against the axis of its cone. Then the other wire
    // is the lower one.
    const line = surface.sourceSurfaceOfRevolution?.basisCurve
    return line && Vector3.dot(line.direction, surface.zAxis) < 0
        ? new Map(result.entries().map(([edgeId, isForward]) => [edgeId, !isForward]))
        : result
}

/**
 * Tracks oriented free edges during traversal of a connected shell.
 *
 * A face meeting both good and bad boundary orientations is added to the error
 * sequence. Orientation repair then returns without replacing the shell, so
 * the caller must keep the transferred shell, including its original face order.
 *
 * @param {{edges: {key: string, forward: boolean}[]}[]} records Faces in DFS order.
 * @param {Set<string>} multiConnectedEdges Edges excluded from the orientable shell scan.
 * @returns {{changed: boolean, failed: boolean, reversedRecords: Set<object>}} Successful reversals and failure status.
 */
function inspectShellOrientation(records, multiConnectedEdges = new Set()) {
    // The walk takes one face after the other out of the line, mostly the first one. Successors spare moving all the others.
    const following = Int32Array.from(records, (_, index) => index + 1)
    const processed = new Map()
    const reversedRecords = new Set()
    let changed = false
    let faceCount = 1
    let first = 0
    let previous = -1
    let index = 0
    while (index < records.length) {
        const temporary = new Map()
        let good = 0
        let bad = 0
        for (const edge of records[index].edges) {
            if (multiConnectedEdges.has(edge.key)) {
                continue
            }
            const pair = processed.get(edge.key)
            if (!pair) {
                const orientations = temporary.get(edge.key) ?? [false, false]
                orientations[edge.forward ? 0 : 1] = true
                temporary.set(edge.key, orientations)
                continue
            }
            if (pair[edge.forward ? 0 : 1]) {
                bad += 1
            } else if (pair[edge.forward ? 1 : 0]) {
                good += 1
            }
            // The solver consumes the stored forward occurrence first, even when the
            // current occurrence is reversed. A repeated seam can store both flags.
            if (pair[0]) {
                pair[0] = false
            } else if (pair[1]) {
                pair[1] = false
            }
            if (!pair[0] && !pair[1]) {
                processed.delete(edge.key)
            }
        }
        if (records.length > 1 && globalThis.process?.env?.TRACE_CAD_SHELL_ORIENTATION === '1') {
            console.error('TRACE_SHELL_REPAIR', JSON.stringify({ faceId: records[index].face?.id, good, bad }))
        }
        if (good && bad) {
            return { changed, failed: true, reversedRecords }
        }
        if (!good && !bad && (temporary.size === 0 || faceCount > 1)) {
            previous = index
            index = following[index]
        } else {
            for (const [key, pair] of temporary) {
                processed.set(key, bad ? [!pair[0], !pair[1]] : pair)
            }
            changed ||= bad > 0
            if (bad > 0) {
                reversedRecords.add(records[index])
            }
            if (previous < 0) {
                first = following[index]
            } else {
                following[previous] = following[index]
            }
            faceCount += 1
            previous = -1
            index = first
        }
    }
    return { changed, failed: false, reversedRecords }
}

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

/**
 * Classifies a closed convex planar shell by its supporting half-spaces.
 * This is the exact convex case of solid repair's infinite-point and hole
 * classification: exterior shells face outwards and enclosed shells inwards.
 * The caller must first verify closure by shared topological edge ownership.
 * @param {object[]} faces Connected, closed shell faces.
 * @param {number} tolerance Classification tolerance in source coordinates.
 * @returns {{outward: boolean, contains: Function}|null} Consistent shell orientation and containment predicate.
 */
function describeConvexShell(faces, tolerance) {
    if (!faces.length || faces.some((face) => face.bounds.some((bound) => bound.edges.some((edge) => edge.curveType !== 'LINE')))) {
        return null
    }
    const points = faces.flatMap((face) => face.bounds.flatMap((bound) => bound.edges.map((edge) => edge.start)))
    const center = [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length)
    const planes = []
    const orientations = new Set()
    for (const face of faces) {
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        if (surface?.type !== 'plane') {
            return null
        }
        const side = signedDistance(center, surface.origin, surface.zAxis)
        if (Math.abs(side) <= tolerance) {
            return null
        }
        const normal = surface.zAxis.map((value) => (side < 0 ? value : -value))
        if (points.some((point) => signedDistance(point, surface.origin, normal) > tolerance)) {
            return null
        }
        orientations.add(side < 0 === (face.sameSense !== false))
        planes.push({ origin: surface.origin, normal })
    }
    if (orientations.size !== 1) {
        return null
    }
    return {
        outward: orientations.has(true),
        /**
         * Tests every vertex against the verified convex shell's supporting planes.
         * @param {unknown[]} otherFaces Other faces used by the operation.
         * @returns {boolean} Whether the operation succeeds.
         */
        contains(otherFaces) {
            return otherFaces.every((face) =>
                face.bounds.every((bound) =>
                    bound.edges.every((edge) =>
                        planes.every(({ origin, normal }) => signedDistance(edge.start, origin, normal) <= tolerance)
                    )
                )
            )
        }
    }
}

/**
 * Computes the signed distance to a plane with a unit normal.
 * @param {number[]} point Point used for this evaluation or geometric test.
 * @param {number[]} origin Origin used by the operation.
 * @param {number[]} normal Normal used by the operation.
 * @returns {number} Value.
 */
function signedDistance(point, origin, normal) {
    return normal.reduce((sum, value, axis) => sum + value * (point[axis] - origin[axis]), 0)
}

/**
 * Traverses the shells in a BREP_WITH_VOIDS and repairs closed-solid orientation.
 * Disconnected open shells retain their connected groups; closed shells share
 * one solid, including its cavities. Failed shell transfers retain empty shapes.
 * @param {object} item STEP BREP_WITH_VOIDS entity.
 * @param {Function} resolveGroups Transfers and heals each shell into connected groups.
 * @param {Function} hasFreeBoundary Tests topological edge ownership.
 * @param {object} options Working-unit transfer options.
 * @returns {object[]} Solid and free-boundary mesh groups.
 */
export function createVoidSolidGroups(item, resolveGroups, hasFreeBoundary, options) {
    const faces = []
    const shellGroups = []
    const emptyShellGroups = []
    let outerHull = null
    let hasOpenShell = false
    for (const [index, shell] of [item.linkedArgs?.[1], ...(item.linkedArgs?.[2] ?? [])].entries()) {
        const groups = resolveGroups(shell)
        const orderedFaces = groups.flatMap((group) => group.faces)
        const open = orderedFaces.length > 0 && hasFreeBoundary(orderedFaces)
        hasOpenShell ||= open
        const hull = open ? null : describeConvexShell(orderedFaces, 1e-7 / options.lengthUnitScale)
        let reverse = index > 0 && !['.T.', true].includes(shell?.linkedArgs?.[3])
        if (index === 0) {
            outerHull = hull
            if (hull) {
                reverse = !hull.outward
            }
        } else if (hull && outerHull?.contains(orderedFaces)) {
            reverse = hull.outward
        }
        for (const group of groups) {
            const oriented = { ...group, faces: group.faces.map((face) => (reverse ? { ...face, computedShellReversed: true } : face)) }
            shellGroups.push(oriented)
            LongLists.append(faces, oriented.faces)
        }
        if (shell && !orderedFaces.length) {
            emptyShellGroups.push({ item: shell, kind: 'solid', faces: [], emptyShape: true })
        }
    }
    return [...(hasOpenShell ? shellGroups : faces.length ? [{ item, kind: 'solid', faces }] : []), ...emptyShellGroups]
}
