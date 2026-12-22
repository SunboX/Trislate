import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { WorkingPoint } from '../sampler/geometry/working-point.mjs'
import { MeshPlacement } from '../placement/placement-utils.mjs'
import { computeStoredTriangulationNormals } from './triangulation-normals.mjs'
import { isInvertedClosedShell } from './solid-orientation.mjs'
import { StoredTriangulationLocation } from '../placement/triangulation-location.mjs'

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
