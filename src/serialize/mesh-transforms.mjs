import { AffineTransform } from '../brep/placement/transforms.mjs'
import { cloneStoredTriangulation } from './triangulation-export.mjs'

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
