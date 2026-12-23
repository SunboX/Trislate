import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'

/** Refines surface triangles and keeps their orientation, normals, and UV bookkeeping consistent. */
export class TriangleRefinement {
    /**
     * Computes refine trimmed surface triangles for triangle refinement.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} sameSense Same sense used by the operation.
     * @param {{ position: number[], uv: number[] }[]} loopSamples Loop samples used by the operation.
     * @param {number[][]} loopUvs Loop uvs used by the operation.
     * @param {number[]} baseIndices Base indices used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `trimmedSurfaceRefinementMaxDepth`.
     * @returns {{ positions: unknown[], normals: unknown[], indices: unknown[] }} Value.
     */
    static refineTrimmedSurfaceTriangles(surface, sameSense, loopSamples, loopUvs, baseIndices, settings) {
        const positions = []
        const normals = []
        const indices = []
        const vertexUvs = []
        const vertexIndexByKey = new Map()
        const boundaryVertexIndices = []
        const maxDepth =
            settings?.trimmedSurfaceRefinementMaxDepth ??
            (surface?.type === 'torus' ? 2 : surface?.type === 'bspline_surface' ? 2 : surface?.type === 'sphere' ? 1 : 0)

        /**
         * Resolves a stable vertex index for one UV sample, reusing midpoint vertices shared by adjacent triangles.
         *
         * @param {number[]} uv Surface parameters.
         * @param {number[]|null} [preferredPosition=null] Optional exact boundary position.
         * @returns {number} Vertex index.
         */
        function resolveVertexIndex(uv, preferredPosition = null) {
            const key = TriangleRefinement.trimmedUvKey(uv)
            if (vertexIndexByKey.has(key)) {
                return vertexIndexByKey.get(key)
            }

            const evaluation = AnalyticGeometry.evaluateSurface(surface, uv)
            const index = positions.length
            positions.push(preferredPosition ?? evaluation.position)
            normals.push(sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
            vertexUvs.push(uv.slice())
            vertexIndexByKey.set(key, index)
            return index
        }

        /**
         * Recursively refines one UV triangle when its curved-surface deflection exceeds the target tolerance.
         *
         * @param {number} firstIndex First vertex index.
         * @param {number} secondIndex Second vertex index.
         * @param {number} thirdIndex Third vertex index.
         * @param {number} depth Current refinement depth.
         * @returns {void}
         */
        function appendTriangle(firstIndex, secondIndex, thirdIndex, depth) {
            if (
                depth < maxDepth &&
                TriangleRefinement.#triangleNeedsRefinement(
                    surface,
                    vertexUvs[firstIndex],
                    vertexUvs[secondIndex],
                    vertexUvs[thirdIndex],
                    positions[firstIndex],
                    positions[secondIndex],
                    positions[thirdIndex],
                    settings
                )
            ) {
                const firstSecondIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[firstIndex], vertexUvs[secondIndex]))
                const secondThirdIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[secondIndex], vertexUvs[thirdIndex]))
                const thirdFirstIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[thirdIndex], vertexUvs[firstIndex]))

                appendTriangle(firstIndex, firstSecondIndex, thirdFirstIndex, depth + 1)
                appendTriangle(firstSecondIndex, secondIndex, secondThirdIndex, depth + 1)
                appendTriangle(thirdFirstIndex, secondThirdIndex, thirdIndex, depth + 1)
                appendTriangle(firstSecondIndex, secondThirdIndex, thirdFirstIndex, depth + 1)
                return
            }

            TriangleRefinement.pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex)
        }

        for (let sampleIndex = 0; sampleIndex < loopSamples.length; sampleIndex += 1) {
            boundaryVertexIndices.push(resolveVertexIndex(loopUvs[sampleIndex], loopSamples[sampleIndex].position))
        }

        for (let index = 0; index < baseIndices.length; index += 3) {
            appendTriangle(
                boundaryVertexIndices[baseIndices[index]],
                boundaryVertexIndices[baseIndices[index + 1]],
                boundaryVertexIndices[baseIndices[index + 2]],
                0
            )
        }

        return {
            positions,
            normals,
            indices
        }
    }

    /**
     * Reports whether one curved-surface triangle exceeds the requested deflection tolerance.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} firstUv First surface parameter.
     * @param {number[]} secondUv Second surface parameter.
     * @param {number[]} thirdUv Third surface parameter.
     * @param {number[]} firstPosition First sampled position.
     * @param {number[]} secondPosition Second sampled position.
     * @param {number[]} thirdPosition Third sampled position.
     * @param {{linearDeflection: number}} settings Meshing settings.
     * @returns {boolean} `true` when the triangle should be split.
     * @private
     */
    static #triangleNeedsRefinement(surface, firstUv, secondUv, thirdUv, firstPosition, secondPosition, thirdPosition, settings) {
        const tolerance = Math.max((Number(settings?.linearDeflection) || 0) * (settings?.trimmedSurfaceRefinementLinearMultiplier ?? 1), 1e-6)
        const probes = [
            {
                uv: TriangleRefinement.midpointUv(firstUv, secondUv),
                linearPosition: TriangleRefinement.midpoint3(firstPosition, secondPosition)
            },
            {
                uv: TriangleRefinement.midpointUv(secondUv, thirdUv),
                linearPosition: TriangleRefinement.midpoint3(secondPosition, thirdPosition)
            },
            {
                uv: TriangleRefinement.midpointUv(thirdUv, firstUv),
                linearPosition: TriangleRefinement.midpoint3(thirdPosition, firstPosition)
            },
            {
                uv: TriangleRefinement.averageUv3(firstUv, secondUv, thirdUv),
                linearPosition: TriangleRefinement.#averagePoint3(firstPosition, secondPosition, thirdPosition)
            }
        ]

        for (const probe of probes) {
            const surfacePosition = AnalyticGeometry.evaluateSurface(surface, probe.uv).position
            if (CircularRailSampling.pointDistance(surfacePosition, probe.linearPosition) > tolerance) {
                return true
            }
        }

        return false
    }

    /**
     * Emits one triangle with winding aligned to its sampled vertex normals.
     *
     * Whole-face winding correction later in the pipeline cannot fix mixed-sign triangles inside one
     * trimmed periodic patch, so the trimmed-surface path orients each triangle before export.
     *
     * @param {number[]} indices Output index array.
     * @param {number[][]} positions Vertex positions.
     * @param {number[][]} normals Vertex normals.
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @param {number} thirdIndex Third vertex index.
     * @internal
     * @returns {void}
     */
    static pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex) {
        const first = positions[firstIndex]
        const second = positions[secondIndex]
        const third = positions[thirdIndex]
        const firstNormal = normals[firstIndex]
        const secondNormal = normals[secondIndex]
        const thirdNormal = normals[thirdIndex]
        const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
        const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
        const cross = [
            edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
            edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
            edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
        ]
        const averagedNormal = [
            firstNormal[0] + secondNormal[0] + thirdNormal[0],
            firstNormal[1] + secondNormal[1] + thirdNormal[1],
            firstNormal[2] + secondNormal[2] + thirdNormal[2]
        ]
        const dot = cross[0] * averagedNormal[0] + cross[1] * averagedNormal[1] + cross[2] * averagedNormal[2]

        if (dot < 0) {
            indices.push(firstIndex, thirdIndex, secondIndex)
            return
        }

        indices.push(firstIndex, secondIndex, thirdIndex)
    }

    /**
     * Reorients every triangle in one strip mesh against its sampled normals.
     *
     * @param {number[]} baseIndices Triangle indices.
     * @param {number[][]} positions Vertex positions.
     * @param {number[][]} normals Vertex normals.
     * @returns {number[]} Winding-corrected triangle indices.
     * @internal
     */
    static orientStripTrianglesLocally(baseIndices, positions, normals) {
        const oriented = []
        for (let index = 0; index < baseIndices.length; index += 3) {
            TriangleRefinement.pushLocallyOrientedTriangle(oriented, positions, normals, baseIndices[index], baseIndices[index + 1], baseIndices[index + 2])
        }
        return oriented
    }

    /**
     * Computes vertex normals using the vertex normal calculation accumulation model.
     *
     * Normal calculation computes one single-precision triangle cross product per face triangle, accumulates that
     * vector into each referenced node, and normalizes the accumulated node vectors. The importer then
     * optionally flips those normals for reversed faces.
     *
     * @param {number[][]} positions Vertex positions.
     * @param {number[]} indices Triangle index buffer.
     * @param {boolean} sameSense Face orientation flag to apply after accumulation.
     * @returns {number[][]} Vertex normals.
     */
    static computePolyTriangulationVertexNormals(positions, indices, sameSense) {
        const normals = positions.map(() => [0, 0, 0])
        for (let index = 0; index < indices.length; index += 3) {
            const firstIndex = indices[index]
            const secondIndex = indices[index + 1]
            const thirdIndex = indices[index + 2]
            const first = positions[firstIndex]
            const second = positions[secondIndex]
            const third = positions[thirdIndex]
            const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const triangleNormal = [
                Math.fround(edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1]),
                Math.fround(edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2]),
                Math.fround(edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0])
            ]
            for (const vertexIndex of [firstIndex, secondIndex, thirdIndex]) {
                normals[vertexIndex][0] = Math.fround(normals[vertexIndex][0] + triangleNormal[0])
                normals[vertexIndex][1] = Math.fround(normals[vertexIndex][1] + triangleNormal[1])
                normals[vertexIndex][2] = Math.fround(normals[vertexIndex][2] + triangleNormal[2])
            }
        }

        const orientation = sameSense ? 1 : -1
        return normals.map((normal) => {
            const length = Math.hypot(normal[0], normal[1], normal[2])
            if (length === 0) {
                return [0, 0, orientation]
            }

            return [
                Math.fround((normal[0] / length) * orientation),
                Math.fround((normal[1] / length) * orientation),
                Math.fround((normal[2] / length) * orientation)
            ]
        })
    }

    /**
     * Computes the midpoint of two UV coordinates.
     *
     * @param {number[]} firstUv First parameter coordinate.
     * @param {number[]} secondUv Second parameter coordinate.
     * @returns {number[]} Midpoint UV coordinate.
     * @internal
     */
    static midpointUv(firstUv, secondUv) {
        return [(firstUv[0] + secondUv[0]) / 2, (firstUv[1] + secondUv[1]) / 2]
    }

    /**
     * Computes the centroid of one UV triangle.
     *
     * @param {number[]} firstUv First parameter coordinate.
     * @param {number[]} secondUv Second parameter coordinate.
     * @param {number[]} thirdUv Third parameter coordinate.
     * @returns {number[]} Average UV coordinate.
     * @internal
     */
    static averageUv3(firstUv, secondUv, thirdUv) {
        return [(firstUv[0] + secondUv[0] + thirdUv[0]) / 3, (firstUv[1] + secondUv[1] + thirdUv[1]) / 3]
    }

    /**
     * Computes the midpoint of two 3D positions.
     *
     * @param {number[]} first First position.
     * @param {number[]} second Second position.
     * @returns {number[]} Midpoint position.
     * @internal
     */
    static midpoint3(first, second) {
        return [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2, (first[2] + second[2]) / 2]
    }

    /**
     * Computes the centroid of one 3D triangle.
     *
     * @param {number[]} first First position.
     * @param {number[]} second Second position.
     * @param {number[]} third Third position.
     * @returns {number[]} Average position.
     * @private
     */
    static #averagePoint3(first, second, third) {
        return [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3, (first[2] + second[2] + third[2]) / 3]
    }

    /**
     * Builds a stable lookup key for one UV coordinate.
     *
     * @param {number[]} uv Surface parameters.
     * @returns {string} Rounded UV key.
     * @internal
     */
    static trimmedUvKey(uv) {
        return `${Number(uv[0]).toFixed(12)},${Number(uv[1]).toFixed(12)}`
    }
}

/**
 * A reusable membership set for integer IDs such as mesh nodes or links, emptied in constant time.
 *
 * Non-negative integer IDs are stamped with the current generation in a typed array that the owner keeps
 * between uses; any other value goes to an ordinary Set. `has` therefore answers exactly as a Set holding
 * the same values would, -0 and +0 included. `begin` starts a new, empty generation.
 */
export class GenerationMarks {
    // Largest ID stamped in the typed array; larger or non-integer values use the fallback Set.
    static #MAX_STAMPED_ID = 2 ** 20
    #stamps = new Uint32Array(0)
    #generation = 0
    /** @type {Set<unknown>|null} */
    #other = null

    /**
     * Starts an empty membership.
     * @returns {GenerationMarks} This instance, now empty.
     */
    begin() {
        this.#generation = (this.#generation + 1) >>> 0
        if (this.#generation === 0) {
            this.#stamps.fill(0)
            this.#generation = 1
        }
        this.#other = null
        return this
    }

    /**
     * Adds an ID.
     * @param {unknown} id ID to add.
     * @returns {void}
     */
    add(id) {
        if (!GenerationMarks.#stamped(id)) {
            this.#other ??= new Set()
            this.#other.add(id)
            return
        }
        if (id >= this.#stamps.length) {
            const grown = new Uint32Array(Math.max(id + 1, this.#stamps.length * 2, 64))
            grown.set(this.#stamps)
            this.#stamps = grown
        }
        this.#stamps[id] = this.#generation
    }

    /**
     * Reports whether an ID was added since the last `begin`.
     * @param {unknown} id ID to test.
     * @returns {boolean} Whether it is a member.
     */
    has(id) {
        if (!GenerationMarks.#stamped(id)) {
            return this.#other?.has(id) === true
        }
        return id < this.#stamps.length && this.#stamps[id] === this.#generation
    }

    /**
     * Reports whether an ID lives in the typed stamps.
     * @param {unknown} id ID to classify.
     * @returns {boolean} Whether it is an integer in [0, #MAX_STAMPED_ID].
     */
    static #stamped(id) {
        return Number.isInteger(id) && id >= 0 && id <= GenerationMarks.#MAX_STAMPED_ID
    }
}

/**
 * Maps a UV coordinate pair to a value with exactly the key equality of a `${u},${v}` string key.
 *
 * For two number coordinates the string forms are equal exactly when each coordinate pair is equal
 * under SameValueZero: Number#toString prints distinct doubles differently, except that -0 and +0 both
 * print "0", and every NaN prints "NaN". Number pairs therefore live in an open-addressing table on
 * typed arrays, which formats no strings. Any other coordinate (undefined, null,...) keeps its string
 * key in an ordinary Map. Such a string never equals the string of a number pair, so a key is stored in
 * exactly one of the two places and lookups agree with the former string-keyed Map. The one exception is
 * a non-number coordinate that formats like a number, such as the string "1"; callers pass numbers,
 * undefined or null, for which the equivalence is exact.
 *
 * @template T
 */
export class UvPairMap {
    // Scratch view that exposes the bits of one double for hashing.
    static #bits = new Float64Array(1)
    static #words = new Uint32Array(UvPairMap.#bits.buffer)

    /** @type {Float64Array} */
    #us
    /** @type {Float64Array} */
    #vs
    /** @type {T[]} */
    #values = []
    /** @type {Int32Array} Entry index per bucket, -1 for an empty bucket. */
    #slots
    #count = 0
    /** @type {Map<string, T>|null} */
    #other = null

    /**
     * Creates an empty map.
     * @param {number} [capacity=16] Expected number of number-pair entries before the first growth.
     */
    constructor(capacity = 16) {
        let entries = 16
        while (entries < capacity) {
            entries *= 2
        }
        this.#us = new Float64Array(entries)
        this.#vs = new Float64Array(entries)
        this.#slots = new Int32Array(entries * 2).fill(-1)
    }

    /**
     * Number of stored pairs.
     * @returns {number} Entry count of both stores.
     */
    get size() {
        return this.#count + (this.#other?.size ?? 0)
    }

    /**
     * Removes every entry while keeping the allocated storage for reuse.
     * @returns {void}
     */
    clear() {
        if (this.#count !== 0) {
            this.#slots.fill(-1)
            this.#values.length = 0
            this.#count = 0
        }
        this.#other = null
    }

    /**
     * Reads the value stored for a pair.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @returns {T|undefined} Stored value, or undefined when the pair is absent.
     */
    get(u, v) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            return this.#other?.get(`${u},${v}`)
        }
        const entry = this.#find(u, v)
        return entry < 0 ? undefined : this.#values[entry]
    }

    /**
     * Reports whether a pair is stored.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @returns {boolean} Whether the pair has an entry, whatever its value.
     */
    has(u, v) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            return this.#other?.has(`${u},${v}`) === true
        }
        return this.#find(u, v) >= 0
    }

    /**
     * Stores a value for a pair unless the pair already has one, like `if (!map.has(key)) map.set(key, value)`.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @param {T} value Value stored for a new pair.
     * @returns {boolean} Whether the pair was new.
     */
    setIfAbsent(u, v, value) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            const key = `${u},${v}`
            this.#other ??= new Map()
            if (this.#other.has(key)) {
                return false
            }
            this.#other.set(key, value)
            return true
        }
        if (this.#find(u, v) >= 0) {
            return false
        }
        if ((this.#count + 1) * 2 > this.#slots.length) {
            this.#grow()
        }
        const entry = this.#count++
        this.#us[entry] = u
        this.#vs[entry] = v
        this.#values[entry] = value
        this.#link(entry, UvPairMap.#hash(u, v))
        return true
    }

    /**
     * Finds the entry of a number pair.
     * @param {number} u First coordinate.
     * @param {number} v Second coordinate.
     * @returns {number} Entry index, or -1 when absent.
     */
    #find(u, v) {
        const slots = this.#slots
        const mask = slots.length - 1
        let slot = UvPairMap.#hash(u, v) & mask
        for (let entry = slots[slot]; entry >= 0; entry = slots[slot]) {
            if (UvPairMap.#same(this.#us[entry], u) && UvPairMap.#same(this.#vs[entry], v)) {
                return entry
            }
            slot = (slot + 1) & mask
        }
        return -1
    }

    /**
     * Places an entry in the first free bucket of its probe sequence.
     * @param {number} entry Entry index.
     * @param {number} hash Unsigned hash of its pair.
     * @returns {void}
     */
    #link(entry, hash) {
        const slots = this.#slots
        const mask = slots.length - 1
        let slot = hash & mask
        while (slots[slot] >= 0) {
            slot = (slot + 1) & mask
        }
        slots[slot] = entry
    }

    /**
     * Doubles the entry storage and rebuilds the buckets.
     * @returns {void}
     */
    #grow() {
        const entries = this.#us.length * 2
        const us = new Float64Array(entries)
        us.set(this.#us)
        const vs = new Float64Array(entries)
        vs.set(this.#vs)
        this.#us = us
        this.#vs = vs
        this.#slots = new Int32Array(entries * 2).fill(-1)
        for (let entry = 0; entry < this.#count; entry += 1) {
            this.#link(entry, UvPairMap.#hash(us[entry], vs[entry]))
        }
    }

    /**
     * Compares two coordinates under SameValueZero.
     * @param {number} stored Stored coordinate.
     * @param {number} query Queried coordinate.
     * @returns {boolean} Whether both are equal numbers, either zero, or both NaN.
     */
    static #same(stored, query) {
        return stored === query || (stored !== stored && query !== query)
    }

    /**
     * Hashes a number pair consistently with SameValueZero: both zeros hash alike and every NaN hashes alike.
     * @param {number} u First coordinate.
     * @param {number} v Second coordinate.
     * @returns {number} Unsigned 32-bit hash.
     */
    static #hash(u, v) {
        return (Math.imul(UvPairMap.#coordinateHash(u), 0x9e3779b1) ^ UvPairMap.#coordinateHash(v)) >>> 0
    }

    /**
     * Mixes the bits of one canonical coordinate.
     * @param {number} value Coordinate.
     * @returns {number} Signed 32-bit hash; zero and NaN map to fixed values.
     */
    static #coordinateHash(value) {
        if (value === 0 || value !== value) {
            return value === 0 ? 0 : 0x7ff80000
        }
        UvPairMap.#bits[0] = value
        let hash = Math.imul(UvPairMap.#words[0] ^ (UvPairMap.#words[1] >>> 7), 0x85ebca77) ^ UvPairMap.#words[1]
        hash ^= hash >>> 15
        hash = Math.imul(hash, 0x2c1b3c6d)
        return hash ^ (hash >>> 12)
    }
}

/**
 * Answers `trimmedUvKey` membership over a node set without formatting every node.
 *
 * It behaves like a Set built from the keys of the frontier prefix and of every node referenced by the
 * index buffer, plus the keys added later. `TriangleRefinement.trimmedUvKey` prints each coordinate with
 * toFixed(12): below 1e21 that is the multiple of 1e-12 nearest to the value, from 1e21 on the shortest
 * round-trip string, so two coordinates that print alike lie within 1e-12 of each other. Scaling by 2^20 is
 * exact, so such coordinates fall in the same or adjacent cells of width 2^-20. Nodes are chained by cell;
 * a query formats only the nodes of the nine cells around the queried UV and compares the strings exactly.
 * Nodes with a coordinate that is not finite, or that overflows when scaled, are formatted up front: only
 * a queried UV of the same kind can print like them, and such a UV is answered from those keys alone.
 */
export class TrimmedUvKeyIndex {
    // Power-of-two cell scale; multiplying by it is exact for every finite double that does not overflow.
    static #SCALE = 2 ** 20

    /** @type {number[][]} */
    #positions
    /** @type {Int32Array} First chained node per bucket, or -1. */
    #heads
    /** @type {Int32Array} Next chained node in the same bucket, or -1. */
    #next
    #mask
    /** @type {Set<string>} Keys of nodes without a finite cell, and every added key. */
    #exact = new Set()

    /**
     * Indexes the frontier prefix and the nodes referenced by a triangulation.
     * @param {number[][]} positions Node UVs; read again by later queries, so the caller keeps them unchanged.
     * @param {number} boundaryCount Frontier prefix that is always included.
     * @param {Iterable<number>} indices Index buffer whose nodes are included; values outside the node range are ignored.
     */
    constructor(positions, boundaryCount, indices) {
        this.#positions = positions
        const active = new Uint8Array(positions.length)
        for (const index of indices) {
            active[index] = 1
        }
        let buckets = 16
        while (buckets < positions.length) {
            buckets *= 2
        }
        this.#heads = new Int32Array(buckets).fill(-1)
        this.#next = new Int32Array(positions.length)
        this.#mask = buckets - 1
        for (let index = 0; index < positions.length; index += 1) {
            if (index >= boundaryCount && !active[index]) {
                continue
            }
            const uv = positions[index]
            const cellU = Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE)
            const cellV = Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE)
            if (!Number.isFinite(cellU) || !Number.isFinite(cellV)) {
                this.#exact.add(TriangleRefinement.trimmedUvKey(uv))
                continue
            }
            const bucket = TrimmedUvKeyIndex.#bucket(cellU, cellV) & this.#mask
            this.#next[index] = this.#heads[bucket]
            this.#heads[bucket] = index
        }
    }

    /**
     * Adds a key, as `Set.prototype.add` would.
     * @param {string} key Key from `TriangleRefinement.trimmedUvKey`.
     * @returns {void}
     */
    add(key) {
        this.#exact.add(key)
    }

    /**
     * Reports whether a key is a member.
     * @param {string} key `TriangleRefinement.trimmedUvKey(uv)`.
     * @param {number[]} uv Coordinates the key was formatted from.
     * @returns {boolean} Whether an indexed node or an added key has this key.
     */
    has(key, uv) {
        if (this.#exact.has(key)) {
            return true
        }
        const cellU = Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE)
        const cellV = Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE)
        if (!Number.isFinite(cellU) || !Number.isFinite(cellV)) {
            return false
        }
        for (let offsetV = -1; offsetV <= 1; offsetV += 1) {
            for (let offsetU = -1; offsetU <= 1; offsetU += 1) {
                if (this.#cellHas(key, cellU + offsetU, cellV + offsetV)) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Compares the key of every node chained in one cell.
     * @param {string} key Queried key.
     * @param {number} cellU Integral U cell.
     * @param {number} cellV Integral V cell.
     * @returns {boolean} Whether a node of that cell has the key.
     */
    #cellHas(key, cellU, cellV) {
        const positions = this.#positions
        for (let index = this.#heads[TrimmedUvKeyIndex.#bucket(cellU, cellV) & this.#mask]; index >= 0; index = this.#next[index]) {
            const uv = positions[index]
            if (
                Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE) === cellU &&
                Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE) === cellV &&
                TriangleRefinement.trimmedUvKey(uv) === key
            ) {
                return true
            }
        }
        return false
    }

    /**
     * Hashes an integral cell pair; equal cells always hash alike.
     * @param {number} cellU Integral U cell, possibly beyond the int32 range.
     * @param {number} cellV Integral V cell.
     * @returns {number} Non-negative 31-bit hash.
     */
    static #bucket(cellU, cellV) {
        // ToInt32 keeps the low 32 bits of an integral double, which is enough for a bucket index.
        const hash = Math.imul(cellU | 0, 0x9e3779b1) ^ Math.imul(cellV | 0, 0x85ebca77)
        return (hash ^ (hash >>> 15)) & 0x7fffffff
    }
}
