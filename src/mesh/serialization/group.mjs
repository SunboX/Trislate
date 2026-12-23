import { hasFreeShellBoundary } from '../../brep/topology/shells.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { WorkingPoint } from '../sampler/geometry/working-point.mjs'
import { MeshPlacement, StoredTriangulationLocation } from '../placement/placement-utils.mjs'

/**
 * Computes stored vertex normals before applying the placement and face orientation.
 * @param {number[][]} positions Stored face-local nodes in transferred units.
 * @param {number[]} indices Output-oriented triangles.
 * @param {boolean} [sameSense=true] Whether output triangles retain the stored orientation.
 * @returns {number[][]} Unlocated unit direction values.
 */
export function computeStoredTriangulationNormals(positions, indices, sameSense = true) {
    // Store three consecutive single-precision components per node.
    // Typed stores perform the same float rounding without one scratch array per node.
    const normals = new Float32Array(positions.length * 3)
    for (let offset = 0; offset < indices.length; offset += 3) {
        const first = positions[indices[offset]]
        const second = positions[indices[offset + (sameSense ? 1 : 2)]]
        const third = positions[indices[offset + (sameSense ? 2 : 1)]]
        const ax = second[0] - first[0]
        const ay = second[1] - first[1]
        const az = second[2] - first[2]
        const bx = third[0] - first[0]
        const by = third[1] - first[1]
        const bz = third[2] - first[2]
        const x = Math.fround(ay * bz - az * by)
        const y = Math.fround(az * bx - ax * bz)
        const z = Math.fround(ax * by - ay * bx)
        for (let corner = 0; corner < 3; corner += 1) {
            const nodeOffset = indices[offset + corner] * 3
            normals[nodeOffset] += x
            normals[nodeOffset + 1] += y
            normals[nodeOffset + 2] += z
        }
    }

    const result = new Array(positions.length)
    for (let index = 0; index < result.length; index += 1) {
        const offset = index * 3
        result[index] = normalizeTriangulationNormal(normals[offset], normals[offset + 1], normals[offset + 2])
    }
    return result
}

/**
 * Normalizes the vector in single precision, then normalizes the resulting direction in double precision.
 *
 * @param {number} nx Accumulated float X component.
 * @param {number} ny Accumulated float Y component.
 * @param {number} nz Accumulated float Z component.
 * @returns {number[]} Unit shading direction.
 * @private
 */
function normalizeTriangulationNormal(nx, ny, nz) {
    const xx = Math.fround(nx * nx)
    const yy = Math.fround(ny * ny)
    const zz = Math.fround(nz * nz)
    const modulus = Math.fround(Math.sqrt(Math.fround(Math.fround(xx + yy) + zz)))
    if (modulus === 0) {
        return [0, 0, 1]
    }

    // Use a single-precision reciprocal so multiplication rounds in the same order for each component.
    const inverse = Math.fround(1 / modulus)
    const x = Math.fround(nx * inverse)
    const y = Math.fround(ny * inverse)
    const z = Math.fround(nz * inverse)
    const length = Math.sqrt(x * x + y * y + z * z)
    return [x / length, y / length, z / length]
}

// Classification of the point at infinity starts up to ten probe lines from every face.
const PROBES_PER_FACE = 10
// Barycentric distance to a triangle side below which a hit counts as a boundary hit.
const SIDE_TOLERANCE = 1e-9
// Interior face point selection goes this fraction of the way into a face. Uneven weights
// keep the line away from internal diagonals on symmetric triangulations.
const INNER_FRACTION = 0.41234

/**
 * Checks the orientation of a solid bounded by a single shell.
 *
 * Trace a line through a face interior against its outward normal. Consider the first intersection
 * as the line approaches from infinity. If the line leaves the material there, the orientation
 * places infinity inside the solid, so reverse the shell. A tangent or border hit is ambiguous.
 * Try the next face. Intersect the triangles to apply the same rule to every surface type.
 *
 * When an initial probe indicates inversion, check for free edges and contradictory face probes.
 * Either condition makes reversal ambiguous, so keep the original orientation.
 * @param {{face: object, sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell in face order.
 * @returns {boolean} Whether the shell has to be reversed.
 */
export function isInvertedClosedShell(entries) {
    for (let probe = 0; probe < PROBES_PER_FACE; probe += 1) {
        for (const { sample } of entries) {
            const transition = probeFace(entries, sample, probe)
            if (transition !== 0) {
                return (
                    transition > 0 &&
                    !hasFreeShellBoundary(entries.map((entry) => entry.face)) &&
                    entries.every((entry) => probeFace(entries, entry.sample, 0) >= 0)
                )
            }
        }
    }
    return false
}

/**
 * Sends one probe line from a face.
 * @param {{sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell.
 * @param {{positions: number[][], indices: number[]}|null|undefined} sample Face with the start point.
 * @param {number} probe Number of the probe on this face.
 * @returns {-1|0|1} 1 when the line leaves the material at the first hit, -1 when it enters it, 0 when it decides nothing.
 */
function probeFace(entries, sample, probe) {
    const triangle = findLargestTriangle(sample, probe)
    return triangle < 0 ? 0 : classifyFirstHit(entries, sample, triangle)
}

/**
 * Selects the triangle with the largest area, for the first probe in the whole face and for the others in equal parts of its triangle list.
 * @param {{positions: number[][], indices: number[]}|null|undefined} sample Triangulated face.
 * @param {number} probe Number of the probe, which selects the part.
 * @returns {number} Offset of the triangle in the index list, or -1 without a triangle of positive area.
 */
function findLargestTriangle(sample, probe) {
    const positions = sample?.positions
    const indices = sample?.indices
    const count = (indices?.length ?? 0) / 3
    const first = probe === 0 ? 0 : Math.floor((count * (probe - 1)) / (PROBES_PER_FACE - 1))
    const last = probe === 0 ? count : Math.floor((count * probe) / (PROBES_PER_FACE - 1))
    let selected = -1
    let largest = 0
    for (let offset = first * 3; offset < last * 3; offset += 3) {
        const a = positions[indices[offset]]
        const b = positions[indices[offset + 1]]
        const c = positions[indices[offset + 2]]
        const ux = b[0] - a[0]
        const uy = b[1] - a[1]
        const uz = b[2] - a[2]
        const vx = c[0] - a[0]
        const vy = c[1] - a[1]
        const vz = c[2] - a[2]
        const x = uy * vz - uz * vy
        const y = uz * vx - ux * vz
        const z = ux * vy - uy * vx
        const size = x * x + y * y + z * z
        if (size > largest) {
            largest = size
            selected = offset
        }
    }
    return selected
}

/**
 * Finds the first intersection on the line through an inner point of a triangle against its normal.
 * @param {{sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell.
 * @param {{positions: number[][], indices: number[]}} sample Face with the starting triangle.
 * @param {number} triangle Offset of the starting triangle in the index list.
 * @returns {-1|0|1} 1 when the line leaves the material at the first hit, -1 when it enters it, 0 when the hit is on a border.
 */
function classifyFirstHit(entries, sample, triangle) {
    const a = sample.positions[sample.indices[triangle]]
    const b = sample.positions[sample.indices[triangle + 1]]
    const c = sample.positions[sample.indices[triangle + 2]]
    const startB = INNER_FRACTION * (1 - INNER_FRACTION)
    const startC = 1 - INNER_FRACTION - startB
    const px = INNER_FRACTION * a[0] + startB * b[0] + startC * c[0]
    const py = INNER_FRACTION * a[1] + startB * b[1] + startC * c[1]
    const pz = INNER_FRACTION * a[2] + startB * b[2] + startC * c[2]
    const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
    const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
    const dx = -nx / length
    const dy = -ny / length
    const dz = -nz / length
    // Two directions across the line give every node plane coordinates with the line in the origin.
    const alongX = Math.abs(dx) < 0.6
    const ux = alongX ? 0 : -dz
    const uy = alongX ? dz : 0
    const uz = alongX ? -dy : dx
    const vx = dy * uz - dz * uy
    const vy = dz * ux - dx * uz
    const vz = dx * uy - dy * ux
    let nearest = Infinity
    let transition = 0
    for (const { sample: candidate } of entries) {
        const positions = candidate?.positions
        const indices = candidate?.indices
        for (let offset = 0; offset < (indices?.length ?? 0); offset += 3) {
            const first = positions[indices[offset]]
            const second = positions[indices[offset + 1]]
            const third = positions[indices[offset + 2]]
            const au = (first[0] - px) * ux + (first[1] - py) * uy + (first[2] - pz) * uz
            const bu = (second[0] - px) * ux + (second[1] - py) * uy + (second[2] - pz) * uz
            const cu = (third[0] - px) * ux + (third[1] - py) * uy + (third[2] - pz) * uz
            if ((au > 0 && bu > 0 && cu > 0) || (au < 0 && bu < 0 && cu < 0)) {
                continue
            }
            const av = (first[0] - px) * vx + (first[1] - py) * vy + (first[2] - pz) * vz
            const bv = (second[0] - px) * vx + (second[1] - py) * vy + (second[2] - pz) * vz
            const cv = (third[0] - px) * vx + (third[1] - py) * vy + (third[2] - pz) * vz
            // Twice the signed area across the line: negative where the normal runs against the line.
            const area = (bu - au) * (cv - av) - (bv - av) * (cu - au)
            if (area === 0) {
                continue
            }
            const weightA = (bu * cv - bv * cu) / area
            const weightB = (cu * av - cv * au) / area
            const weightC = 1 - weightA - weightB
            const inside = Math.min(weightA, weightB, weightC)
            if (inside < -SIDE_TOLERANCE) {
                continue
            }
            const parameter =
                weightA * ((first[0] - px) * dx + (first[1] - py) * dy + (first[2] - pz) * dz) +
                weightB * ((second[0] - px) * dx + (second[1] - py) * dy + (second[2] - pz) * dz) +
                weightC * ((third[0] - px) * dx + (third[1] - py) * dy + (third[2] - pz) * dz)
            if (parameter < nearest) {
                nearest = parameter
                transition = inside <= SIDE_TOLERANCE ? 0 : area > 0 ? 1 : -1
            }
        }
    }
    return transition
}

/** Serializes one mesh group with shared vertices and face colors. */
export class MeshGroupWriter {
    /**
     * Serializes ordered sampled face entries into the mesh format exposed by the public API.
     *
     * @param {{face: object, sample: {positions: number[][], normals: number[][], indices: number[], workingUnitPositions?: number[][], preserveVertices?: boolean, preserveUnusedVertices?: boolean, retainedBoundaryVertexCount?: number}}[]} faceEntries Ordered sampled faces.
     * @param {{name: string, color: number[]|undefined|null, matrix: number[][], positionScale: number, computedSolidShell?: boolean}} options Mesh serialization options.
     * @returns {object|null} Public mesh payload.
     */
    static write(faceEntries, options) {
        const positionArray = []
        const normalArray = []
        const surfaceNormalArray = options.meshingSettings?.includeSurfaceNormals === true ? [] : null
        const brepFaces = []
        const computedFaces = []
        const outputWorkingLocation = options.storedWorkingMatrix ?? MeshPlacement.scaleAffineTranslation(options.matrix, options.positionScale)
        const computedLocation =
            options.meshingSettings?.triangulationWorkingLocation ??
            options.meshingSettings?.occurrenceWorkingSurfaceTransform ??
            MeshPlacement.scaleAffineTranslation(options.matrix, options.positionScale)

        const deferAttributes = options.retainTriangulation === true && options.deferOccurrenceAttributes === true
        let nodeOffset = 0
        let triangleOffset = 0
        const tracedFaceSpec = globalThis.process?.env?.TRACE_CAD_SERIALIZED_FACES
        // An unset variable selects no face, so the index set is built only for a trace request.
        const tracedFaceIndexes =
            tracedFaceSpec == null
                ? null
                : new Set(
                      String(tracedFaceSpec)
                          .split(',')
                          .map((value) => Number.parseInt(value, 10))
                          .filter(Number.isInteger)
                  )
        // Faces share the group's location; its form and inverse are prepared on first use.
        /** @type {StoredTriangulationLocation|null} */
        let storedLocation = null
        const entries = faceEntries ?? []
        // Every face with nodes and triangles appends exactly its triangle indices. Sizing the
        // group's index array up front avoids repeated growth copies of the largest output array.
        let indexCount = 0
        for (let faceIndex = 0; faceIndex < entries.length; faceIndex++) {
            const sample = entries[faceIndex]?.sample
            if ((sample?.indices?.length ?? 0) !== 0 && (sample?.positions?.length ?? 0) !== 0) {
                indexCount += sample.indices.length
            }
        }
        const indexArray = new Array(indexCount)
        const shellReversed = options.computedSolidShell === true && isInvertedClosedShell(entries)
        let indexLength = 0
        // This loop runs once per group, often before the function is optimized. Indexed loops avoid
        // one iterator result per face here and one per triangle index below.
        for (let faceIndex = 0; faceIndex < entries.length; faceIndex++) {
            const { face, sample: faceSample } = entries[faceIndex]
            if (tracedFaceIndexes?.has(faceIndex)) {
                console.error(
                    'TRACE_SERIALIZED_FACE',
                    JSON.stringify({
                        meshName: options?.name ?? '',
                        faceIndex,
                        faceId: face?.id,
                        sameSense: face?.sameSense ?? null,
                        surfaceName: face?.surface?.entity?.name ?? null,
                        boundEdgeTypes: (face?.bounds ?? []).map((bound) => (bound?.edges ?? []).map((edge) => edge?.curveType ?? null)),
                        vertices: faceSample?.positions?.length ?? 0,
                        triangles: (faceSample?.indices?.length ?? 0) / 3
                    })
                )
            }
            if ((faceSample?.indices?.length ?? 0) === 0 || (faceSample?.positions?.length ?? 0) === 0) {
                brepFaces.push({
                    first: triangleOffset,
                    last: triangleOffset - 1,
                    color: face?.color ? MeshGroupWriter.toLinearColor(face.color) : null
                })
                continue
            }

            storedLocation ??= new StoredTriangulationLocation(computedLocation)
            const storedWorkingPositions = MeshGroupWriter.#storedWorkingPositions(
                faceSample,
                options.positionScale,
                computedLocation,
                storedLocation
            )
            const {
                positions: localStoredPositions,
                indices: localIndices,
                sourceIndices
            } = MeshGroupWriter.#appendFaceNodes(
                faceSample,
                storedWorkingPositions,
                outputWorkingLocation,
                options.matrix,
                deferAttributes ? null : positionArray,
                surfaceNormalArray !== null
            )
            const firstFaceVertex = nodeOffset
            nodeOffset += localStoredPositions.length
            for (let index = 0; index < localIndices.length; index++) {
                indexArray[indexLength++] = firstFaceVertex + localIndices[index]
            }
            // A reversed shell changes occurrence orientation, not its stored
            // triangulation or the surface's intrinsic normal computation.
            const occurrenceReversed = shellReversed || face?.computedShellReversed === true
            const faceReversed = (face?.sameSense === false) !== occurrenceReversed
            if (occurrenceReversed) {
                for (let index = indexLength - faceSample.indices.length; index < indexLength; index += 3) {
                    const second = indexArray[index + 1]
                    indexArray[index + 1] = indexArray[index + 2]
                    indexArray[index + 2] = second
                }
            }

            // Compute normals from indexed nodes in working units. Single-precision area accumulation
            // rounds differently if the vertices are scaled after computing the normals.
            const localNormals = computeStoredTriangulationNormals(localStoredPositions, localIndices, face?.sameSense !== false)
            // The sampler orients analytic directions to the face. Store the intrinsic
            // direction so nested occurrences apply their placement and reversal exactly once.
            const surfaceNormals = surfaceNormalArray && localNormals.map((fallback, node) => {
                const direction = faceSample.normals?.[sourceIndices?.[node] ?? node]
                if (direction?.length !== 3) {
                    return fallback
                }
                const length = Math.hypot(...direction)
                if (!(length > 0) || !Number.isFinite(length)) {
                    return fallback
                }
                const divisor = face?.sameSense === false ? -length : length
                return direction.map((value) => value / divisor)
            })
            computedFaces.push({
                ...(surfaceNormals ? { surfaceNormals } : {}),
                firstNode: firstFaceVertex,
                positions: localStoredPositions,
                normals: localNormals,
                reversed: faceReversed
            })
            if (!deferAttributes) {
                MeshGroupWriter.#appendFaceDirections(normalArray, localNormals, options, faceReversed)
                if (surfaceNormals) {
                    MeshGroupWriter.#appendFaceDirections(surfaceNormalArray, surfaceNormals, options, faceReversed)
                }
            }

            const triangleCount = faceSample.indices.length / 3
            brepFaces.push({
                first: triangleOffset,
                last: triangleOffset + triangleCount - 1,
                color: face?.color ? MeshGroupWriter.toLinearColor(face.color) : null
            })
            triangleOffset += triangleCount
        }

        // The count above matches the appended indices; keep the array exact even if a sample changed meanwhile.
        if (indexLength !== indexArray.length) {
            indexArray.length = indexLength
        }

        // Emit the mesh and face records even when tessellation produced no triangles.
        if (brepFaces.length === 0 && !options.retainEmptyShape) {
            return null
        }

        return {
            name: options.name,
            // Retain the local nodes and directions until the final occurrence placement is known.
            // Composing transforms first avoids repeated rounding and normalization.
            ...(options.retainTriangulation
                ? {
                      sourceTriangulation: {
                          faces: computedFaces,
                          ...(deferAttributes ? { nodeCount: nodeOffset } : {}),
                          matrix: outputWorkingLocation,
                          form: options.placementTransformForm ?? null,
                          ...(options.scaledLocation ? { homogeneousRotation: options.scaledLocation.homogeneousRotation,
                              uniformScale: options.scaledLocation.uniformScale } : {})
                      }
                  }
                : {}),
            attributes: {
                ...(surfaceNormalArray ? { surfaceNormal: { array: surfaceNormalArray } } : {}),
                position: {
                    array: positionArray
                },
                normal: {
                    array: normalArray
                }
            },
            index: {
                array: indexArray
            },
            ...(options.color ? { color: options.color } : {}),
            brep_faces: brepFaces
        }
    }

    /**
     * Converts an sRGB color record into the linear RGB arrays returned by the public mesh format.
     *
     * @param {object|null|undefined} color Semantic or topology color.
     * @returns {number[]|undefined} Linear RGB triplet or `undefined` when no base color is assigned.
     */
    static toLinearColor(color) {
        if (!color) {
            return undefined
        }

        return [MeshGroupWriter.#srgbToLinearChannel(color.red ?? 0), MeshGroupWriter.#srgbToLinearChannel(color.green ?? 0), MeshGroupWriter.#srgbToLinearChannel(color.blue ?? 0)]
    }

    /**
     * Exports indexed mesh nodes in binding order. Standalone raw sample entries
     * may instead request the public face-local position and normal welding.
     * @param {object} sample Sampled face with source-local triangle indices.
     * @param {number[][]} storedPositions Working-coordinate nodes after face storage.
     * @param {number[][]} outputLocation Occurrence transformation in working units.
     * @param {number[][]} matrix Occurrence transformation for raw source normals.
     * @param {number[]|null} output Appended mesh positions, or null for an export using the final occurrence location.
     * @param {boolean} retainSourceIndices Whether optional surface directions need the same node remapping.
     * @returns {{positions: number[][], indices: number[], sourceIndices?: number[]|null}} Stored positions and face-local triangles for Poly normals.
     * @private
     */
    static #appendFaceNodes(sample, storedPositions, outputLocation, matrix, output, retainSourceIndices) {
        const nodeCount = storedPositions.length
        const frontierCount = Number.isInteger(sample.retainedBoundaryVertexCount)
            ? Math.max(0, Math.min(nodeCount, sample.retainedBoundaryVertexCount))
            : 0
        const indexed = sample.preserveVertices === true || frontierCount === nodeCount
        const keepAll = sample.preserveUnusedVertices === true || frontierCount === nodeCount
        // Mesh generation always binds the frontier. Unbound candidate nodes after it
        // survive only on a triangle's first use. Fully bound input needs no remap.
        const liveInterior = indexed && !keepAll ? MeshGroupWriter.#findReferencedInterior(sample.indices, frontierCount, nodeCount) : null
        if (indexed && !liveInterior) {
            if (output) {
                for (let index = 0; index < storedPositions.length; index++) {
                    const placed = AffineTransform.evaluatedPosition(storedPositions[index], outputLocation)
                    output.push(placed[0], placed[1], placed[2])
                }
            }
            return { positions: storedPositions, indices: sample.indices }
        }

        const rawReferences = !indexed && !keepAll ? new Set(sample.indices) : null
        const rawVertexLookup = indexed ? null : new Map()
        const positions = []
        const nodeIndices = new Array(nodeCount)
        const sourceIndices = retainSourceIndices ? [] : null
        for (let index = 0; index < nodeCount; index++) {
            if (index >= frontierCount && liveInterior && !liveInterior[index - frontierCount]) {
                continue
            }
            if (index >= frontierCount && rawReferences && !rawReferences.has(index)) {
                continue
            }
            const placed = output || rawVertexLookup ? AffineTransform.evaluatedPosition(storedPositions[index], outputLocation) : null
            if (rawVertexLookup && index >= frontierCount) {
                const key = MeshGroupWriter.#buildRawFaceVertexKey(placed, sample.normals[index], matrix)
                const previous = rawVertexLookup.get(key)
                if (previous !== undefined) {
                    nodeIndices[index] = previous
                    continue
                }
                rawVertexLookup.set(key, positions.length)
            }
            nodeIndices[index] = positions.length
            positions.push(storedPositions[index])
            sourceIndices?.push(index)
            if (output) {
                output.push(placed[0], placed[1], placed[2])
            }
        }
        return { positions, sourceIndices, indices: Array.from(sample.indices, (index) => nodeIndices[index]) }
    }

    /**
     * Finds any unbound candidates after the registered frontier. When each one occurs
     * in a triangle the input is already compact, so its original indices can be used.
     * @param {number[]} indices Triangles referring to indexed sampler nodes.
     * @param {number} frontierCount Always-retained boundary slots.
     * @param {number} nodeCount Total allocated candidate slots.
     * @returns {Uint8Array|null} Referenced interior slots, or null when all are used.
     * @private
     */
    static #findReferencedInterior(indices, frontierCount, nodeCount) {
        const used = new Uint8Array(nodeCount - frontierCount)
        let remaining = used.length
        for (let position = 0; position < indices.length; position++) {
            const index = indices[position]
            if (index >= frontierCount && index < nodeCount && !used[index - frontierCount]) {
                used[index - frontierCount] = 1
                if (--remaining === 0) {
                    return null
                }
            }
        }
        return used
    }

    /**
     * Computes the existing weld key for external samples without registered node identities.
     * @param {number[]} point Placed vertex.
     * @param {number[]} normal Source-space vertex normal.
     * @param {number[][]} matrix Occurrence transform of the raw normal.
     * @returns {string} Face-local key for a raw vertex.
     * @private
     */
    static #buildRawFaceVertexKey(point, normal, matrix) {
        const normalX = matrix[0][0] * normal[0] + matrix[0][1] * normal[1] + matrix[0][2] * normal[2]
        const normalY = matrix[1][0] * normal[0] + matrix[1][1] * normal[1] + matrix[1][2] * normal[2]
        const normalZ = matrix[2][0] * normal[0] + matrix[2][1] * normal[1] + matrix[2][2] * normal[2]
        const length = Math.hypot(normalX, normalY, normalZ)
        return MeshGroupWriter.#buildFaceVertexKey(
            point[0], point[1], point[2],
            length === 0 ? 0 : normalX / length,
            length === 0 ? 0 : normalY / length,
            length === 0 ? 0 : normalZ / length
        )
    }

    /**
     * Builds a stable face-local vertex key for serialized mesh deduplication.
     *
     * @param {number} vertexX Transformed vertex x coordinate.
     * @param {number} vertexY Transformed vertex y coordinate.
     * @param {number} vertexZ Transformed vertex z coordinate.
     * @param {number} normalX Transformed normal x coordinate.
     * @param {number} normalY Transformed normal y coordinate.
     * @param {number} normalZ Transformed normal z coordinate.
     * @returns {string} Rounded face-local vertex key.
     * @private
     */
    static #buildFaceVertexKey(vertexX, vertexY, vertexZ, normalX, normalY, normalZ) {
        return [vertexX.toFixed(9), vertexY.toFixed(9), vertexZ.toFixed(9), normalX.toFixed(9), normalY.toFixed(9), normalZ.toFixed(9)].join(
            '|'
        )
    }

    /**
     * Adds oriented directions at the placement requested by this mesh job.
     * @param {never[]} output Output used by the operation.
     * @param {number[][]} directions Directions used by the operation.
     * @param {{ name: string, color: number[]|undefined|null, matrix: number[][], positionScale: number }} options Optional overrides for this operation.
     * @param {boolean} reversed Whether the occurrence runs in the opposite direction to the stored curve.
     * @returns {void} Updates the supplied output.
     */
    static #appendFaceDirections(output, directions, options, reversed) {
        for (let index = 0; index < directions.length; index++) {
            const local = directions[index]
            const normal = options.deferExport ? local : AffineTransform.transformedDirectionVector(local, options.matrix, options.placementTransformForm)
            if (reversed) {
                output.push(-normal[0], -normal[1], -normal[2])
            } else {
                output.push(normal[0], normal[1], normal[2])
            }
        }
    }

    /**
     * Resolves indexed face nodes in local working coordinates. Apply the inverse face location
     * to registered nodes before export and normal calculation. Even a round trip through the
     * same placement can leave small coordinate residuals.
     *
     * Prefer retained working coordinates, then transferred point data, then scaled sample coordinates.
     * A registered point already has its curve placement. With an identity face placement it can be
     * stored directly. Preserve missing slots when mapping registered and fallback points.
     * @param {{positions: number[][], workingUnitPositions?: (number[]|null)[]}} faceSample Sampled face with source-coordinate nodes.
     * @param {number} positionScale Working units per source length unit.
     * @param {number[][]} computedLocation Face location in working units.
     * @param {StoredTriangulationLocation} storedLocation The same location, prepared.
     * @returns {number[][]} Stored nodes indexed like `faceSample.positions`, with its missing slots left missing.
     * @private
     */
    static #storedWorkingPositions(faceSample, positionScale, computedLocation, storedLocation) {
        const positions = faceSample.positions
        const workingUnitPositions = faceSample.workingUnitPositions
        if (storedLocation.isIdentity) {
            return positions.map((point, index) =>
                WorkingPoint.readForIdentityLocation(point, positionScale, computedLocation, workingUnitPositions?.[index])
            )
        }
        const stored = new Array(positions.length)
        for (let index = 0; index < positions.length; index++) {
            if (!(index in positions)) {
                continue
            }
            const point = positions[index]
            const registered = WorkingPoint.readRegistered(point, positionScale, computedLocation)
            if (registered != null) {
                stored[index] = storedLocation.store(registered)
                continue
            }
            const working = workingUnitPositions?.[index] ?? WorkingPoint.read(point, positionScale)
            if (working != null) {
                stored[index] = storedLocation.place(working)
            } else if (positionScale === 1) {
                stored[index] = storedLocation.place(point)
            } else {
                stored[index] = storedLocation.placeScaled(point, positionScale)
            }
        }
        return stored
    }

    /**
     * Converts a single sRGB channel to linear space and rounds through `Float32Array` to match public output.
     *
     * @param {number} value sRGB channel value.
     * @returns {number} Linear channel value.
     * @private
     */
    static #srgbToLinearChannel(value) {
        const channel = Number(value) || 0
        const linear = channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
        // Math.fround performs the same binary32 round-to-nearest-even as a Float32Array element store.
        return Math.fround(linear)
    }
}

/**
 * Retains the face order established by STEP transfer and shell repair.
 *
 * Shell extraction determines order from healed edge occurrences before meshing.
 * Surface pole counts, sampled triangles and nearby face types cannot establish
 * a different traversal at serialization time.
 *
 * @param {{face: object, sample: object}[]} faceEntries Sampled faces in healed shell order.
 * @returns {{face: object, sample: object}[]} Entries retaining that topological order.
 */
export function orderFaceEntries(faceEntries) {
    return faceEntries.slice()
}
