import { VrmlMeshBuilder, VrmlSceneContext } from './mesh-builder.mjs'

/** @import { VrmlNodeValue, VrmlParserState, VrmlTokenRange } from './types.mjs' */
/** @import { VrmlTokens } from './tokens.mjs' */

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
