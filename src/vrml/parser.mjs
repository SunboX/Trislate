/** @import { VrmlMeshOptions, VrmlNodeValue, VrmlTokenRange, VrmlParserState } from './types.mjs' */
/** @import { VrmlTokens } from './tokens.mjs' */

/** Parses VRML fields and transforms indexed geometry into mesh output. */
class VrmlMeshBuilder {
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
class VrmlSceneContext {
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

/**
 * Parses a range of the token stream and records mesh payloads.
 */
export class VrmlParser {
    static #NODE_TYPES = new Set([
        'Appearance',
        'Color',
        'Coordinate',
        'Coordinate3',
        'Group',
        'IndexedFaceSet',
        'IndexedLineSet',
        'Material',
        'Normal',
        'PointSet',
        'Separator',
        'Shape',
        'Transform'
    ])
    /** @type {VrmlTokenRange} Body of a node without braces. */
    static #EMPTY = { start: 0, end: 0 }
    #tokens
    #state
    #index
    #end

    /**
     * Creates a parser for a whole document or for the body of one of its nodes.
     *
     * @param {VrmlTokens} tokens Token stream of the document.
     * @param {VrmlParserState} state Settings and results shared by all parsers of the document.
     * @param {VrmlTokenRange} [range={start: 0, end: tokens.length}] Tokens to parse.
     */
    constructor(tokens, state, range = { start: 0, end: tokens.length }) {
        this.#tokens = tokens
        this.#state = state
        this.#index = range.start
        this.#end = range.end
    }

    /**
     * Parses all available nodes into a public result object.
     *
     * @returns {object} Public mesh result.
     */
    parse() {
        const context = new VrmlSceneContext()
        while (!this.#isDone()) {
            this.#parseElement(context)
        }

        return this.#createResult()
    }

    /**
     * Parses one node or field in the current context.
     *
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {VrmlNodeValue|null} Parsed context value.
     */
    #parseElement(context) {
        const token = this.#peek()
        if (!token || token === '}' || token === ']') {
            this.#consume()
            return null
        }
        if (token === 'DEF') {
            this.#consume()
            const name = this.#consume()
            const nodeType = this.#consume()
            return this.#parseNode(nodeType, context, name)
        }
        if (token === 'USE') {
            this.#consume()
            const name = this.#consume()
            const definition = this.#state.definitions.get(name)
            if (!definition) {
                throw new SyntaxError(`Unknown VRML USE reference: ${name}`)
            }
            // Re-evaluate the stored node in its instance's inherited transform.
            return this.#parseNode(definition.nodeType, context, null, definition.body)
        }
        if (VrmlParser.#NODE_TYPES.has(token)) {
            return this.#parseNode(this.#consume(), context, null)
        }

        return this.#parseField(this.#consume(), context)
    }

    /**
     * Parses one named VRML node.
     *
     * @param {string} nodeType VRML node type.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @param {?string} definitionName Optional DEF name.
     * @param {VrmlTokenRange|null} [storedBody=null] Body of a previously defined node.
     * @returns {VrmlNodeValue|null} Parsed node value.
     */
    #parseNode(nodeType, context, definitionName, storedBody = null) {
        const body = storedBody ?? this.#readBody()
        let parsedValue = null
        switch (nodeType) {
            case 'Shape':
                parsedValue = this.#parseShape(body, context)
                break
            case 'Appearance':
                parsedValue = this.#parseAppearance(body, context)
                break
            case 'Material':
                parsedValue = { type: 'material', value: VrmlMeshBuilder.parseMaterial(this.#tokens, body) }
                break
            case 'Coordinate':
            case 'Coordinate3':
                parsedValue = { type: 'coordinates', value: VrmlMeshBuilder.parseNumberList(this.#tokens, body, 'point') }
                break
            case 'Color':
                parsedValue = { type: 'colors', value: VrmlMeshBuilder.parseNumberList(this.#tokens, body, 'color') }
                break
            case 'IndexedFaceSet':
                parsedValue = this.#parseIndexedFaceSet(body, context)
                break
            case 'Transform':
                parsedValue = this.#parseTransform(body, context)
                break
            case 'Group':
            case 'Separator':
            case 'IndexedLineSet':
            case 'PointSet':
                parsedValue = this.#parseGroup(body, context)
                break
        }

        if (definitionName && parsedValue) {
            this.#state.definitions.set(definitionName, { nodeType, body })
        }
        return parsedValue
    }

    /**
     * Parses one field that may contain child nodes.
     *
     * @param {string} fieldName Field name.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {VrmlNodeValue|null} Parsed field value.
     */
    #parseField(fieldName, context) {
        if (fieldName === 'children') {
            this.#parseChildren(context)
            return null
        }
        if (
            fieldName === 'material' ||
            fieldName === 'appearance' ||
            fieldName === 'geometry' ||
            fieldName === 'coord' ||
            fieldName === 'color'
        ) {
            return this.#parseElement(context)
        }

        this.#skipFieldValue()
        return null
    }

    /**
     * Parses a children field containing one node or a bracketed node list.
     *
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {void}
     */
    #parseChildren(context) {
        if (this.#peek() === '[') {
            this.#consume()
            while (!this.#isDone() && this.#peek() !== ']') {
                this.#parseElement(context)
            }
            this.#expect(']')
            return
        }

        this.#parseElement(context)
    }

    /**
     * Parses a Shape node body.
     *
     * @param {VrmlTokenRange} body Tokens of the Shape body.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {object} Shape marker value.
     */
    #parseShape(body, context) {
        const parser = this.#createBodyParser(body)
        const shapeContext = context.fork()
        let geometry = null
        while (!parser.#isDone()) {
            const fieldName = parser.#consume()
            if (fieldName === 'geometry') {
                geometry = parser.#readNodeValue()
            } else {
                shapeContext.apply(parser.#parseField(fieldName, shapeContext))
            }
        }

        // Bind appearance after reading both fields so their order in the VRML shape cannot change its color.
        if (geometry) {
            this.#createBodyParser(geometry).#parseElement(shapeContext)
        }

        return { type: 'shape', value: null }
    }

    /**
     * Captures one node-valued field for evaluation after its enclosing fields.
     *
     * @returns {VrmlTokenRange} Tokens of the node, including optional DEF/USE and braces.
     */
    #readNodeValue() {
        const start = this.#index
        const token = this.#consume()
        if (token === 'USE') {
            this.#consume()
        } else {
            if (token === 'DEF') {
                this.#consume()
                this.#consume()
            }
            if (this.#peek() === '{') {
                this.#readBody()
            }
        }
        return { start, end: Math.min(this.#index, this.#end) }
    }

    /**
     * Parses an Appearance node body.
     *
     * @param {VrmlTokenRange} body Tokens of the Appearance body.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {?object} Material value.
     */
    #parseAppearance(body, context) {
        const parser = this.#createBodyParser(body)
        while (!parser.#isDone()) {
            const value = parser.#parseElement(context)
            if (value?.type === 'material') {
                return value
            }
        }

        return null
    }

    /**
     * Parses a Group or Separator node body.
     *
     * @param {VrmlTokenRange} body Tokens of the Group body.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {object} Group marker value.
     */
    #parseGroup(body, context) {
        const parser = this.#createBodyParser(body)
        const localContext = context.fork()
        while (!parser.#isDone()) {
            localContext.apply(parser.#parseElement(localContext))
        }

        return { type: 'group', value: null }
    }

    /**
     * Parses a Transform node body with an accumulated transform matrix.
     *
     * @param {VrmlTokenRange} body Tokens of the Transform body.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {object} Transform marker value.
     */
    #parseTransform(body, context) {
        const transformContext = context.fork(VrmlMeshBuilder.createLocalTransform(this.#tokens, body))
        const parser = this.#createBodyParser(body)
        while (!parser.#isDone()) {
            transformContext.apply(parser.#parseElement(transformContext))
        }

        return { type: 'transform', value: null }
    }

    /**
     * Parses an IndexedFaceSet and appends a mesh to the shared result.
     *
     * @param {VrmlTokenRange} body Tokens of the IndexedFaceSet body.
     * @param {VrmlSceneContext} context Inherited parser context.
     * @returns {VrmlNodeValue|null} Mesh marker value.
     */
    #parseIndexedFaceSet(body, context) {
        const parser = this.#createBodyParser(body)
        const meshContext = context.fork()
        /** @type {ArrayLike<number>} */
        let coordIndex = []
        let ccw = true

        while (!parser.#isDone()) {
            const token = parser.#peek()
            if (token === 'coordIndex') {
                parser.#consume()
                coordIndex = parser.#readNumberList()
            } else if (token === 'ccw') {
                parser.#consume()
                ccw = parser.#readBoolean()
            } else {
                meshContext.apply(parser.#parseElement(meshContext))
            }
        }

        const mesh = VrmlMeshBuilder.buildPayload({
            color: meshContext.color,
            coordinates: meshContext.coordinates,
            coordIndex,
            ccw,
            fileName: this.#state.fileName,
            meshIndex: this.#state.meshes.length,
            scale: this.#state.scale,
            transform: meshContext.transform
        })
        if (!mesh) {
            return null
        }

        this.#state.meshes.push(mesh)
        return { type: 'mesh', value: mesh }
    }

    /**
     * Reads a balanced brace body from the current token position.
     *
     * @returns {VrmlTokenRange} Tokens inside the current node body.
     */
    #readBody() {
        if (this.#peek() !== '{') {
            return VrmlParser.#EMPTY
        }

        const start = this.#index + 1
        const end = this.#tokens.findClosing(this.#index)
        if (end >= this.#end) {
            throw new SyntaxError('Unclosed VRML node body')
        }
        this.#index = end + 1
        return { start, end }
    }

    /**
     * Reads a bracketed or inline number list.
     *
     * @returns {Float64Array} Parsed numeric values.
     */
    #readNumberList() {
        const isBracketed = this.#peek() === '['
        const start = isBracketed ? this.#index + 1 : this.#index
        const end = isBracketed ? this.#tokens.findListEnd(start, this.#end) : this.#tokens.skipNumbers(start, this.#end)
        this.#index = end
        if (isBracketed) {
            this.#expect(']')
        }
        return this.#tokens.readNumbers(start, end)
    }

    /**
     * Reads a VRML boolean token.
     *
     * @returns {boolean} Parsed boolean value.
     */
    #readBoolean() {
        const token = this.#consume()
        return token !== 'FALSE' && token !== 'false'
    }

    /**
     * Skips a scalar, an inline numeric tuple, a bracketed list or a braced node body.
     *
     * @returns {void}
     */
    #skipFieldValue() {
        const token = this.#peek()
        if (token === '[' || token === '{') {
            this.#index = Math.min(this.#tokens.findClosing(this.#index) + 1, this.#end)
            return
        }
        // A vector or axis-angle rotation occupies several tokens. Stop at
        // the next field name so an adjacent children list is parsed normally.
        const end = this.#tokens.skipNumbers(this.#index, this.#end)
        this.#index = Math.max(end, this.#index + 1)
    }

    /**
     * Creates a parser for a node body that shares the current result state.
     *
     * @param {VrmlTokenRange} body Tokens to parse.
     * @returns {VrmlParser} Body parser.
     */
    #createBodyParser(body) {
        return new VrmlParser(this.#tokens, this.#state, body)
    }

    /**
     * Creates the final public result payload.
     *
     * @returns {object} Public mesh result.
     */
    #createResult() {
        return {
            success: this.#state.meshes.length > 0,
            root: {
                name: this.#state.fileName,
                meshes: [],
                children: this.#state.meshes.map((mesh, index) => ({
                    name: mesh.name,
                    meshes: [index],
                    children: []
                }))
            },
            meshes: this.#state.meshes
        }
    }

    /**
     * Returns the current token without consuming it.
     *
     * @returns {?string} Current token.
     */
    #peek() {
        return this.#isDone() ? null : this.#tokens.text(this.#index)
    }

    /**
     * Consumes and returns the current token.
     *
     * @returns {string} Consumed token.
     */
    #consume() {
        const token = this.#peek() ?? ''
        this.#index += 1
        return token
    }

    /**
     * Consumes an expected token.
     *
     * @param {string} expectedToken Expected token value.
     * @returns {void}
     */
    #expect(expectedToken) {
        const token = this.#consume()
        if (token !== expectedToken) {
            throw new SyntaxError(`Expected '${expectedToken}', found '${token}'`)
        }
    }

    /**
     * Reports whether all tokens were consumed.
     *
     * @returns {boolean} `true` when the range is complete.
     */
    #isDone() {
        return this.#index >= this.#end
    }
}
