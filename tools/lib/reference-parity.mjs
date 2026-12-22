import { isDeepStrictEqual } from 'node:util'
import { comparePublicValues, valueDifferences } from './result-fields.mjs'

export { canSerializePublicData } from './result-fields.mjs'

/** @import { ImportMesh, ImportNode, ImportResult } from '../../src/api/types.mjs' */
/** @import { ComparisonOptions, LabelledTriangle, MeshGraph } from './types.mjs' */

export const POSITION_TOLERANCE = 1e-9
export const NORMAL_TOLERANCE = 1e-6

/**
 * Validates the public hierarchy tree and each mesh reference before comparing metadata.
 * @param {ImportNode|undefined} root Top assembly or part, if present.
 * @param {number} meshCount Size of the associated mesh array.
 * @returns {boolean} True if the tree is well formed and mesh indexes are valid.
 */
function validHierarchy(root, meshCount) {
    const queue = [root]
    const seen = new Set()
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const node = queue[cursor]
        if (
            !node ||
            typeof node !== 'object' ||
            seen.has(node) ||
            typeof node.name !== 'string' ||
            !Array.isArray(node.meshes) ||
            !Array.isArray(node.children)
        ) {
            return false
        }
        if (node.meshes.some((index) => !Number.isInteger(index) || index < 0 || index >= meshCount)) {
            return false
        }
        seen.add(node)
        queue.push(...node.children)
    }
    return true
}

/**
 * Returns a cyclic triangle key, retaining winding, repeated nodes and multiplicity.
 * @param {number[]} vertices Three vertex indexes in winding order.
 * @param {string} label Ordered list of face owners.
 * @returns {string} Face label and lexically first cyclic permutation.
 */
function triangleKey(vertices, label) {
    const [a, b, c] = vertices
    return `${label}|${[`${a},${b},${c}`, `${b},${c},${a}`, `${c},${a},${b}`].sort()[0]}`
}

/**
 * Validates public arrays before any comparison so malformed outputs cannot pass.
 * @param {ImportMesh} mesh Candidate mesh, potentially malformed.
 * @returns {string[]} Violations of the mesh contract, empty when valid.
 */
function validateMesh(mesh) {
    const positions = mesh?.attributes?.position?.array
    const normals = mesh?.attributes?.normal?.array
    const indices = mesh?.index?.array
    const issues = []
    for (const [name, array] of [
        ['positions', positions],
        ['normals', normals],
        ['indices', indices]
    ]) {
        if (!Array.isArray(array) && !ArrayBuffer.isView(array)) {
            issues.push(`Missing ${name} array`)
        } else if (!Number.isInteger(array.length) || array.length % 3 || Array.from(array).some((value) => !Number.isFinite(value))) {
            issues.push(`Invalid ${name} array`)
        }
    }
    if (issues.length) {
        return issues
    }
    if (normals.length !== positions.length) {
        issues.push('Normal/position length mismatch')
    }
    if (Array.from(indices).some((index) => !Number.isInteger(index) || index < 0 || index >= positions.length / 3)) {
        issues.push('Invalid vertex index')
    }
    if (!Array.isArray(mesh.brep_faces)) {
        issues.push('Missing face spans')
    } else {
        for (const face of mesh.brep_faces) {
            if (
                !Number.isInteger(face.first) ||
                !Number.isInteger(face.last) ||
                face.first < 0 ||
                face.first > indices.length / 3 ||
                face.last < face.first - 1 ||
                face.last >= indices.length / 3
            ) {
                issues.push('Invalid face span')
            }
        }
    }
    return issues
}

/**
 * Builds incident oriented triangles and face ownership, including triangles outside public spans.
 * @param {ImportMesh} mesh Validated public mesh.
 * @returns {MeshGraph} Vertex-to-triangle incidence, face labels and duplicate counts.
 */
function meshGraph(mesh) {
    const triangles = []
    const incident = Array.from({ length: mesh.attributes.position.array.length / 3 }, () => [])
    const labels = Array.from({ length: mesh.index.array.length / 3 }, () => [])
    mesh.brep_faces.forEach((face, faceIndex) => {
        for (let index = face.first; index <= face.last; index += 1) {
            labels[index].push(faceIndex)
        }
    })
    const counts = new Map()
    for (let offset = 0; offset < mesh.index.array.length; offset += 3) {
        const vertices = Array.from(mesh.index.array.slice(offset, offset + 3))
        const label = labels[offset / 3].join(',')
        const triangle = { vertices, label }
        const index = triangles.length
        triangles.push(triangle)
        for (const vertex of new Set(vertices)) {
            incident[vertex].push(index)
        }
        const key = triangleKey(vertices, label)
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const signatures = incident.map((indexes) => {
        const counts = new Map()
        for (const index of indexes) {
            const label = triangles[index].label
            counts.set(label, (counts.get(label) ?? 0) + 1)
        }
        return JSON.stringify([...counts].sort())
    })
    return { triangles, incident, counts, signatures }
}

/**
 * Returns a spatial hash cell for one point, avoiding a quadratic all-pairs scan.
 * @param {ArrayLike<number>} positions Flat XYZ coordinates.
 * @param {number} index Zero-based vertex index.
 * @returns {number[]} Integer cell coordinates in position-tolerance units.
 */
function pointCell(positions, index) {
    return [0, 1, 2].map((axis) => Math.floor(positions[index * 3 + axis] / POSITION_TOLERANCE))
}

/**
 * Returns Euclidean attribute distance between two retained nodes.
 * @param {ArrayLike<number>} source Flat imported XYZ vectors.
 * @param {number} sourceIndex Imported vertex index.
 * @param {ArrayLike<number>} reference Flat expected XYZ vectors.
 * @param {number} referenceIndex Expected vertex index.
 * @returns {number} Euclidean distance in attribute units.
 */
function vectorDistance(source, sourceIndex, reference, referenceIndex) {
    return Math.hypot(...[0, 1, 2].map((axis) => source[sourceIndex * 3 + axis] - reference[referenceIndex * 3 + axis]))
}

/**
 * Finds all spatial/normal candidates without merging coincident or unused nodes.
 * @param {ImportMesh} source Imported mesh.
 * @param {ImportMesh} reference Expected mesh.
 * @param {boolean} [includeNormals=true] Require matching normals in addition to positions.
 * @param {number} [normalTolerance=NORMAL_TOLERANCE] Maximum distance between unit normals.
 * @returns {number[][]} Possible reference indexes per source vertex, ordered by position error.
 */
function nodeCandidates(source, reference, includeNormals = true, normalTolerance = NORMAL_TOLERANCE) {
    const sourcePositions = source.attributes.position.array
    const referencePositions = reference.attributes.position.array
    const cells = new Map()
    for (let index = 0; index < referencePositions.length / 3; index += 1) {
        const key = pointCell(referencePositions, index).join(',')
        if (!cells.has(key)) {
            cells.set(key, [])
        }
        cells.get(key).push(index)
    }
    return Array.from({ length: sourcePositions.length / 3 }, (_, index) => {
        const cell = pointCell(sourcePositions, index)
        const candidates = new Set()
        for (let x = -1; x <= 1; x += 1) {
            for (let y = -1; y <= 1; y += 1) {
                for (let z = -1; z <= 1; z += 1) {
                    const key = [cell[0] + x, cell[1] + y, cell[2] + z].join(',')
                    for (const referenceIndex of cells.get(key) ?? []) {
                        const positionMatches =
                            vectorDistance(sourcePositions, index, referencePositions, referenceIndex) <= POSITION_TOLERANCE
                        const normalMatches =
                            !includeNormals ||
                            vectorDistance(source.attributes.normal.array, index, reference.attributes.normal.array, referenceIndex) <=
                                normalTolerance
                        if (positionMatches && normalMatches) {
                            candidates.add(referenceIndex)
                        }
                    }
                }
            }
        }
        return [...candidates].sort(
            (left, right) =>
                vectorDistance(sourcePositions, index, referencePositions, left) -
                vectorDistance(sourcePositions, index, referencePositions, right)
        )
    })
}

/**
 * Finds a one-to-one attribute mapping by augmenting paths, preserving duplicate multiplicity.
 * @param {number[][]} candidates Possible reference indexes per source vertex.
 * @param {number} referenceCount Total number of retained vertices in the expected mesh.
 * @returns {Int32Array} Injective vertex assignment with -1 for unmatched vertices.
 */
function matchNodes(candidates, referenceCount) {
    const sourceByReference = new Int32Array(referenceCount).fill(-1)
    const referenceBySource = new Int32Array(candidates.length).fill(-1)
    for (let start = 0; start < candidates.length; start += 1) {
        const queue = [start]
        const previous = new Map([[start, null]])
        let terminal = null
        for (let cursor = 0; cursor < queue.length && terminal === null; cursor += 1) {
            const sourceIndex = queue[cursor]
            for (const referenceIndex of candidates[sourceIndex]) {
                const occupied = sourceByReference[referenceIndex]
                if (occupied === -1) {
                    terminal = [sourceIndex, referenceIndex]
                    break
                }
                if (!previous.has(occupied)) {
                    previous.set(occupied, [sourceIndex, referenceIndex])
                    queue.push(occupied)
                }
            }
        }
        if (terminal === null) {
            continue
        }
        while (terminal !== null) {
            const [sourceIndex, referenceIndex] = terminal
            sourceByReference[referenceIndex] = sourceIndex
            referenceBySource[sourceIndex] = referenceIndex
            terminal = previous.get(sourceIndex)
        }
    }
    return referenceBySource
}

/**
 * Checks whether a partially mapped source triangle can retain reference cyclic orientation.
 * @param {LabelledTriangle} triangle Source triangle under consideration.
 * @param {LabelledTriangle} expected Candidate triangle in the reference graph.
 * @param {Int32Array} mapping Reference index for each source node, with -1 for unmatched nodes.
 * @param {Int32Array} inverse Inverse of the partial assignment, with -1 for free vertices.
 * @param {Set<number>[]} candidateSets Permitted reference vertices for each imported vertex.
 * @returns {boolean} Whether at least one cyclic permutation extends the partial assignment.
 */
function triangleCompatible(triangle, expected, mapping, inverse, candidateSets) {
    if (triangle.label !== expected.label) {
        return false
    }
    for (let rotation = 0; rotation < 3; rotation += 1) {
        const local = new Map()
        const used = new Map()
        let valid = true
        for (let offset = 0; offset < 3 && valid; offset += 1) {
            const sourceIndex = triangle.vertices[offset]
            const referenceIndex = expected.vertices[(offset + rotation) % 3]
            valid =
                (mapping[sourceIndex] < 0 || mapping[sourceIndex] === referenceIndex) &&
                (inverse[referenceIndex] < 0 || inverse[referenceIndex] === sourceIndex) &&
                candidateSets[sourceIndex].has(referenceIndex) &&
                (!local.has(sourceIndex) || local.get(sourceIndex) === referenceIndex) &&
                (!used.has(referenceIndex) || used.get(referenceIndex) === sourceIndex)
            local.set(sourceIndex, referenceIndex)
            used.set(referenceIndex, sourceIndex)
        }
        if (valid) {
            return true
        }
    }
    return false
}

/**
 * Searches ambiguous coincident nodes for a graph bijection. Exhausting the search budget counts as a failure.
 * @param {MeshGraph} source Imported connectivity and face incidence.
 * @param {MeshGraph} reference Expected connectivity and face incidence.
 * @param {number[][]} candidates Possible reference indexes per source vertex.
 * @param {number} maximumAttempts Maximum assignments explored before reporting a search limit.
 * @returns {{status: string, attempts: number, mapping?: Int32Array, incidenceDifferences?: object[]}} Mapping or failure details.
 */
function matchGraph(source, reference, candidates, maximumAttempts) {
    const filtered = candidates.map((indexes, index) =>
        indexes.filter((candidate) => source.signatures[index] === reference.signatures[candidate])
    )
    const missingCandidates = filtered.flatMap((indexes, index) => (indexes.length === 0 ? [index] : []))
    if (missingCandidates.length) {
        return {
            status: 'different-incidence',
            attempts: 0,
            incidenceDifferences: missingCandidates.slice(0, 10).map((index) => ({
                sourceIndex: index,
                sourceIncidence: JSON.parse(source.signatures[index]),
                candidates: candidates[index].slice(0, 10).map((referenceIndex) => ({
                    referenceIndex,
                    referenceIncidence: JSON.parse(reference.signatures[referenceIndex])
                }))
            }))
        }
    }
    const sets = filtered.map((indexes) => new Set(indexes))
    const order = filtered
        .map((_, index) => index)
        .sort((a, b) => filtered[a].length - filtered[b].length || source.incident[b].length - source.incident[a].length)
    const mapping = new Int32Array(filtered.length).fill(-1)
    const inverse = new Int32Array(reference.incident.length).fill(-1)
    const next = new Int32Array(order.length)
    const completed = Array.from({ length: order.length }, () => [])
    const counts = new Map()
    let depth = 0
    let attempts = 0
    while (depth >= 0 && depth < order.length) {
        const sourceIndex = order[depth]
        if (mapping[sourceIndex] >= 0) {
            inverse[mapping[sourceIndex]] = -1
            mapping[sourceIndex] = -1
            for (const key of completed[depth]) {
                counts.set(key, counts.get(key) - 1)
            }
            completed[depth] = []
        }
        let accepted = false
        while (next[depth] < filtered[sourceIndex].length) {
            const referenceIndex = filtered[sourceIndex][next[depth]++]
            if (++attempts > maximumAttempts) {
                return { status: 'search-limit', attempts }
            }
            if (inverse[referenceIndex] >= 0) {
                continue
            }
            mapping[sourceIndex] = referenceIndex
            inverse[referenceIndex] = sourceIndex
            let valid = true
            const keys = []
            for (const triangleIndex of source.incident[sourceIndex]) {
                const triangle = source.triangles[triangleIndex]
                const compatible = reference.incident[referenceIndex].some((index) =>
                    triangleCompatible(triangle, reference.triangles[index], mapping, inverse, sets)
                )
                if (!compatible) {
                    valid = false
                    break
                }
                if (triangle.vertices.every((index) => mapping[index] >= 0)) {
                    const key = triangleKey(
                        triangle.vertices.map((index) => mapping[index]),
                        triangle.label
                    )
                    counts.set(key, (counts.get(key) ?? 0) + 1)
                    keys.push(key)
                    if (counts.get(key) > (reference.counts.get(key) ?? 0)) {
                        valid = false
                        break
                    }
                }
            }
            if (valid) {
                completed[depth] = keys
                accepted = true
                break
            }
            for (const key of keys) {
                counts.set(key, counts.get(key) - 1)
            }
            inverse[referenceIndex] = -1
            mapping[sourceIndex] = -1
        }
        if (accepted) {
            depth += 1
            if (depth < order.length) {
                next[depth] = 0
            }
        } else {
            depth -= 1
        }
    }
    return depth === order.length ? { status: 'equal', attempts, mapping } : { status: 'different-connectivity', attempts }
}

/**
 * Reports tolerance distances and exact float32 scalar differences for the chosen retained-node mapping.
 * @param {ImportMesh} source Imported mesh.
 * @param {ImportMesh} reference Expected mesh.
 * @param {Int32Array} mapping Reference index for each source node, with -1 for unmatched nodes.
 * @returns {Record<string, object>} Position and normal residuals before and after rounding to float32.
 */
function attributeDiagnostics(source, reference, mapping) {
    const report = {}
    for (const name of ['position', 'normal']) {
        const actual = source.attributes[name].array
        const expected = reference.attributes[name].array
        let maximumDistance = 0
        let float32DifferentScalars = 0
        let exactDifferentScalars = 0
        let float32SignedZeroDifferences = 0
        let maximumFloat32Delta = 0
        const samples = []
        const exactSamples = []
        mapping.forEach((referenceIndex, sourceIndex) => {
            if (referenceIndex < 0) {
                return
            }
            maximumDistance = Math.max(maximumDistance, vectorDistance(actual, sourceIndex, expected, referenceIndex))
            for (let axis = 0; axis < 3; axis += 1) {
                const a = actual[sourceIndex * 3 + axis]
                const b = expected[referenceIndex * 3 + axis]
                maximumFloat32Delta = Math.max(maximumFloat32Delta, Math.abs(Math.fround(a) - Math.fround(b)))
                if (!Object.is(a, b)) {
                    exactDifferentScalars += 1
                    if (exactSamples.length < 5) {
                        exactSamples.push({
                            sourceIndex,
                            referenceIndex,
                            axis,
                            source: a,
                            reference: b,
                            sourceNegativeZero: Object.is(a, -0),
                            referenceNegativeZero: Object.is(b, -0),
                            delta: a - b
                        })
                    }
                }
                if (!Object.is(Math.fround(a), Math.fround(b))) {
                    float32DifferentScalars += 1
                    if (Math.fround(a) === 0 && Math.fround(b) === 0) {
                        float32SignedZeroDifferences += 1
                    } else if (samples.length < 5) {
                        samples.push({ sourceIndex, referenceIndex, axis, source: a, reference: b, delta: a - b })
                    }
                }
            }
        })
        report[name] = {
            maximumDistance,
            maximumFloat32Delta,
            exactDifferentScalars,
            float32DifferentScalars,
            float32SignedZeroDifferences,
            exactSamples,
            samples
        }
    }
    return report
}

/**
 * Explains unmatched nodes with their nearest spatial peer and actual normal residual.
 * @param {number[]} indexes Unassigned vertex indexes in the first mesh.
 * @param {ImportMesh} source Imported mesh.
 * @param {ImportMesh} reference Expected mesh.
 * @param {MeshGraph} graph Connectivity of the first mesh.
 * @returns {object[]} Up to ten vertex records with the nearest expected positions and normals.
 */
function unmatchedDiagnostics(indexes, source, reference, graph) {
    return indexes.slice(0, 10).map((index) => {
        let nearestIndex = -1
        let positionDistance = Infinity
        for (let candidate = 0; candidate < reference.attributes.position.array.length / 3; candidate += 1) {
            const distance = vectorDistance(source.attributes.position.array, index, reference.attributes.position.array, candidate)
            if (
                distance < positionDistance ||
                (distance === positionDistance &&
                    nearestIndex >= 0 &&
                    vectorDistance(source.attributes.normal.array, index, reference.attributes.normal.array, candidate) <
                        vectorDistance(source.attributes.normal.array, index, reference.attributes.normal.array, nearestIndex))
            ) {
                nearestIndex = candidate
                positionDistance = distance
            }
        }
        return {
            index,
            position: Array.from(source.attributes.position.array.slice(index * 3, index * 3 + 3)),
            normal: Array.from(source.attributes.normal.array.slice(index * 3, index * 3 + 3)),
            incidentFaceLabels: [...new Set(graph.incident[index].map((triangle) => graph.triangles[triangle].label))],
            nearestIndex,
            nearestPosition:
                nearestIndex < 0 ? null : Array.from(reference.attributes.position.array.slice(nearestIndex * 3, nearestIndex * 3 + 3)),
            nearestNormal:
                nearestIndex < 0 ? null : Array.from(reference.attributes.normal.array.slice(nearestIndex * 3, nearestIndex * 3 + 3)),
            positionFloat32Equal:
                nearestIndex >= 0 &&
                [0, 1, 2].every((axis) =>
                    Object.is(
                        Math.fround(source.attributes.position.array[index * 3 + axis]),
                        Math.fround(reference.attributes.position.array[nearestIndex * 3 + axis])
                    )
                ),
            positionDistance: Number.isFinite(positionDistance) ? positionDistance : null,
            normalDistance:
                nearestIndex < 0
                    ? null
                    : vectorDistance(source.attributes.normal.array, index, reference.attributes.normal.array, nearestIndex)
        }
    })
}

/**
 * Counts triangle residuals under one attribute mapping. Ambiguity may require the independent graph search.
 * @param {MeshGraph} source Imported connectivity and face incidence.
 * @param {MeshGraph} reference Expected connectivity and face incidence.
 * @param {Int32Array} mapping Reference index for each source node, with -1 for unmatched nodes.
 * @returns {{sourceOnly: number, referenceOnly: number, unmappedTriangles: number, samples: object[]}} Multiset differences.
 */
function mappedTriangleDifferences(source, reference, mapping) {
    const counts = new Map()
    let unmappedTriangles = 0
    for (const triangle of source.triangles) {
        const vertices = triangle.vertices.map((index) => mapping[index])
        if (vertices.some((index) => index < 0)) {
            unmappedTriangles += 1
            continue
        }
        const key = triangleKey(vertices, triangle.label)
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    let sourceOnly = 0
    let referenceOnly = 0
    const samples = []
    for (const key of new Set([...counts.keys(), ...reference.counts.keys()])) {
        const sourceCount = counts.get(key) ?? 0
        const referenceCount = reference.counts.get(key) ?? 0
        sourceOnly += Math.max(0, sourceCount - referenceCount)
        referenceOnly += Math.max(0, referenceCount - sourceCount)
        if (sourceCount !== referenceCount && samples.length < 10) {
            samples.push({ key, sourceCount, referenceCount })
        }
    }
    return { sourceOnly, referenceOnly, unmappedTriangles, samples }
}

/**
 * Reports triangle stream order under the same complete retained-node mapping used for attributes.
 * @param {ImportMesh} source Imported mesh.
 * @param {ImportMesh} reference Expected mesh.
 * @param {Int32Array} mapping Reference index for each source node, with -1 for unmatched nodes.
 * @returns {{equal: boolean, differentTriangles: number, samples: object[]}} Triangle order mismatches and examples.
 */
function triangleOrderDiagnostics(source, reference, mapping) {
    let differentTriangles = 0
    const samples = []
    for (let offset = 0; offset < Math.max(source.index.array.length, reference.index.array.length); offset += 3) {
        const actual = Array.from(source.index.array.slice(offset, offset + 3), (node) => mapping[node])
        const expected = Array.from(reference.index.array.slice(offset, offset + 3))
        if (actual.length === 3 && expected.length === 3 && actual.every((node, index) => node === expected[index])) {
            continue
        }
        differentTriangles += 1
        if (samples.length < 5) {
            samples.push({ triangle: offset / 3, sourceMapped: actual, reference: expected })
        }
    }
    return { equal: differentTriangles === 0, differentTriangles, samples }
}

/**
 * Compares every retained mesh node and the complete oriented, face-labelled triangle multiset.
 * @param {ImportMesh} source Imported mesh.
 * @param {ImportMesh} reference Expected mesh.
 * @param {ComparisonOptions} [options={}] Tolerances, graph search budget and precision requirements.
 * @returns {{equal: boolean, [key: string]: unknown}} Comparison diagnostics or validation errors for malformed meshes.
 */
export function compareReferenceMesh(
    source,
    reference,
    { maximumAttempts = 1000000, normalTolerance = NORMAL_TOLERANCE, strictRender = false, exactAttributes = false } = {}
) {
    const validation = { source: validateMesh(source), reference: validateMesh(reference) }
    if (validation.source.length || validation.reference.length) {
        return { equal: false, validation }
    }
    const metadataEqual =
        isDeepStrictEqual(source.name, reference.name) &&
        isDeepStrictEqual(source.color, reference.color) &&
        isDeepStrictEqual(source.brep_faces, reference.brep_faces)
    const sourceGraph = meshGraph(source)
    const referenceGraph = meshGraph(reference)
    const candidates = nodeCandidates(source, reference, true, normalTolerance)
    const mapping = matchNodes(candidates, referenceGraph.incident.length)
    const unmatchedSourceNodes = Array.from(mapping).flatMap((index, sourceIndex) => (index < 0 ? [sourceIndex] : []))
    const mappedReference = new Set(mapping)
    const unmatchedReferenceNodes = referenceGraph.incident.flatMap((_, index) => (mappedReference.has(index) ? [] : [index]))
    const nodesEqual = unmatchedSourceNodes.length === 0 && unmatchedReferenceNodes.length === 0
    const triangleCountsEqual = sourceGraph.triangles.length === referenceGraph.triangles.length
    let graph =
        nodesEqual && triangleCountsEqual
            ? matchGraph(sourceGraph, referenceGraph, candidates, maximumAttempts)
            : { status: nodesEqual ? 'different-triangle-count' : 'different-node-multiset', attempts: 0 }
    if (exactAttributes && nodesEqual && triangleCountsEqual) {
        // Coincident nodes can differ only in raw precision or zero signs.
        // Search the exact candidates before choosing a tolerance-based bijection.
        const exactCandidates = candidates.map((indexes, sourceIndex) =>
            indexes.filter((referenceIndex) =>
                ['position', 'normal'].every((name) =>
                    [0, 1, 2].every((axis) =>
                        Object.is(
                            source.attributes[name].array[sourceIndex * 3 + axis],
                            reference.attributes[name].array[referenceIndex * 3 + axis]
                        )
                    )
                )
            )
        )
        const exactGraph = matchGraph(sourceGraph, referenceGraph, exactCandidates, maximumAttempts)
        if (exactGraph.status === 'equal') {
            graph = exactGraph
        }
    }
    // A normal mismatch must not conceal an independently useful position/connectivity comparison.
    let positionGraph = graph
    let positionMapping = mapping
    if (!nodesEqual) {
        const positionCandidates = nodeCandidates(source, reference, false)
        positionMapping = matchNodes(positionCandidates, referenceGraph.incident.length)
        const positionsEqual = positionMapping.length === referenceGraph.incident.length && positionMapping.every((index) => index >= 0)
        positionGraph =
            positionsEqual && triangleCountsEqual
                ? matchGraph(sourceGraph, referenceGraph, positionCandidates, maximumAttempts)
                : { status: positionsEqual ? 'different-triangle-count' : 'different-position-multiset', attempts: 0 }
    }
    const sourceUnused = sourceGraph.incident.filter((indexes) => indexes.length === 0).length
    const referenceUnused = referenceGraph.incident.filter((indexes) => indexes.length === 0).length
    const chosenMapping = graph.mapping ?? positionGraph.mapping ?? positionMapping
    const attributes = attributeDiagnostics(source, reference, chosenMapping)
    const triangleOrder = triangleOrderDiagnostics(source, reference, chosenMapping)
    // Signed zeros have identical Float32 rendering values; keep their separate
    // diagnostics without treating a sign bit alone as a visual discrepancy.
    const renderingEqual =
        metadataEqual &&
        graph.status === 'equal' &&
        triangleOrder.equal &&
        Object.values(attributes).every((attribute) => attribute.float32DifferentScalars === attribute.float32SignedZeroDifferences)
    const exactAttributesEqual = Object.values(attributes).every((attribute) => attribute.exactDifferentScalars === 0)
    return {
        equal: metadataEqual && graph.status === 'equal' && (!strictRender || renderingEqual) && (!exactAttributes || exactAttributesEqual),
        renderingEqual,
        exactAttributesEqual,
        triangleOrder,
        metadataEqual,
        metadataDifferences: metadataEqual
            ? undefined
            : valueDifferences(
                  { name: source.name, color: source.color, faces: source.brep_faces },
                  { name: reference.name, color: reference.color, faces: reference.brep_faces }
              ),
        metadata: metadataEqual
            ? undefined
            : {
                  source: { name: source.name, color: source.color, faces: source.brep_faces },
                  reference: { name: reference.name, color: reference.color, faces: reference.brep_faces }
              },
        retainedNodes: { source: sourceGraph.incident.length, reference: referenceGraph.incident.length, sourceUnused, referenceUnused },
        triangles: { source: sourceGraph.triangles.length, reference: referenceGraph.triangles.length },
        unmatchedSourceNodes: {
            count: unmatchedSourceNodes.length,
            samples: unmatchedDiagnostics(unmatchedSourceNodes, source, reference, sourceGraph)
        },
        unmatchedReferenceNodes: {
            count: unmatchedReferenceNodes.length,
            samples: unmatchedDiagnostics(unmatchedReferenceNodes, reference, source, referenceGraph)
        },
        connectivity: { status: graph.status, attempts: graph.attempts, incidenceDifferences: graph.incidenceDifferences },
        positionConnectivity: {
            status: positionGraph.status,
            attempts: positionGraph.attempts,
            incidenceDifferences: positionGraph.incidenceDifferences
        },
        candidateMappingTriangleDifference:
            graph.status === 'equal'
                ? undefined
                : mappedTriangleDifferences(sourceGraph, referenceGraph, positionGraph.mapping ?? positionMapping),
        attributes
    }
}

/**
 * Compares import success, exact ordered hierarchy/metadata and every paired public mesh.
 * @param {ImportResult} source Imported public data.
 * @param {ImportResult} reference Expected public data.
 * @param {ComparisonOptions} [options={}] Geometry and metadata checks to apply.
 * @returns {{equal: boolean, importsSucceeded: boolean, [key: string]: unknown}} Complete result or mesh-level diagnostics.
 */
export function compareReferenceResults(source, reference, options = {}) {
    if (options.exactResult === true) {
        // This mode compares the published buffers in their original order,
        // including unused vertices, signed zero and any additional metadata.
        const importsSucceeded =
            Object.getOwnPropertyDescriptor(Object(source), 'success')?.value === true &&
            Object.getOwnPropertyDescriptor(Object(reference), 'success')?.value === true
        const differences = { count: 0, samples: [] }
        comparePublicValues(source, reference, '', differences, new WeakMap())
        const publicResultEqual = differences.count === 0
        return {
            equal: importsSucceeded && publicResultEqual,
            importsSucceeded,
            publicResultEqual,
            ...(publicResultEqual ? {} : { differences })
        }
    }
    const importsSucceeded = source?.success === true && reference?.success === true
    const validMeshes = Array.isArray(source?.meshes) && Array.isArray(reference?.meshes)
    const meshCounts = { source: source?.meshes?.length ?? null, reference: reference?.meshes?.length ?? null }
    const hierarchyEqual = source?.root !== undefined && reference?.root !== undefined && isDeepStrictEqual(source.root, reference.root)
    const hierarchyValid = {
        source: validHierarchy(source?.root, meshCounts.source),
        reference: validHierarchy(reference?.root, meshCounts.reference)
    }
    const meshes = []
    if (validMeshes) {
        for (let index = 0; index < Math.min(meshCounts.source, meshCounts.reference); index += 1) {
            meshes.push({ index, ...compareReferenceMesh(source.meshes[index], reference.meshes[index], options) })
        }
    }
    return {
        equal:
            importsSucceeded &&
            validMeshes &&
            meshCounts.source > 0 &&
            meshCounts.source === meshCounts.reference &&
            hierarchyEqual &&
            hierarchyValid.source &&
            hierarchyValid.reference &&
            meshes.every((mesh) => mesh.equal),
        importsSucceeded,
        success: { source: source?.success ?? null, reference: reference?.success ?? null },
        meshCounts,
        hierarchyEqual,
        hierarchyValid,
        hierarchyDifferences: hierarchyEqual ? undefined : valueDifferences(source?.root, reference?.root, 'root'),
        hierarchy: hierarchyEqual ? undefined : { source: source?.root, reference: reference?.root },
        meshes
    }
}
