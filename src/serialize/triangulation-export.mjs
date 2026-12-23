import { PlacementTransform, AffineTransform } from '../brep/placement/transforms.mjs'
import { MeshGroupWriter } from '../mesh/serialization/group.mjs'
import { StandaloneCurveSampling } from '../mesh/sampler/face-sampling.mjs'
import { StepPlacements } from '../assembly/semantic-builder/placements.mjs'
import { MeshPlacement } from '../mesh/placement/placement-utils.mjs'
import { StepUnits } from '../assembly/semantic-builder/units.mjs'
import { collectRepresentationItems } from '../brep/topology/index.mjs'
import { LengthUnitUtils } from '../mesh/settings/length-unit-utils.mjs'
import { indexShapeRepresentationLinks } from '../assembly/shape-representations.mjs'

/** @import { ImportMesh } from '../api/types.mjs' */
/** @import { ShapePlacement } from '../brep/placement/types.mjs' */
/** @import { StoredFace, StoredTriangulation } from './types.mjs' */

/**
 * Enumerates the meshes in an unexpanded compound in assembly traversal order.
 * Each solid and free shell owns a mesh. All faces outside shells share one standalone mesh.
 * @param {object[]} meshes Already located child geometry in topological shape traversal order.
 * @returns {object[]} Meshes owned by this compound label.
 */
export function enumerateUnlabelledCompoundMeshes(meshes) {
    const solids = []
    const shells = []
    let standalone = null
    for (const mesh of meshes) {
        if (mesh.sourceShapeKind === 'solid' && !mesh.sourceHasFreeBoundary) {
            solids.push({ ...mesh, name: '' })
        } else if (mesh.sourceShapeKind === 'solid' || mesh.sourceShapeKind === 'shell') {
            shells.push({ ...mesh, name: '' })
        } else {
            standalone ??= { name: '', attributes: { position: { array: [] }, normal: { array: [] } }, index: { array: [] }, brep_faces: [] }
            const firstNode = standalone.attributes.position.array.length / 3
            const firstTriangle = standalone.index.array.length / 3
            for (const value of mesh.attributes.position.array) {
                standalone.attributes.position.array.push(value)
            }
            // A compound may combine an analytic face with an already tessellated
            // face. Each retained direction follows the same concatenation as its node.
            if (mesh.attributes.surfaceNormal && !standalone.attributes.surfaceNormal) {
                standalone.attributes.surfaceNormal = { array: [...standalone.attributes.normal.array] }
            }
            if (standalone.attributes.surfaceNormal) {
                const directions = mesh.attributes.surfaceNormal ?? mesh.attributes.normal
                for (const value of directions.array) {
                    standalone.attributes.surfaceNormal.array.push(value)
                }
            }
            for (const value of mesh.attributes.normal.array) {
                standalone.attributes.normal.array.push(value)
            }
            for (const index of mesh.index.array) {
                standalone.index.array.push(index + firstNode)
            }
            for (const face of mesh.brep_faces) {
                standalone.brep_faces.push({ ...face, first: firstTriangle + face.first, last: firstTriangle + face.last })
            }
        }
    }
    return standalone ? [...solids, ...shells, standalone] : [...solids, ...shells]
}

/**
 * Transforms stored mesh nodes and unit normals using the complete occurrence placement.
 * @param {ImportMesh} mesh Cached mesh and metadata, left unmodified.
 * @param {StoredTriangulation} stored Stored working faces and accumulated location.
 * @param {{matrix: number[][], form: number|null}} parent Additional location in transferred units.
 * @returns {ImportMesh & {sourceTriangulation: StoredTriangulation}} Owned attributes and the retained source for nested occurrences.
 */
export function cloneStoredTriangulation(mesh, stored, parent) {
    const transform = PlacementTransform.multiplyPlacementTransforms(
        { ...parent, form: parent.form ?? PlacementTransform.inferPlacementForm(parent.matrix) },
        stored.form != null ? stored : { ...stored, form: PlacementTransform.inferPlacementForm(stored.matrix) }
    )
    const { matrix, form, homogeneousRotation, uniformScale } = transform
    const positions = new Array(stored.nodeCount === undefined ? mesh.attributes.position.array.length : stored.nodeCount * 3)
    const normals = new Array(stored.nodeCount === undefined ? mesh.attributes.normal.array.length : stored.nodeCount * 3)
    const surfaceNormals = mesh.attributes.surfaceNormal ? new Array(normals.length) : null
    // Preserve signed zeros on identity placements by copying both positions and normals unchanged.
    // Decide once per occurrence so direct copies avoid all general transform checks at each node.
    if (form === 0 && !homogeneousRotation && !surfaceNormals) {
        writeIdentityNodes(stored.faces, positions, normals)
    } else {
        writeLocatedNodes(stored.faces, transform, positions, normals, surfaceNormals)
    }
    return {
        ...mesh,
        sourceTriangulation: { ...stored, matrix, form, ...(homogeneousRotation ? { homogeneousRotation, uniformScale } : {}) },
        attributes: {
            position: { array: positions },
            normal: { array: normals },
            ...(surfaceNormals ? { surfaceNormal: { array: surfaceNormals } } : {})
        },
        index: { array: [...mesh.index.array] },
        ...(mesh.color !== undefined ? { color: Array.isArray(mesh.color) ? [...mesh.color] : mesh.color } : {}),
        brep_faces: mesh.brep_faces.map((face) => ({ ...face, color: Array.isArray(face.color) ? [...face.color] : face.color }))
    }
}

/**
 * Copies nodes at the identity placement without translating positions or normalizing directions again.
 * Face normal export still reverses the direction for reversed faces.
 * @param {StoredFace[]} faces Stored triangulations in mesh order.
 * @param {number[]} positions Destination XYZ components, including all retained unused nodes.
 * @param {number[]} normals Destination directions at the same offsets.
 * @returns {void}
 */
function writeIdentityNodes(faces, positions, normals) {
    for (let faceIndex = 0; faceIndex < faces.length; faceIndex++) {
        const face = faces[faceIndex]
        const reversed = face.reversed
        const localPositions = face.positions
        const localNormals = face.normals
        let offset = face.firstNode * 3
        for (let index = 0; index < localPositions.length; index++) {
            const point = localPositions[index]
            const normal = localNormals[index]
            positions[offset] = point[0]
            positions[offset + 1] = point[1]
            positions[offset + 2] = point[2]
            normals[offset] = reversed ? -normal[0] : normal[0]
            normals[offset + 1] = reversed ? -normal[1] : normal[1]
            normals[offset + 2] = reversed ? -normal[2] : normal[2]
            offset += 3
        }
    }
}

/**
 * Applies the full occurrence transform or exports additional analytic surface normals.
 * @param {StoredFace[]} faces Stored faces.
 * @param {ShapePlacement} transform Final location.
 * @param {number[]} positions Destination XYZ components.
 * @param {number[]} normals Destination triangulation directions.
 * @param {number[]|null} surfaceNormals Optional destination for corresponding analytic directions.
 * @returns {void}
 */
function writeLocatedNodes(faces, transform, positions, normals, surfaceNormals) {
    const { matrix, form, homogeneousRotation, uniformScale } = transform
    const firstRow = matrix[0]
    const secondRow = matrix[1]
    const thirdRow = matrix[2]
    for (const face of faces) {
        for (let index = 0; index < face.positions.length; index += 1) {
            const point = face.positions[index]
            const normal = face.normals[index]
            const offset = (face.firstNode + index) * 3
            if (surfaceNormals) {
                const surface = face.surfaceNormals?.[index] ?? normal
                const direction = AffineTransform.transformedDirectionVector(surface, homogeneousRotation ?? matrix, form)
                const reverse = face.reversed !== Boolean(homogeneousRotation && uniformScale < 0)
                for (let axis = 0; axis < 3; axis++) {
                    surfaceNormals[offset + axis] = reverse ? -direction[axis] : direction[axis]
                }
            }
            if (homogeneousRotation) {
                // Rotate a point before applying the uniform scale and translation.
                // For a direction, normalize the rotated vector before accounting for a negative scale.
                const h = homogeneousRotation
                for (let axis = 0; axis < 3; axis++) {
                    const row = h[axis]
                    positions[offset + axis] = (row[0] * point[0] + row[1] * point[1] + row[2] * point[2]) * uniformScale + matrix[axis][3]
                    normals[offset + axis] = row[0] * normal[0] + row[1] * normal[1] + row[2] * normal[2]
                }
                const x = normals[offset], y = normals[offset + 1], z = normals[offset + 2]
                const magnitude = Math.sqrt(x * x + y * y + z * z)
                const divisor = (uniformScale < 0) !== face.reversed ? -magnitude : magnitude
                normals[offset] = x / divisor
                normals[offset + 1] = y / divisor
                normals[offset + 2] = z / divisor
                continue
            }
            if (form === 0) {
                positions[offset] = point[0]
                positions[offset + 1] = point[1]
                positions[offset + 2] = point[2]
            } else if (form === 2) {
                positions[offset] = point[0] + firstRow[3]
                positions[offset + 1] = point[1] + secondRow[3]
                positions[offset + 2] = point[2] + thirdRow[3]
            } else {
                positions[offset] = firstRow[0] * point[0] + firstRow[1] * point[1] + firstRow[2] * point[2] + firstRow[3]
                positions[offset + 1] = secondRow[0] * point[0] + secondRow[1] * point[1] + secondRow[2] * point[2] + secondRow[3]
                positions[offset + 2] = thirdRow[0] * point[0] + thirdRow[1] * point[1] + thirdRow[2] * point[2] + thirdRow[3]
            }
            let x = normal[0]
            let y = normal[1]
            let z = normal[2]
            if (form !== 0 && form !== 2) {
                x = firstRow[0] * normal[0] + firstRow[1] * normal[1] + firstRow[2] * normal[2]
                y = secondRow[0] * normal[0] + secondRow[1] * normal[1] + secondRow[2] * normal[2]
                z = thirdRow[0] * normal[0] + thirdRow[1] * normal[1] + thirdRow[2] * normal[2]
                const length = Math.sqrt(x * x + y * y + z * z)
                x = length === 0 ? 0 : x / length
                y = length === 0 ? 0 : y / length
                z = length === 0 ? 0 : z / length
            }
            normals[offset] = face.reversed ? -x : x
            normals[offset + 1] = face.reversed ? -y : y
            normals[offset + 2] = face.reversed ? -z : z
        }
    }
}

/**
 * Clones and transforms public mesh payloads without mutating the cached originals.
 *
 * @private
 * @param {object[]} meshes Cached meshes.
 * @param {number[][]} matrix Additional transform applied on top of the cached local placement.
 * @param {{positionScale?: number, linearDeflectionType?: string}} options Output-unit conversion and deflection options.
 * @param {{matrix: number[][], form: number|null}|null} [placementTransform=null] Occurrence transform already in the output coordinate space.
 * @returns {object[]} Cloned mesh payloads.
 */
export function cloneMeshesWithTransform(meshes, matrix, options, placementTransform = null) {
    return (meshes ?? []).map((mesh) => cloneMeshWithTransform(mesh, matrix, options, placementTransform))
}

/**
 * Clones a mesh payload and applies an additional occurrence transform.
 *
 * @private
 * @param {object} mesh Previous mesh payload.
 * @param {number[][]} matrix Additional transform matrix.
 * @param {{positionScale?: number, linearDeflectionType?: string}} options Output-unit conversion and deflection options.
 * @param {{matrix: number[][], form: number|null}|null} [placementTransform=null] Occurrence transform with the retained placement form.
 * @returns {object} Cloned mesh payload.
 */
function cloneMeshWithTransform(mesh, matrix, options, placementTransform = null) {
    const outputMatrix = placementTransform?.matrix ?? scaleMatrixTranslation(matrix, options?.positionScale ?? 1)
    const stored = mesh.sourceTriangulation
    if (stored) {
        // Re-export retained triangulation from its local coordinates to keep
        // the occurrence transform and original vertex allocation order.
        return cloneStoredTriangulation(mesh, stored, placementTransform ?? { matrix: outputMatrix, form: null })
    }

    return {
        ...mesh,
        attributes: {
            position: {
                array: transformAttributeTriplets(mesh.attributes?.position?.array ?? [], outputMatrix, AffineTransform.evaluatedPosition)
            },
            ...(mesh.attributes?.surfaceNormal
                ? { surfaceNormal: { array: transformAttributeTriplets(mesh.attributes.surfaceNormal.array, outputMatrix, AffineTransform.transformedDirectionVector) } }
                : {}),
            ...(mesh.attributes?.normal
                ? {
                      normal: {
                          array: transformAttributeTriplets(mesh.attributes.normal.array ?? [], outputMatrix, AffineTransform.transformedDirectionVector)
                      }
                  }
                : {})
        },
        index: {
            array: [...(mesh.index?.array ?? [])]
        },
        ...(mesh.color !== undefined ? { color: Array.isArray(mesh.color) ? [...mesh.color] : mesh.color } : {}),
        brep_faces: (mesh.brep_faces ?? []).map((face) => ({
            ...face,
            color: Array.isArray(face.color) ? [...face.color] : face.color
        }))
    }
}

/**
 * Converts a document-unit placement matrix into the output unit space used by cached meshes.
 *
 * @private
 * @param {number[][]} matrix Placement matrix expressed in semantic document units.
 * @param {number} positionScale Conversion factor from document units to emitted mesh units.
 * @returns {number[][]} Matrix whose translation matches the emitted mesh coordinates.
 */
function scaleMatrixTranslation(matrix, positionScale) {
    if (positionScale === 1) {
        return matrix
    }

    const scaledMatrix = matrix.map((row) => row.slice())
    scaledMatrix[0][3] *= positionScale
    scaledMatrix[1][3] *= positionScale
    scaledMatrix[2][3] *= positionScale
    return scaledMatrix
}

/**
 * Applies a 3D transform to a flat XYZ attribute array.
 *
 * @private
 * @param {number[]} values Flat triplet array.
 * @param {number[][]} matrix Transform matrix.
 * @param {(triplet: number[], matrix: number[][]) => number[]} transform Triplet transform function.
 * @returns {number[]} Transformed flat triplet array.
 */
function transformAttributeTriplets(values, matrix, transform) {
    const transformed = []
    for (let index = 0; index < values.length; index += 3) {
        const triplet = transform([values[index], values[index + 1], values[index + 2]], matrix)
        transformed.push(triplet[0], triplet[1], triplet[2])
    }
    return transformed
}

/** Collects standalone line geometry in the result hierarchy. */
export class StandaloneLineWriter {
    /**
     * Samples curves explicitly included in STEP geometric sets or wireframe models and places each shared part occurrence.
     * A geometric set can contain edges or wires that belong to no face.
     * Export these as line primitives alongside the triangle meshes.
     * @param {object} step Linked STEP document.
     * @param {object} document Semantic product and occurrence hierarchy.
     * @param {object} parameters Normalized meshing parameters and output unit.
     * @param {Map<number, object[]>} [meshLookup] Transferred surfaces and the representations that own them.
     * @returns {object[]} Indexed line segments in final model coordinates and output units.
     */
    static collect(step, document, parameters, meshLookup = new Map()) {
        const transformationAxes = new Set()
        let hasLineOwners = false
        // Map#forEach keeps exchange order without allocating an iterator result per entity.
        step.entities.forEach((entity) => {
            if (StandaloneLineWriter.#canOwnStandaloneLines(entity)) {
                hasLineOwners = true
            } else if (entity.name === 'ITEM_DEFINED_TRANSFORMATION') {
                transformationAxes.add(entity.linkedArgs?.[2])
                transformationAxes.add(entity.linkedArgs?.[3])
            }
        })
        if (!hasLineOwners) {
            return []
        }

        const links = indexShapeRepresentationLinks(step)
        const documentScale = LengthUnitUtils.transferUnitScale(document.units.length, parameters.linearUnit)
        const sampled = new Map()
        const lines = []
        const active = new Set()

        /**
         * Traverses occurrence paths separately so shared definitions may appear at several locations.
         * @param {object} node Input node supplying `reference`, placement.
         * @param {number[][]} parentMatrix Parent matrix used by the operation.
         * @param {boolean} isRoot Whether to root.
         * @returns {void}
         */
        function visit(node, parentMatrix, isRoot) {
            const definition = node.reference ?? node
            if (active.has(definition)) {
                return
            }
            active.add(definition)
            const placement = node.placement?.transform?.matrix
            const matrix = placement ? AffineTransform.multiplyMatrix4(parentMatrix, MeshPlacement.scaleAffineTranslation(placement, documentScale)) : parentMatrix
            const representation = definition.representation
            const transfer = definition.shapeTransferLinks ?? links
            const cacheKey = definition.shapeTransferLinks ?? representation
            if (representation && !sampled.has(cacheKey)) {
                const items = collectRepresentationItems(representation, transfer, new Set(), step)
                sampled.set(cacheKey, StandaloneLineWriter.#sampleRepresentationLines(items, step, document, parameters, transformationAxes))
            }
            const localLines = sampled.get(cacheKey) ?? []
            const shadedOwners = localLines.length ? StandaloneLineWriter.#getSolidRepresentationOwners(definition, meshLookup.get(definition.id) ?? []) : null
            for (const line of localLines) {
                // A child already inherits its placement from the assembly occurrence.
                // Only an independent root needs its standalone representation frame.
                const located = isRoot ? AffineTransform.multiplyMatrix4(matrix, line.frame) : matrix
                const positions = []
                for (const point of line.points) {
                    positions.push(...AffineTransform.point(point, located))
                }
                lines.push({
                    name: line.name,
                    ...(shadedOwners && !shadedOwners.has(line.representationId) ? { auxiliary: true } : {}),
                    attributes: { position: { array: positions } },
                    index: { array: [...line.indices] },
                    ...(line.color ? { color: [...line.color] } : {})
                })
            }
            for (const child of definition.children) {
                visit(child, matrix, false)
            }
            active.delete(definition)
        }
        for (const root of document.roots) {
            visit(root, AffineTransform.identity(), true)
        }
        return lines
    }

    /**
     * A product can link an auxiliary curve representation to its solid. A shaded
     * view uses the directly assigned representations and any related representation
     * that contributes triangles. Preserve independently assigned and mixed-mode
     * geometry, including all wires when the product supplies no solid mesh.
     * @param {object} definition Product definition owning this occurrence.
     * @param {object[]} meshes Meshes transferred for the definition.
     * @returns {Set<number>|null} Owners participating in the solid display, or null for a wire/surface product.
     */
    static #getSolidRepresentationOwners(definition, meshes) {
        const surfaces = meshes.filter((mesh) => mesh.index?.array?.length)
        if (!surfaces.some((mesh) => mesh.sourceShapeKind === 'solid')) {
            return null
        }
        const owners = new Set(definition.shapeDefinitionRepresentations.map((representation) => representation.id))
        owners.add(definition.representation.id)
        for (const mesh of surfaces) {
            owners.add(mesh.sourceRepresentationId)
        }
        return owners
    }

    /**
     * Resolves curve ownership only through the set membership aggregate. Traversing arbitrary
     * references here would publish supporting geometry of faces, including untrimmed basis curves.
     * @param {object[]} items Representation items and the ids of their owning representations.
     * @param {object} step Linked STEP document.
     * @param {object} document Semantic styles and fallback units.
     * @param {object} parameters Normalized meshing parameters.
     * @param {Set<object>} transformationAxes Axis placements used to position occurrences.
     * @returns {object[]} Local line geometry reusable for each occurrence.
     */
    static #sampleRepresentationLines(items, step, document, parameters, transformationAxes) {
        const result = []
        const seenByOwner = new Map()
        for (const { item, representationId } of items) {
            if (!StandaloneLineWriter.#canOwnStandaloneLines(item) || !Array.isArray(item.linkedArgs?.[1])) {
                continue
            }
            const owner = step.entities.get(representationId)
            const lengthUnit = StepUnits.resolveRepresentationLength(owner, step.entities) ?? document.units.length
            const scale = LengthUnitUtils.transferUnitScale(lengthUnit, parameters.linearUnit)
            const settings = {
                ...parameters,
                lengthUnitScale: scale,
                angleUnitScale: StepUnits.resolveRepresentationPlaneAngleScale(owner, step.entities),
                linearDeflection:
                    parameters.linearDeflectionType === 'absolute_value' ? parameters.linearDeflection / scale : parameters.linearDeflection
            }
            const frame = StandaloneLineWriter.#resolveStandaloneFrame(owner, scale, transformationAxes)
            const setColor = document.styles.get(item.id)?.color ?? document.styles.get(representationId)?.color
            const seen = seenByOwner.get(owner) ?? new Set()
            seenByOwner.set(owner, seen)
            for (const { curve, occurrence, container } of StandaloneLineWriter.#standaloneMembers(item)) {
                if (seen.has(curve)) {
                    continue
                }
                seen.add(curve)
                const points = []
                const indices = []
                const chains = item.name === 'EDGE_BASED_WIREFRAME_MODEL'
                    ? StandaloneCurveSampling.sampleEdge(curve, occurrence.name !== 'ORIENTED_EDGE' || occurrence.linkedArgs[4] !== '.F.', settings)
                    : StandaloneCurveSampling.sampleCurve(curve, settings)
                for (const chain of chains) {
                    if (chain.length < 2) {
                        continue
                    }
                    const first = points.length
                    for (const point of chain) {
                        points.push(point.map((value) => value * scale))
                    }
                    for (let i = first + 1; i < points.length; i++) {
                        indices.push(i - 1, i)
                    }
                }
                if (!indices.length) {
                    continue
                }
                const label =
                    curve.type === 'complex_entity'
                        ? curve.linkedArgs?.find((part) => part.name === 'REPRESENTATION_ITEM')?.linkedArgs?.[0]
                        : curve.linkedArgs?.[0]
                result.push({
                    name: typeof label === 'string' ? label : '',
                    representationId,
                    points,
                    indices,
                    frame,
                    color: MeshGroupWriter.toLinearColor(
                        document.styles.get(occurrence.id)?.color ?? document.styles.get(curve.id)?.color ??
                        document.styles.get(container.id)?.color ?? setColor
                    )
                })
            }
        }
        return result
    }

    /**
     * Identifies representation items that transfer independent finite wires or edges.
     * @param {object} entity Input entity supplying name.
     * @returns {boolean} Whether the input meets the own standalone lines condition.
     */
    static #canOwnStandaloneLines(entity) {
        return entity?.name === 'GEOMETRIC_SET' || entity?.name === 'GEOMETRIC_CURVE_SET' || entity?.name === 'EDGE_BASED_WIREFRAME_MODEL'
    }

    /**
     * Yields explicitly owned members. A connected edge set owns topological edges, each
     * with its own vertex limits, even when several edges reuse one supporting curve.
     * @param {object} item Geometric set or edge-based wireframe model.
     * @yields {{curve: object, occurrence: object, container: object}} Geometric member or topological edge and its styled owners.
     */
    static *#standaloneMembers(item) {
        if (item.name !== 'EDGE_BASED_WIREFRAME_MODEL') {
            for (const curve of item.linkedArgs[1]) {
                if (curve) {
                    yield { curve, occurrence: curve, container: item }
                }
            }
            return
        }
        for (const container of item.linkedArgs[1]) {
            if (container?.name !== 'CONNECTED_EDGE_SET' || !Array.isArray(container.linkedArgs?.[1])) {
                continue
            }
            for (const occurrence of container.linkedArgs[1]) {
                const curve = occurrence?.name === 'ORIENTED_EDGE' ? occurrence.linkedArgs?.[3] : occurrence
                if (curve?.name === 'EDGE_CURVE') {
                    yield { curve, occurrence, container }
                }
            }
        }
    }

    /**
     * Selects the root representation frame. Exclude frames used by an item-defined transformation
     * because the assembly already applies them. The last remaining nonidentity frame places this
     * shape in the representation's length unit.
     * @param {object} representation Owning STEP representation.
     * @param {number} scale Output units per representation unit.
     * @param {Set<object>} transformationAxes Frames already used by assembly transformations.
     * @returns {number[][]} Local-to-product matrix in output units.
     */
    static #resolveStandaloneFrame(representation, scale, transformationAxes) {
        let matrix = AffineTransform.identity()
        if (representation.directShapeTransfer) {
            return matrix
        }
        for (const item of representation.linkedArgs[1]) {
            if (item?.name !== 'AXIS2_PLACEMENT_3D' || transformationAxes.has(item)) {
                continue
            }
            const frame = MeshPlacement.scaleAffineTranslation(StepPlacements.resolveAxisPlacement(item, null).matrix, scale)
            if (!MeshPlacement.isIdentity(frame)) {
                matrix = frame
            }
        }
        return matrix
    }
}
