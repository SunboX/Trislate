/** @import { ImportMesh } from '../api/types.mjs' */
/** @import { ShapePlacement } from '../brep/placement/types.mjs' */
/** @import { StoredFace, StoredTriangulation } from './types.mjs' */
import { PlacementTransform } from '../brep/placement/placement-transform.mjs'
import { AffineTransform } from '../brep/placement/transforms.mjs'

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
