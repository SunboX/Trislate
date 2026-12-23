/** @import { BrepDocument, BrepShape, BrepReference } from './types.mjs' */

/**
 * Composes two row-major affine placements with implicit final row [0, 0, 0, 1].
 * @param {number[]} left Parent placement.
 * @param {number[]} right Placement in the parent frame.
 * @returns {number[]} New 3×4 placement applying right before left.
 */
export function multiplyLocations(left, right) {
    const product = []
    for (let row = 0; row < 12; row += 4) {
        for (let col = 0; col < 4; col++) {
            const value = left[row] * right[col] + left[row + 1] * right[col + 4] + left[row + 2] * right[col + 8]
            product.push(col === 3 ? value + left[row + 3] : value)
        }
    }
    return product
}

/**
 * Validates the similarity constraint on a stored placement. The three basis rows
 * must be orthogonal and have one common nonzero length, even for reflections.
 * @param {number[]} matrix Flat row-major 3×4 placement.
 * @returns {void}
 * @throws {SyntaxError} For non-finite, singular, sheared or nonuniform placements.
 */
export function validateLocation(matrix) {
    const scale = Math.hypot(matrix[0], matrix[1], matrix[2])
    if (!matrix.every(Number.isFinite) || !(scale > 0) || !Number.isFinite(scale)) {
        throw new SyntaxError('Invalid BREP placement')
    }
    // Normalize before testing the Gram matrix to avoid squaring extreme scales.
    // Allow roundoff from decimal storage of the rotation components.
    const normalized = matrix.map((value) => value / scale)
    for (let row = 0; row < 12; row += 4) {
        for (let col = row; col < 12; col += 4) {
            const dot =
                normalized[row] * normalized[col] + normalized[row + 1] * normalized[col + 1] + normalized[row + 2] * normalized[col + 2]
            if (!(Math.abs(dot - Number(row === col)) <= Math.sqrt(Number.EPSILON))) {
                throw new SyntaxError('Inconsistent BREP placement axes')
            }
        }
    }
}

/**
 * Inverts a validated similarity using the transpose of its orthogonal factor.
 * @param {number[]} matrix Flat 3×4 similarity.
 * @returns {number[]} Inverse including translation in the inverse frame.
 */
function inverseLocation(matrix) {
    const scale = Math.hypot(matrix[0], matrix[1], matrix[2])
    const inverse = []
    for (let col = 0; col < 3; col++) {
        const x = matrix[col] / scale / scale
        const y = matrix[col + 4] / scale / scale
        const z = matrix[col + 8] / scale / scale
        inverse.push(x, y, z, -(x * matrix[3] + y * matrix[7] + z * matrix[11]))
    }
    return inverse
}

/**
 * Accumulates a signed integer power by squaring. A zero power leaves the
 * previous location unchanged. Neither input is modified.
 * @param {number[]} parent Accumulated placement in file order.
 * @param {number[]} matrix Previously defined placement.
 * @param {number} exponent Signed integer exponent from a compound location record.
 * @returns {number[]} Requested power applied after the previously accumulated placement.
 */
function prependLocationPower(parent, matrix, exponent) {
    let factor = exponent < 0 ? inverseLocation(matrix) : matrix
    let result = parent
    for (let remaining = Math.abs(exponent); remaining > 0; remaining = Math.floor(remaining / 2)) {
        if (remaining % 2 === 1) {
            result = multiplyLocations(factor, result)
        }
        if (remaining > 1) {
            factor = multiplyLocations(factor, factor)
        }
    }
    return result
}

/**
 * Decodes the numbered geometry tables and shared topology in an ASCII BREP exchange file.
 * @param {string} text Complete decoded document, including the topology version line.
 * @returns {BrepDocument} Local geometry and references, without expanding repeated placements.
 * @throws {SyntaxError} For unsupported geometry, malformed data or inconsistent references.
 */
export function parseBrep(text) {
    return new BrepParser(text).read()
}

/** Reads one document in serialization order without materializing a second copy of its token stream. */
class BrepParser {
    #text
    #tokens = /\S+/g
    #version
    #locations = [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]]
    #pcurves = [[]]
    #curves = [[]]
    #surfaces = [[]]
    #polygonCount = 0
    #polygonNodes = [0]
    #triangulationNodes = [0]
    #shapeCount = 0

    /**
     * Positions the first field after the optional drawable label and format version.
     * @param {string} text Complete decoded input.
     * @throws {SyntaxError} For an absent or unsupported topology header.
     */
    constructor(text) {
        const header = /^\s*(?:DBRep_DrawableShape\s+)?CASCADE Topology V([123])(?:,[^\r\n]*)?[\r\n]/.exec(text)
        if (!header) {
            throw new SyntaxError('Expected an ASCII BREP topology header')
        }
        this.#text = text
        this.#version = Number(header[1])
        this.#tokens.lastIndex = header[0].length
    }

    /**
     * Resolves references only to previously decoded records. Shape IDs run backwards
     * so that a child always has a larger ID than the containing shape.
     * @returns {BrepDocument} One-based definition tables with the root occurrence.
     * @throws {SyntaxError} For invalid records, unsupported sections or trailing data.
     */
    read() {
        this.#readLocations()
        this.#readCurves('Curve2ds', 2, this.#pcurves)
        this.#readCurves('Curves', 3, this.#curves)
        this.#readPolygons()
        this.#readSurfaces()
        this.#readTriangulations()
        this.#shapeCount = this.#section('TShapes')
        const shapes = []
        for (let id = this.#shapeCount; id > 0; id--) {
            shapes[id] = this.#shape(id)
        }
        const root = this.#reference(this.#token(), 0)
        if (this.#tokens.test(this.#text)) {
            throw new SyntaxError('Unexpected data after the BREP root')
        }
        return {
            locations: this.#locations,
            pcurves: this.#pcurves,
            curves: this.#curves,
            surfaces: this.#surfaces,
            shapes,
            root
        }
    }

    /**
     * Consumes one whitespace-delimited value, independent of wrapping and line endings.
     * @returns {string} Next token.
     * @throws {SyntaxError} At premature end of input.
     */
    #token() {
        const match = this.#tokens.exec(this.#text)
        if (!match) {
            throw new SyntaxError('Truncated BREP data')
        }
        return match[0]
    }

    /**
     * Reads a decimal field without accepting JavaScript-specific hex literals or infinities.
     * @param {number} [minimum=-Infinity] Inclusive lower bound, zero for tolerances and deflections.
     * @returns {number} Finite scalar.
     */
    #real(minimum = -Infinity) {
        const word = this.#token()
        const value = Number(word)
        if (!Number.isFinite(value) || value < minimum || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(word)) {
            throw new SyntaxError('Invalid BREP real number')
        }
        return value
    }

    /**
     * Reads a bounded integer, including counts, flags and table references.
     * @param {number} [min=0] Minimum allowed value.
     * @param {number} [max=2147483647] Maximum allowed value.
     * @returns {number} Integer in the requested interval.
     */
    #integer(min = 0, max = 2147483647) {
        const word = this.#token()
        const value = Number(word)
        if (!/^[+-]?\d+$/.test(word) || value < min || value > max) {
            throw new SyntaxError('Invalid BREP integer or table reference')
        }
        return value
    }

    /**
     * Reads a table header. Even the shortest record requires a token and a separator.
     * @param {string} label Expected section keyword.
     * @returns {number} Record count bounded by remaining input length.
     */
    #section(label) {
        if (this.#token() !== label) {
            throw new SyntaxError(`Expected BREP ${label} section`)
        }
        return this.#integer(0, Math.floor((this.#text.length - this.#tokens.lastIndex) / 2))
    }

    /**
     * Consumes numeric components without preallocating from an untrusted count.
     * @param {number} count Component count.
     * @param {number[]|null} [target=null] Append to this record or discard validated auxiliary values.
     * @returns {void}
     */
    #values(count, target = null) {
        for (let i = 0; i < count; i++) {
            const component = this.#real()
            if (target) {
                target.push(component)
            }
        }
    }

    /**
     * Reads a placement index including the reserved identity.
     * @returns {number} Valid location relative to the already decoded table.
     */
    #location() {
        return this.#integer(0, this.#locations.length - 1)
    }

    /**
     * Decodes direct matrices and signed integer powers of previous locations.
     * Compound terms act on points in the order they appear in the record.
     * @returns {void}
     */
    #readLocations() {
        const count = this.#section('Locations')
        for (let i = 0; i < count; i++) {
            let matrix
            if (this.#integer(1, 2) === 1) {
                matrix = []
                this.#values(12, matrix)
            } else {
                matrix = this.#locations[0]
                for (let index = this.#location(); index !== 0; index = this.#location()) {
                    matrix = prependLocationPower(matrix, this.#locations[index], this.#integer(-2147483648))
                }
            }
            validateLocation(matrix)
            this.#locations.push(matrix)
        }
    }

    /**
     * Reads a table of lines, conics and polynomial curves. Each conic stores its
     * center, basis and one or two scalar dimensions in that order.
     * @param {'Curve2ds'|'Curves'} label Expected table name.
     * @param {2|3} dimension Number of coordinates per point.
     * @param {number[][]} table Destination table, initialized with the zero sentinel.
     * @returns {void}
     */
    #readCurves(label, dimension, table) {
        const count = this.#section(label)
        for (let i = 0; i < count; i++) {
            const kind = this.#integer(1, 7)
            const record = [kind]
            if (kind === 1) {
                this.#values(2 * dimension, record)
            } else if (kind <= 5) {
                const parameters = kind === 3 || kind === 5 ? 2 : 1
                this.#values(dimension * (dimension + 1) + parameters, record)
            } else {
                const weighted = this.#integer(0, 1)
                record.push(weighted)
                if (kind === 7) {
                    record.push(this.#integer(0, 1))
                }
                const degree = this.#integer(1, 25)
                record.push(degree)
                let poles = degree + 1
                let knots = 0
                if (kind === 7) {
                    poles = this.#integer(2)
                    knots = this.#integer(2)
                    record.push(poles, knots)
                }
                this.#values(poles * (dimension + weighted), record)
                for (let k = 0; k < knots; k++) {
                    record.push(this.#real(), this.#integer(1, degree + 1))
                }
            }
            table.push(record)
        }
    }

    /**
     * Reads plane, cylinder, cone, sphere and torus frames, each followed by its dimensions.
     * @returns {void}
     */
    #readSurfaces() {
        const count = this.#section('Surfaces')
        const parameters = [0, 0, 1, 2, 1, 2]
        for (let i = 0; i < count; i++) {
            const kind = this.#integer(1, 5)
            const record = [kind]
            this.#values(12 + parameters[kind], record)
            this.#surfaces.push(record)
        }
    }

    /**
     * Validates cached polylines. Keep only the maximum node ID for checking
     * references to triangulations, which appear later in the file.
     * @returns {void}
     */
    #readPolygons() {
        this.#polygonCount = this.#section('Polygon3D')
        for (let i = 0; i < this.#polygonCount; i++) {
            const nodes = this.#integer(2)
            const parameters = this.#integer(0, 1)
            this.#real(0)
            this.#values(nodes * (3 + parameters))
        }
        const count = this.#section('PolygonOnTriangulations')
        for (let i = 0; i < count; i++) {
            const nodes = this.#integer(2)
            let maximum = 0
            for (let j = 0; j < nodes; j++) {
                maximum = Math.max(maximum, this.#integer(1))
            }
            this.#polygonNodes.push(maximum)
            if (this.#token() !== 'p') {
                throw new SyntaxError('Missing BREP polygon parameters')
            }
            this.#real(0)
            this.#values(nodes * this.#integer(0, 1))
        }
    }

    /**
     * Validates cached tessellation indices and consumes optional UV and normal
     * data. Transfer rebuilds the mesh from the supporting surface and limits.
     * @returns {void}
     */
    #readTriangulations() {
        const count = this.#section('Triangulations')
        for (let i = 0; i < count; i++) {
            const nodes = this.#integer(3)
            const triangles = this.#integer(1)
            const uv = this.#integer(0, 1)
            const normals = this.#version === 3 ? this.#integer(0, 1) : 0
            this.#real(0)
            this.#values(nodes * (3 + uv * 2))
            for (let j = 0; j < triangles * 3; j++) {
                this.#integer(1, nodes)
            }
            this.#values(nodes * normals * 3)
            this.#triangulationNodes.push(nodes)
        }
    }

    /**
     * Reads one oriented occurrence. The strict definition order forbids
     * self-references and cycles while allowing shared subassemblies.
     * @param {string} word Signed shape ID or internal/external use.
     * @param {number} parent Parent ID, or zero for the final model use.
     * @returns {BrepReference} Valid occurrence with its local placement.
     */
    #reference(word, parent) {
        const id = Number(word.slice(1))
        if (!/^[+ie-]\d+$/.test(word) || id <= parent || id > this.#shapeCount) {
            throw new SyntaxError('Invalid or cyclic BREP shape reference')
        }
        return { id, orientation: word[0], location: this.#location() }
    }

    /**
     * Reads one definition, preserving the order and sense of all child uses.
     * @param {number} id One-based ID assigned in reverse file order.
     * @returns {BrepShape} Definition in its local frame.
     */
    #shape(id) {
        const type = this.#token()
        const shape = { type, children: [], closed: false }
        if (type === 'Ve') {
            this.#vertex(shape)
        } else if (type === 'Ed') {
            this.#edge(shape)
        } else if (type === 'Fa') {
            this.#integer(0, 1)
            shape.tolerance = this.#real(0)
            shape.surface = this.#integer(1, this.#surfaces.length - 1)
            shape.location = this.#location()
        } else if (!['Wi', 'Sh', 'So', 'CS', 'Co'].includes(type)) {
            throw new SyntaxError('Unknown BREP shape kind')
        }
        let flags = this.#token()
        if (type === 'Fa' && flags === '2') {
            this.#integer(1, this.#triangulationNodes.length - 1)
            flags = this.#token()
        }
        if (!/^[01]{7}$/.test(flags)) {
            throw new SyntaxError('Invalid BREP shape flags')
        }
        shape.closed = flags[4] === '1'
        for (let word = this.#token(); word !== '*'; word = this.#token()) {
            shape.children.push(this.#reference(word, id))
        }
        return shape
    }

    /**
     * Records the explicit vertex point and checks its optional parameter
     * associations with spatial curves, curves on surfaces and surfaces.
     * @param {BrepShape} shape Vertex definition to populate.
     * @returns {void}
     */
    #vertex(shape) {
        shape.tolerance = this.#real(0)
        shape.point = [this.#real(), this.#real(), this.#real()]
        while (true) {
            const u = this.#real()
            const kind = this.#integer(0, 3)
            if (kind === 0) {
                if (u !== 0) {
                    throw new SyntaxError('Invalid BREP vertex terminator')
                }
                return
            }
            if (kind === 1) {
                this.#integer(1, this.#curves.length - 1)
            } else {
                if (kind === 2) {
                    this.#integer(1, this.#pcurves.length - 1)
                } else {
                    this.#real()
                }
                this.#integer(1, this.#surfaces.length - 1)
            }
            this.#location()
        }
    }

    /**
     * Reads the continuity class at a surface junction.
     * @returns {void}
     */
    #continuity() {
        if (!/^(?:C[0-3N]|G[12])$/.test(this.#token())) {
            throw new SyntaxError('Invalid BREP continuity')
        }
    }

    /**
     * Reads spatial and parametric representations and checks their table references.
     * @param {BrepShape} shape Edge definition to populate.
     * @returns {void}
     */
    #edge(shape) {
        shape.tolerance = this.#real(0)
        this.#integer(0, 1)
        this.#integer(0, 1)
        shape.degenerate = this.#integer(0, 1) === 1
        for (let kind = this.#integer(0, 7); kind !== 0; kind = this.#integer(0, 7)) {
            if (kind === 1) {
                if (shape.curve !== undefined) {
                    throw new SyntaxError('Multiple BREP spatial curves on one edge')
                }
                shape.curve = this.#integer(1, this.#curves.length - 1)
                shape.location = this.#location()
                shape.first = this.#real()
                shape.last = this.#real()
                if (shape.last < shape.first) {
                    throw new SyntaxError('Reversed BREP parameter interval')
                }
            } else if (kind === 2 || kind === 3) {
                const curve = this.#integer(1, this.#pcurves.length - 1)
                const other = kind === 3 ? this.#integer(1, this.#pcurves.length - 1) : undefined
                if (kind === 3) {
                    this.#continuity()
                }
                const surface = this.#integer(1, this.#surfaces.length - 1)
                const location = this.#location()
                const first = this.#real()
                const last = this.#real()
                if (last < first) {
                    throw new SyntaxError('Reversed BREP pcurve parameter interval')
                }
                shape.pcurves ??= []
                shape.pcurves.push({ curve, other, surface, location, first, last })
                if (this.#version >= 2) {
                    this.#values(4)
                }
            } else if (kind === 4) {
                this.#continuity()
                for (let i = 0; i < 2; i++) {
                    this.#integer(1, this.#surfaces.length - 1)
                    this.#location()
                }
            } else if (kind === 5) {
                this.#integer(1, this.#polygonCount)
                this.#location()
            } else {
                const first = this.#integer(1, this.#polygonNodes.length - 1)
                const second = kind === 7 ? this.#integer(1, this.#polygonNodes.length - 1) : first
                const triangulation = this.#integer(1, this.#triangulationNodes.length - 1)
                if (Math.max(this.#polygonNodes[first], this.#polygonNodes[second]) > this.#triangulationNodes[triangulation]) {
                    throw new SyntaxError('Invalid BREP polygon node index')
                }
                this.#location()
            }
        }
    }
}
