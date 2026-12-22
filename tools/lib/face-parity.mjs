const faceGeometryThresholds = {
    areaRelative: 3e-6,
    centroidDistance: 1e-4,
    normalDot: 0.999,
    normalMagnitudeAreaRatio: 1e-8
}
const boundaryCoordinateScale = 1000000
const maxNumericEdgeStride = Math.floor(Math.sqrt(Number.MAX_SAFE_INTEGER))

/**
 * Builds compact per-face summaries that can be compared without keeping the full mesh payload around.
 *
 * @param {object} result Imported public result payload.
 * @returns {object[]} Ordered compact face summaries.
 */
export function buildFaceParityInput(result) {
    const summaries = []
    for (const mesh of result?.meshes ?? []) {
        for (const face of mesh.brep_faces ?? []) {
            summaries.push(summarizeFaceParityFace(mesh, face))
        }
    }

    return summaries
}

/**
 * Computes one compact parity summary for a serialized B-Rep face span.
 *
 * @param {object} mesh Public mesh payload.
 * @param {object} face Serialized B-Rep face payload.
 * @returns {{triangles: number, vertices: number, area: number, centroid: number[], normal: number[], normalMagnitude: number, boundaryKey: string}} Compact face summary.
 */
export function summarizeFaceParityFace(mesh, face) {
    const positions = mesh.attributes?.position?.array ?? []
    const indices = mesh.index?.array ?? []
    const start = (face?.first ?? 0) * 3
    const end = ((face?.last ?? -1) + 1) * 3
    const edgeKeyStride = Math.max(Math.ceil((positions.length ?? 0) / 3), 1)
    const useNumericEdgeKeys = edgeKeyStride <= maxNumericEdgeStride
    const edgeIndexes = new Map()
    const edgeFirstVertices = []
    const edgeSecondVertices = []
    const edgeCounts = []
    const faceVertices = new Set()
    let area = 0
    let normalX = 0
    let normalY = 0
    let normalZ = 0
    let centroidX = 0
    let centroidY = 0
    let centroidZ = 0

    for (let index = start; index < end; index += 3) {
        const firstVertex = indices[index]
        const secondVertex = indices[index + 1]
        const thirdVertex = indices[index + 2]
        faceVertices.add(firstVertex)
        faceVertices.add(secondVertex)
        faceVertices.add(thirdVertex)

        const firstIndex = firstVertex * 3
        const secondIndex = secondVertex * 3
        const thirdIndex = thirdVertex * 3
        const firstX = positions[firstIndex]
        const firstY = positions[firstIndex + 1]
        const firstZ = positions[firstIndex + 2]
        const secondX = positions[secondIndex]
        const secondY = positions[secondIndex + 1]
        const secondZ = positions[secondIndex + 2]
        const thirdX = positions[thirdIndex]
        const thirdY = positions[thirdIndex + 1]
        const thirdZ = positions[thirdIndex + 2]
        const edgeAX = secondX - firstX
        const edgeAY = secondY - firstY
        const edgeAZ = secondZ - firstZ
        const edgeBX = thirdX - firstX
        const edgeBY = thirdY - firstY
        const edgeBZ = thirdZ - firstZ
        const crossX = edgeAY * edgeBZ - edgeAZ * edgeBY
        const crossY = edgeAZ * edgeBX - edgeAX * edgeBZ
        const crossZ = edgeAX * edgeBY - edgeAY * edgeBX
        const triangleArea = Math.hypot(crossX, crossY, crossZ) * 0.5
        if (triangleArea > 1e-12) {
            area += triangleArea
            normalX += crossX
            normalY += crossY
            normalZ += crossZ
            centroidX += ((firstX + secondX + thirdX) / 3) * triangleArea
            centroidY += ((firstY + secondY + thirdY) / 3) * triangleArea
            centroidZ += ((firstZ + secondZ + thirdZ) / 3) * triangleArea
        }

        countEdge(
            edgeIndexes,
            edgeFirstVertices,
            edgeSecondVertices,
            edgeCounts,
            firstVertex,
            secondVertex,
            edgeKeyStride,
            useNumericEdgeKeys
        )
        countEdge(
            edgeIndexes,
            edgeFirstVertices,
            edgeSecondVertices,
            edgeCounts,
            secondVertex,
            thirdVertex,
            edgeKeyStride,
            useNumericEdgeKeys
        )
        countEdge(
            edgeIndexes,
            edgeFirstVertices,
            edgeSecondVertices,
            edgeCounts,
            thirdVertex,
            firstVertex,
            edgeKeyStride,
            useNumericEdgeKeys
        )
    }

    const boundaryVertices = new Set()
    for (let edgeIndex = 0; edgeIndex < edgeCounts.length; edgeIndex += 1) {
        if (edgeCounts[edgeIndex] !== 1) {
            continue
        }

        boundaryVertices.add(edgeFirstVertices[edgeIndex])
        boundaryVertices.add(edgeSecondVertices[edgeIndex])
    }

    const normalMagnitude = Math.hypot(normalX, normalY, normalZ)
    const normalLength = normalMagnitude || 1
    const safeArea = area || 1
    return {
        triangles: face.last - face.first + 1,
        vertices: faceVertices.size,
        area,
        centroid: [centroidX / safeArea, centroidY / safeArea, centroidZ / safeArea],
        normal: [normalX / normalLength, normalY / normalLength, normalZ / normalLength],
        normalMagnitude,
        boundaryKey: buildBoundaryKey(positions, boundaryVertices)
    }
}

/**
 * Compares two ordered compact face-summary lists and counts the mismatching face pairs.
 *
 * @param {object[]} srcFaces Ordered `src` face summaries.
 * @param {object[]} wasmFaces Ordered WASM face summaries.
 * @returns {{comparedFaceCount: number, unpairedFaceCount: number, geometryMismatchCount: number, boundaryMismatchCount: number, spanMismatchCount: number, allMatch: boolean}} Counted face-parity summary.
 */
export function compareFaceParity(srcFaces, wasmFaces) {
    const comparedFaceCount = Math.min(srcFaces.length, wasmFaces.length)
    let geometryMismatchCount = 0
    let boundaryMismatchCount = 0
    let spanMismatchCount = 0

    for (let index = 0; index < comparedFaceCount; index += 1) {
        const srcFace = srcFaces[index]
        const wasmFace = wasmFaces[index]

        const spanMismatch = srcFace.triangles !== wasmFace.triangles || srcFace.vertices !== wasmFace.vertices
        if (spanMismatch) {
            spanMismatchCount += 1
        }

        const boundaryMismatch = srcFace.boundaryKey !== wasmFace.boundaryKey
        if (boundaryMismatch) {
            boundaryMismatchCount += 1
        }

        const areaRelativeDelta = Math.abs(srcFace.area - wasmFace.area) / Math.max(Math.abs(wasmFace.area), 1e-12)
        const centroidDelta = Math.hypot(
            srcFace.centroid[0] - wasmFace.centroid[0],
            srcFace.centroid[1] - wasmFace.centroid[1],
            srcFace.centroid[2] - wasmFace.centroid[2]
        )
        const compareNormals = shouldCompareFaceGeometryNormals(srcFace, wasmFace)
        const normalAlignment = compareNormals ? dot3(srcFace.normal, wasmFace.normal) : 1
        const geometryMismatch =
            areaRelativeDelta > faceGeometryThresholds.areaRelative ||
            centroidDelta > faceGeometryThresholds.centroidDistance ||
            normalAlignment < faceGeometryThresholds.normalDot
        if (geometryMismatch) {
            geometryMismatchCount += 1
        }
    }

    const unpairedFaceCount = Math.abs(srcFaces.length - wasmFaces.length)
    return {
        comparedFaceCount,
        unpairedFaceCount,
        geometryMismatchCount,
        boundaryMismatchCount,
        spanMismatchCount,
        allMatch: geometryMismatchCount === 0 && boundaryMismatchCount === 0 && spanMismatchCount === 0 && unpairedFaceCount === 0
    }
}

/**
 * Counts one undirected triangle edge without allocating string keys for normal mesh sizes.
 *
 * @param {Map<number|string, number>} edgeIndexes Edge key to local edge index.
 * @param {number[]} edgeFirstVertices First vertex for each unique edge.
 * @param {number[]} edgeSecondVertices Second vertex for each unique edge.
 * @param {number[]} edgeCounts Occurrence count for each unique edge.
 * @param {number} firstVertex First edge vertex.
 * @param {number} secondVertex Second edge vertex.
 * @param {number} edgeKeyStride Numeric edge-key stride.
 * @param {boolean} useNumericEdgeKeys Whether numeric edge keys are safe for this mesh.
 * @returns {void}
 */
function countEdge(
    edgeIndexes,
    edgeFirstVertices,
    edgeSecondVertices,
    edgeCounts,
    firstVertex,
    secondVertex,
    edgeKeyStride,
    useNumericEdgeKeys
) {
    const lowVertex = firstVertex < secondVertex ? firstVertex : secondVertex
    const highVertex = firstVertex < secondVertex ? secondVertex : firstVertex
    const key = useNumericEdgeKeys ? lowVertex * edgeKeyStride + highVertex : `${lowVertex}:${highVertex}`
    const edgeIndex = edgeIndexes.get(key)
    if (edgeIndex === undefined) {
        edgeIndexes.set(key, edgeCounts.length)
        edgeFirstVertices.push(lowVertex)
        edgeSecondVertices.push(highVertex)
        edgeCounts.push(1)
        return
    }

    edgeCounts[edgeIndex] += 1
}

/**
 * Builds the approximate boundary-coordinate key used by the compare page.
 *
 * @param {ArrayLike<number>} positions Flat vertex position buffer.
 * @param {Set<number>} boundaryVertices Boundary vertex indices.
 * @returns {string} Lexicographically sorted rounded boundary coordinate key.
 */
function buildBoundaryKey(positions, boundaryVertices) {
    const boundaryKeyParts = []
    for (const vertexIndex of boundaryVertices) {
        boundaryKeyParts.push(formatBoundaryVertex(positions, vertexIndex))
    }

    boundaryKeyParts.sort()
    return boundaryKeyParts.join('|')
}

/**
 * Formats one boundary vertex with the same compact six-decimal contract as the old compare-page summary.
 *
 * @param {ArrayLike<number>} positions Flat vertex position buffer.
 * @param {number} vertexIndex Boundary vertex index.
 * @returns {string} Rounded coordinate triplet.
 */
function formatBoundaryVertex(positions, vertexIndex) {
    const offset = vertexIndex * 3
    return `${formatBoundaryCoordinate(positions[offset])},${formatBoundaryCoordinate(positions[offset + 1])},${formatBoundaryCoordinate(positions[offset + 2])}`
}

/**
 * Rounds a coordinate to the boundary-key precision used by the face comparison summary.
 *
 * @param {number} value Coordinate value.
 * @returns {string} Compact rounded coordinate string.
 */
function formatBoundaryCoordinate(value) {
    const roundedValue = Number(Number(value).toFixed(Math.log10(boundaryCoordinateScale)))
    return String(Object.is(roundedValue, -0) ? 0 : roundedValue)
}

/**
 * Reports whether an aggregate face normal is stable enough to compare.
 *
 * Closed shells have near-zero aggregate normal vectors by construction; their normalized direction
 * is cancellation noise, so the compare page relies on span, boundary, area, and centroid parity.
 *
 * @param {{area: number, normalMagnitude?: number}} srcFace First face summary.
 * @param {{area: number, normalMagnitude?: number}} wasmFace Second face summary.
 * @returns {boolean} `true` when both normal sums are meaningful relative to face area.
 */
function shouldCompareFaceGeometryNormals(srcFace, wasmFace) {
    return hasStableFaceGeometryNormal(srcFace) && hasStableFaceGeometryNormal(wasmFace)
}

/**
 * Reports whether one area-weighted normal sum is numerically meaningful.
 *
 * @param {{area: number, normalMagnitude?: number}} face Face summary.
 * @returns {boolean} `true` when the normalized normal direction is stable.
 */
function hasStableFaceGeometryNormal(face) {
    const normalMagnitude = Number(face?.normalMagnitude)
    if (!Number.isFinite(normalMagnitude)) {
        return true
    }

    return normalMagnitude >= Math.max(Math.abs(Number(face?.area) || 0) * faceGeometryThresholds.normalMagnitudeAreaRatio, 1e-12)
}

/**
 * Computes the dot product between two 3D vectors.
 *
 * @param {number[]} leftValues Left operand.
 * @param {number[]} rightValues Right operand.
 * @returns {number} Dot product.
 */
function dot3(leftValues, rightValues) {
    return (
        (leftValues[0] ?? 0) * (rightValues[0] ?? 0) +
        (leftValues[1] ?? 0) * (rightValues[1] ?? 0) +
        (leftValues[2] ?? 0) * (rightValues[2] ?? 0)
    )
}

/**
 * Compares the unmodified results received from the two workers, before Float32 rendering.
 * Face diagnostics explain differing STEP meshes. Exact twins already agree on every face span.
 * @param {object} source Structured-cloned source result.
 * @param {object} reference Structured-cloned reference result.
 * @returns {{firstDifference: string|null, faceParity: object}} First differing field and face counts.
 */
export function compareTransferredResults(source, reference) {
    const difference = firstResultDifference(source, reference)
    if (difference === null) {
        const faceParity = compareFaceParity([], [])
        faceParity.comparedFaceCount = source.meshes.reduce((count, mesh) => count + (mesh.brep_faces?.length ?? 0), 0)
        return { firstDifference: null, faceParity }
    }
    const faceParity = compareFaceParity(buildFaceParityInput(source), buildFaceParityInput(reference))
    return { firstDifference: '$' + difference, faceParity }
}

/**
 * Checks the worker wire format: plain data records, arrays with ordered own keys and transferred numeric views.
 * Structured clone has already resolved enumerable getters into data properties. Inspect keys to retain holes and undefined.
 * Paths are assembled only after a difference is found.
 * @param {*} left One received value.
 * @param {*} right Its counterpart.
 * @returns {string|null} Relative field path, including an empty path for this value, or null on equality.
 */
function firstResultDifference(left, right) {
    if (Object.is(left, right)) return null
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return ''
    const prototype = Object.getPrototypeOf(left)
    if (prototype !== Object.getPrototypeOf(right)) return ''
    if (ArrayBuffer.isView(left)) {
        if (left.byteLength !== right.byteLength) return '.byteLength'
        // F64 coordinates and U32 indices share this aligned word walk. Read complete view bytes
        // without copying or converting numbers so signed zeros and subarray offsets survive.
        const unit = left.BYTES_PER_ELEMENT ?? 1
        const View = unit >= 4 ? Uint32Array : Uint8Array
        const stride = View.BYTES_PER_ELEMENT
        const a = new View(left.buffer, left.byteOffset, left.byteLength / stride)
        const b = new View(right.buffer, right.byteOffset, right.byteLength / stride)
        for (let index = 0; index < a.length; index++) {
            if (a[index] !== b[index]) return `[${Math.floor((index * stride) / unit)}]`
        }
        return null
    }

    const array = Array.isArray(left)
    if (array && left.length !== right.length) return '.length'
    if (!array && prototype !== Object.prototype && prototype !== null) return ''
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    for (let index = 0; index < Math.max(leftKeys.length, rightKeys.length); index++) {
        const key = leftKeys[index]
        const peer = rightKeys[index]
        if (key !== peer) {
            if (key !== undefined && !Object.hasOwn(right, key)) return resultFieldPath(array, key)
            if (peer !== undefined && !Object.hasOwn(left, peer)) return resultFieldPath(array, peer)
            return ' (field order)'
        }
        const nested = firstResultDifference(left[key], right[key])
        if (nested !== null) return resultFieldPath(array, key) + nested
    }
    return null
}

/** Formats an actual worker record field or array slot after a difference has been located. */
function resultFieldPath(array, key) {
    if (array && /^(0|[1-9]\d*)$/.test(key)) return `[${key}]`
    return /^[a-z_$][\w$]*$/i.test(key) ? '.' + key : `[${JSON.stringify(key)}]`
}
