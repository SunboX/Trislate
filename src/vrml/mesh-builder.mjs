/** @import { VrmlMeshOptions, VrmlNodeValue, VrmlTokenRange } from './types.mjs' */
/** @import { VrmlTokens } from './tokens.mjs' */

/** Parses VRML fields and transforms indexed geometry into mesh output. */
export class VrmlMeshBuilder {
    /**
     * Parses a material body into a simple diffuse color.
     *
     * @param {VrmlTokens} tokens Token stream.
     * @param {VrmlTokenRange} body Tokens of the Material body.
     * @returns {{diffuseColor: number[]}} Parsed material.
     */
    static parseMaterial(tokens, body) {
        return {
            diffuseColor:
                VrmlMeshBuilder.#readColor(tokens, body, 'diffuseColor') ??
                VrmlMeshBuilder.#readColor(tokens, body, 'emissiveColor') ??
                DEFAULT_MESH_COLOR
        }
    }

    /**
     * Parses the number list of a Coordinate, Coordinate3 or Color node.
     *
     * @param {VrmlTokens} tokens Token stream.
     * @param {VrmlTokenRange} body Tokens of the node body.
     * @param {string} fieldName Name of the field that holds the list.
     * @returns {ArrayLike<number>} Flat values, empty when the field is missing.
     */
    static parseNumberList(tokens, body, fieldName) {
        const field = tokens.findWord(fieldName, body.start, body.end)
        if (field < 0) {
            return []
        }
        const next = field + 1
        const start = next < body.end && tokens.text(next) === '[' ? next + 1 : next
        return tokens.readNumbers(start, tokens.findListEnd(start, body.end))
    }

    /**
     * Builds a mesh payload from one IndexedFaceSet.
     *
     * @param {VrmlMeshOptions} options Mesh geometry and inherited scene values.
     * @returns {import('../api/types.mjs').ImportMesh|null} Mesh payload, or null when it contains no triangles.
     * @throws {SyntaxError} If a coordinate is not finite or an index does not address a point.
     */
    static buildPayload(options) {
        const pointCount = Math.floor(options.coordinates.length / 3)
        if (pointCount === 0 || options.coordIndex.length === 0) {
            return null
        }

        const positionArray = VrmlMeshBuilder.#transformPoints(options.coordinates, pointCount, options.transform, options.scale)
        const indexArray = VrmlMeshBuilder.#triangulateCoordIndex(options.coordIndex, pointCount, options.ccw)
        if (indexArray.length === 0) {
            return null
        }

        return {
            name: `${options.fileName} mesh ${options.meshIndex + 1}`,
            // Convert material channels from sRGB to the linear RGB values returned by the reader.
            color: options.color.map(VrmlMeshBuilder.#srgbToLinear),
            brep_faces: [],
            attributes: {
                position: {
                    array: positionArray
                }
            },
            index: {
                array: indexArray
            }
        }
    }

    /**
     * Creates a local transform matrix from the fields of a Transform node.
     *
     * @param {VrmlTokens} tokens Token stream.
     * @param {VrmlTokenRange} body Tokens of the Transform body.
     * @returns {number[]} Row-major 4x4 transform matrix.
     */
    static createLocalTransform(tokens, body) {
        const fields = tokens.findFields(['translation', 'rotation', 'scale', 'center'], body.start, body.end)
        const translation = VrmlMeshBuilder.#readVector(tokens, fields[0], body.end, 3) ?? [0, 0, 0]
        const rotation = VrmlMeshBuilder.#readVector(tokens, fields[1], body.end, 4) ?? [0, 0, 1, 0]
        const scale = VrmlMeshBuilder.#readVector(tokens, fields[2], body.end, 3) ?? [1, 1, 1]
        const center = VrmlMeshBuilder.#readVector(tokens, fields[3], body.end, 3) ?? [0, 0, 0]

        return VrmlMeshBuilder.multiplyMatrices(
            VrmlMeshBuilder.#translationMatrix(translation),
            VrmlMeshBuilder.multiplyMatrices(
                VrmlMeshBuilder.#translationMatrix(center),
                VrmlMeshBuilder.multiplyMatrices(
                    VrmlMeshBuilder.#rotationMatrix(rotation),
                    VrmlMeshBuilder.multiplyMatrices(
                        VrmlMeshBuilder.#scaleMatrix(scale),
                        VrmlMeshBuilder.#translationMatrix(center.map((value) => -value))
                    )
                )
            )
        )
    }

    /**
     * Multiplies two row-major 4x4 matrices.
     *
     * @param {number[]} left First matrix.
     * @param {number[]} right Second matrix.
     * @returns {number[]} Product matrix.
     */
    static multiplyMatrices(left, right) {
        const result = new Array(16).fill(0)
        for (let row = 0; row < 4; row += 1) {
            for (let column = 0; column < 4; column += 1) {
                for (let cursor = 0; cursor < 4; cursor += 1) {
                    result[row * 4 + column] += left[row * 4 + cursor] * right[cursor * 4 + column]
                }
            }
        }
        return result
    }

    /**
     * Reads a color field of a Material node.
     *
     * @param {VrmlTokens} tokens Token stream.
     * @param {VrmlTokenRange} body Tokens of the Material body.
     * @param {string} fieldName Field name.
     * @returns {number[]|null} Color channels, or null without a complete color.
     */
    static #readColor(tokens, body, fieldName) {
        return VrmlMeshBuilder.#readVector(tokens, tokens.findWord(fieldName, body.start, body.end), body.end, 3)
    }

    /**
     * Reads the numeric vector assigned to a field.
     *
     * @param {VrmlTokens} tokens Token stream.
     * @param {number} field Token index of the field name, or -1 for a missing field.
     * @param {number} end End of the node body.
     * @param {number} count Number of values to read.
     * @returns {number[]|null} Parsed values, or null without a complete vector.
     */
    static #readVector(tokens, field, end, count) {
        return field < 0 ? null : tokens.readVector(field + 1, end, count)
    }

    /**
     * Transforms points into the scene and scales them to the output unit.
     *
     * @param {ArrayLike<number>} coordinates Flat local XYZ coordinates.
     * @param {number} count Number of points to read. Values behind the last complete point are ignored.
     * @param {number[]} matrix Row-major transform matrix from local to scene coordinates.
     * @param {number} scale Output units per scene unit.
     * @returns {number[]} Flat XYZ positions in the output unit.
     * @throws {SyntaxError} If a coordinate is not finite.
     */
    static #transformPoints(coordinates, count, matrix, scale) {
        const [m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23] = matrix
        const positions = []
        for (let index = 0; index < count * 3; index += 3) {
            const x = coordinates[index]
            const y = coordinates[index + 1]
            const z = coordinates[index + 2]
            // The difference of a number and itself is zero only for finite numbers.
            if (x - x !== 0 || y - y !== 0 || z - z !== 0) {
                throw new SyntaxError(INVALID_GEOMETRY)
            }
            positions.push(
                (m00 * x + m01 * y + m02 * z + m03) * scale,
                (m10 * x + m11 * y + m12 * z + m13) * scale,
                (m20 * x + m21 * y + m22 * z + m23) * scale
            )
        }
        return positions
    }

    /**
     * Converts VRML face lists into triangle indices. Every face becomes a fan around its first corner.
     * An index written as -0 addresses the first point and is returned as 0.
     *
     * @param {ArrayLike<number>} coordIndex VRML coordIndex list. A value of -1 ends a face.
     * @param {number} count Number of points the indices may address.
     * @param {boolean} ccw Whether faces use counter-clockwise winding.
     * @returns {number[]} Flat triangle index list.
     * @throws {SyntaxError} If an index does not address a point.
     */
    static #triangulateCoordIndex(coordIndex, count, ccw) {
        const triangles = []
        const { length } = coordIndex
        // Clockwise faces are read backwards from their last corner.
        const step = ccw ? 1 : -1
        let start = 0
        for (let index = 0; index <= length; index += 1) {
            const value = index < length ? coordIndex[index] : -1
            const vertex = value | 0
            if (vertex !== value || vertex < -1 || vertex >= count) {
                throw new SyntaxError(INVALID_GEOMETRY)
            }
            if (vertex !== -1) {
                continue
            }
            const first = ccw ? start : index - 1
            for (let corner = 1; corner + 1 < index - start; corner += 1) {
                const second = first + corner * step
                triangles.push(coordIndex[first] | 0, coordIndex[second] | 0, coordIndex[second + step] | 0)
            }
            start = index + 1
        }
        return triangles
    }

    /**
     * Builds a translation matrix.
     *
     * @param {number[]} values XYZ translation.
     * @returns {number[]} Row-major 4x4 matrix.
     */
    static #translationMatrix(values) {
        return [1, 0, 0, values[0], 0, 1, 0, values[1], 0, 0, 1, values[2], 0, 0, 0, 1]
    }

    /**
     * Builds a scale matrix.
     *
     * @param {number[]} values XYZ scale.
     * @returns {number[]} Row-major 4x4 matrix.
     */
    static #scaleMatrix(values) {
        return [values[0], 0, 0, 0, 0, values[1], 0, 0, 0, 0, values[2], 0, 0, 0, 0, 1]
    }

    /**
     * Builds an axis-angle rotation matrix.
     *
     * @param {number[]} values Axis-angle vector.
     * @returns {number[]} Row-major 4x4 matrix.
     */
    static #rotationMatrix(values) {
        const [axisX, axisY, axisZ, angle] = values
        const length = Math.hypot(axisX, axisY, axisZ)
        if (length === 0 || angle === 0) {
            return IDENTITY_MATRIX
        }

        const x = axisX / length
        const y = axisY / length
        const z = axisZ / length
        const c = Math.cos(angle)
        const s = Math.sin(angle)
        const t = 1 - c

        return [
            t * x * x + c,
            t * x * y - s * z,
            t * x * z + s * y,
            0,
            t * x * y + s * z,
            t * y * y + c,
            t * y * z - s * x,
            0,
            t * x * z - s * y,
            t * y * z + s * x,
            t * z * z + c,
            0,
            0,
            0,
            0,
            1
        ]
    }

    /**
     * Converts one VRML sRGB channel to the public linear RGB representation.
     *
     * @param {number} channel Source sRGB component.
     * @returns {number} Linear component rounded to the stored float precision.
     */
    static #srgbToLinear(channel) {
        const linear = channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
        return Math.fround(linear)
    }
}

const DEFAULT_MESH_COLOR = [0.78, 0.78, 0.78]
const INVALID_GEOMETRY = 'Invalid VRML coordinates or coordIndex'
const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** Owns the inherited material, geometry, and transform of one VRML scene scope. */
export class VrmlSceneContext {
    #colors
    #coordinates
    #material
    #transform

    /**
     * Creates the root scene scope or inherits a parent scope's current values.
     * @param {VrmlSceneContext|null} [parent=null] Parent scene scope.
     * @param {number[]|null} [localTransform=null] Row-major local transform to compose with the parent.
     */
    constructor(parent = null, localTransform = null) {
        this.#colors = parent ? parent.#colors : []
        this.#coordinates = parent ? parent.#coordinates : []
        this.#material = parent ? parent.#material : null
        const base = parent ? parent.#transform : IDENTITY_MATRIX
        this.#transform = localTransform ? VrmlMeshBuilder.multiplyMatrices(base, localTransform) : base
    }

    /**
     * Opens an independent child scope. Inherited lists are shared until a child replaces them.
     * @param {number[]|null} [localTransform=null] Optional local transform to compose.
     * @returns {VrmlSceneContext} Child scene scope.
     */
    fork(localTransform = null) {
        return new VrmlSceneContext(this, localTransform)
    }

    /**
     * Updates this scope from a parsed material, coordinate, or color node.
     * @param {VrmlNodeValue|null} node Parsed node value or an absent node.
     * @returns {void}
     */
    apply(node) {
        switch (node?.type) {
            case 'material':
                this.#material = node.value
                break
            case 'coordinates':
                this.#coordinates = node.value
                break
            case 'colors':
                this.#colors = node.value
                break
        }
    }

    /**
     * Supplies the points referenced by the current IndexedFaceSet.
     * @returns {ArrayLike<number>} Inherited or locally supplied flat XYZ coordinates.
     */
    get coordinates() {
        return this.#coordinates
    }

    /**
     * Resolves the active color in VRML color space before mesh serialization.
     * @returns {number[]} Diffuse color, first vertex color, or the default.
     */
    get color() {
        const colors = this.#colors
        return this.#material?.diffuseColor ?? (colors.length < 3 ? DEFAULT_MESH_COLOR : [colors[0], colors[1], colors[2]])
    }

    /**
     * Supplies the composed transform from local to scene coordinates.
     * @returns {number[]} Row-major affine matrix.
     */
    get transform() {
        return this.#transform
    }
}
