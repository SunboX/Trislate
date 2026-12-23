import { AffineTransform } from '../brep/placement/transforms.mjs'
import { Vector3 } from '../brep/placement/vector3-utils.mjs'
import { MeshGroupWriter } from '../mesh/serialization/group.mjs'
import { LengthUnitUtils, readStepMeshingParameters, StepMeshingParameterError } from '../mesh/settings/length-unit-utils.mjs'
import { SolidModel, decodeExchangeText } from '../brep/exchange/reader.mjs'

/** @import { IgesDocument, IgesEntity } from './types.mjs' */
/** @import { StepEntity } from '../step/types.mjs' */
/** @import { SolidModel } from '../brep/exchange/reader.mjs' */

/**
 * Reads one required real value without coercing Hollerith text or omitted fields to a number.
 * @param {IgesEntity} entity Directory entry with its parameter data.
 * @param {number} index Parameter offset, with the entity type at zero.
 * @returns {number} Finite parameter value.
 * @throws {SyntaxError} If the parameter is absent or not numeric.
 */
function numberAt(entity, index) {
    const value = entity.params[index]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SyntaxError('Expected numeric IGES parameter')
    }
    return value
}

/**
 * Reads a list size or a zero-based upper bound. The record must contain enough data
 * for each item before the caller can allocate any arrays proportional to its size.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Position of the count.
 * @param {number} [stride=1] Minimum number of fields per item.
 * @returns {number} Nonnegative integer bounded by the parameter record.
 */
function countAt(entity, index, stride = 1) {
    const count = numberAt(entity, index)
    if (!Number.isInteger(count) || count < 0 || count * stride > entity.params.length - index - 1) {
        throw new SyntaxError('Invalid IGES list length')
    }
    return count
}

/**
 * Reads the orientation flags on edge, face and shell uses.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Offset of the flag.
 * @returns {boolean} True for the forward sense.
 */
function flagAt(entity, index) {
    const value = numberAt(entity, index)
    if (value !== 0 && value !== 1) {
        throw new SyntaxError('Invalid IGES flag')
    }
    return value === 1
}

/**
 * Reads three consecutive coordinates or direction cosines.
 * @param {IgesEntity} entity Source entity.
 * @param {number} index Offset of the X component.
 * @param {number[]} [defaults] Optional component defaults for primitive placements.
 * @returns {number[]} XYZ triplet in the entity's local frame.
 */
function xyzAt(entity, index, defaults) {
    return [0, 1, 2].map((axis) => (defaults && entity.params[index + axis] == null ? defaults[axis] : numberAt(entity, index + axis)))
}

/** Resolves directory pointers, placements and display attributes for a single solid. */
class SolidDirectory {
    #entities
    #scale
    #placement
    #transforms = new Map([[0, AffineTransform.identity()]])

    /**
     * @param {IgesDocument} document Parsed global fields and directory entries.
     * @param {IgesEntity} root Solid or primitive that owns this occurrence.
     * @param {string} unit Requested length unit for output positions.
     */
    constructor(document, root, unit) {
        this.#entities = document.entities
        this.#scale = document.scale / LengthUnitUtils.scaleInMillimeters(unit)
        this.#placement = this.#matrix(root.transform)
    }

    /**
     * @param {number|string|null} pointer Odd directory entry number from a parameter.
     * @param {number} [type] Required entity type for a constrained pointer.
     * @returns {IgesEntity} Referenced entry, including parameter values.
     * @throws {SyntaxError} If the pointer is dangling or has an incompatible type.
     */
    entry(pointer, type) {
        const entity = typeof pointer === 'number' ? this.#entities.get(pointer) : null
        if (!entity || (type !== undefined && entity.type !== type)) {
            throw new SyntaxError('Invalid IGES directory pointer')
        }
        return entity
    }

    /**
     * Resolves a chain of type 124 transformations, composing the parent on the left.
     * @param {number} id Pointer from a directory entry, or zero for identity.
     * @returns {number[][]} Row-major affine matrix in file units.
     */
    #matrix(id) {
        const chain = []
        const visited = new Set()
        while (!this.#transforms.has(id)) {
            if (visited.has(id)) {
                throw new SyntaxError('Cyclic IGES placement')
            }
            visited.add(id)
            const item = this.entry(id, 124)
            chain.push(item)
            id = item.transform
        }
        let matrix = this.#transforms.get(id)
        while (chain.length) {
            const item = chain.pop()
            const rows = [1, 5, 9].map((i) => [...xyzAt(item, i), numberAt(item, i + 3)])
            const determinant = Vector3.dot(rows[0], Vector3.cross(rows[1], rows[2]))
            if (!Number.isFinite(determinant) || determinant === 0) {
                throw new SyntaxError('Singular IGES placement')
            }
            matrix = AffineTransform.multiplyMatrix4(matrix, [...rows, [0, 0, 0, 1]])
            this.#transforms.set(item.id, matrix)
        }
        return matrix
    }

    /**
     * Applies the item's placement before the solid's own placement. Primitive
     * corners in the solid frame do not have a second transformation.
     * @param {number[]} xyz Position in the local coordinate system.
     * @param {IgesEntity} [item] Optional child defining the coordinate.
     * @returns {number[]} World position in the requested output unit.
     */
    point(xyz, item) {
        const local = item?.transform ? AffineTransform.evaluatedPosition(xyz, this.#matrix(item.transform)) : xyz
        return Vector3.scale(AffineTransform.evaluatedPosition(local, this.#placement), this.#scale)
    }

    /**
     * @param {IgesEntity} item Type 123 direction.
     * @returns {number[]} Unit vector without translation or length scaling.
     */
    direction(item) {
        const vector = AffineTransform.direction(xyzAt(item, 1), this.#matrix(item.transform))
        return AffineTransform.direction(vector, this.#placement)
    }

    /**
     * Reads name properties after the optional associativity pointers.
     * @param {IgesEntity} entity Solid with an optional property list.
     * @param {number} offset First field following the type-specific parameters.
     * @returns {string} Name property, directory label, or generic solid name.
     */
    name(entity, offset) {
        if (offset < entity.params.length) {
            offset += 1 + countAt(entity, offset)
            if (offset < entity.params.length) {
                const count = countAt(entity, offset)
                for (let i = 1; i <= count; i++) {
                    const property = this.entry(entity.params[offset + i])
                    if (property.type === 406 && property.form === 15 && typeof property.params[2] === 'string') {
                        return property.params[2].trim()
                    }
                }
            }
        }
        if (entity.label && entity.subscript != null) {
            return entity.label + '(' + entity.subscript + ')'
        }
        return entity.label || 'SOLID'
    }

    /**
     * Positive directory colors index the standard palette. A negative value
     * points to a type 314 definition with sRGB intensities in percentages.
     * @param {IgesEntity} entity Styled solid or face.
     * @returns {number[]|undefined} Public linear RGB or undefined for no assigned style.
     */
    color(entity) {
        const index = entity.color
        if (!index) {
            return undefined
        }
        if (index > 0) {
            const mask = [0, 0, 1, 2, 4, 3, 5, 6, 7][index]
            if (mask === undefined) {
                throw new SyntaxError('Unknown IGES palette color')
            }
            return [mask & 1, (mask >> 1) & 1, (mask >> 2) & 1]
        }
        const channels = xyzAt(this.entry(-index, 314), 1)
        const [red, green, blue] = channels.map((value) => Math.min(100, Math.max(0, value)) * 0.01)
        return MeshGroupWriter.toLinearColor({ red, green, blue })
    }
}

/**
 * Converts one expanded knot sequence to distinct values with multiplicities.
 * @param {IgesEntity} entity Type 126 or 128 geometry.
 * @param {number} offset Index of the first knot.
 * @param {number} size Number of poles along this axis.
 * @param {number} degree Polynomial degree.
 * @returns {{knots: number[], multiplicities: number[], next: number}} Compact knot data and next field offset.
 */
function axisKnots(entity, offset, size, degree) {
    const next = offset + size + degree + 1
    if (degree < 1 || degree > 25 || degree >= size || next > entity.params.length) {
        throw new SyntaxError('Unsupported IGES spline degree or pole count')
    }
    const knots = []
    const multiplicities = []
    for (let index = offset; index < next; index++) {
        const knot = numberAt(entity, index)
        if (knot < knots.at(-1)) {
            throw new SyntaxError('Decreasing IGES knot vector')
        }
        if (knot === knots.at(-1)) {
            multiplicities[knots.length - 1]++
        } else {
            knots.push(knot)
            multiplicities.push(1)
        }
    }
    if (knots.length < 2 || multiplicities.some((count, i) => count > degree + Number(i === 0 || i === knots.length - 1))) {
        throw new SyntaxError('Invalid IGES knot multiplicity')
    }
    return { knots, multiplicities, next }
}

/**
 * Converts a curve or surface into a single geometry record with an optional rational part.
 * @param {SolidModel} model Target topology.
 * @param {'CURVE'|'SURFACE'} kind Geometric dimension.
 * @param {unknown[]} geometry Degree, control net, form and flags.
 * @param {number[][]} knots Multiplicities and knot arrays, in axis order.
 * @param {number[]|number[][]} weights Weight vector or net matching the control points.
 * @returns {StepEntity} Polynomial or rational B-spline.
 */
function spline(model, kind, geometry, knots, weights) {
    const name = 'B_SPLINE_' + kind
    const values = weights.flat()
    if (values.some((weight) => weight <= 0)) {
        throw new SyntaxError('Nonpositive IGES spline weight')
    }
    if (values.every((weight) => weight === values[0])) {
        return model.entity(name + '_WITH_KNOTS', '', ...geometry, ...knots, '.UNSPECIFIED.')
    }
    return model.complex([
        model.entity(name, ...geometry),
        model.entity(name + '_WITH_KNOTS', ...knots, '.UNSPECIFIED.'),
        model.entity('RATIONAL_' + name, weights)
    ])
}

/**
 * Transfers a 3D line or spline. The declared edge endpoints trim the support in model space.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Directory and occurrence placement.
 * @param {IgesEntity} entity Type 110 or 126 curve.
 * @returns {{curve: StepEntity, first: number[], last: number[]}} Support and endpoint positions in increasing parameter order.
 */
function readCurve(model, directory, entity) {
    if (entity.type === 110) {
        const first = directory.point(xyzAt(entity, 1), entity)
        const last = directory.point(xyzAt(entity, 4), entity)
        const delta = Vector3.subtract(last, first)
        const vector = model.entity('VECTOR', '', model.direction(delta), Math.hypot(...delta))
        return { curve: model.entity('LINE', '', model.point(first), vector), first, last }
    }
    if (entity.type !== 126) {
        throw new SyntaxError('Unsupported IGES edge curve')
    }
    const count = countAt(entity, 1) + 1
    const degree = countAt(entity, 2)
    const closed = flagAt(entity, 4)
    const { knots, multiplicities, next } = axisKnots(entity, 7, count, degree)
    const start = next + count
    const end = start + 3 * count
    if (end + 2 > entity.params.length || numberAt(entity, end) >= numberAt(entity, end + 1)) {
        throw new SyntaxError('Invalid IGES curve interval')
    }
    const weights = Array.from({ length: count }, (_, i) => numberAt(entity, next + i))
    const poles = Array.from({ length: count }, (_, i) => directory.point(xyzAt(entity, start + 3 * i), entity))
    const geometry = [degree, poles.map((xyz) => model.point(xyz)), '.UNSPECIFIED.', closed ? '.T.' : '.F.', '.F.']
    const curve = spline(model, 'CURVE', geometry, [multiplicities, knots], weights)
    return { curve, first: poles[0], last: poles[count - 1] }
}

/**
 * Transfers a plane or tensor-product B-spline to the trimmed-face evaluator.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Directory and occurrence placement.
 * @param {IgesEntity} entity Type 190 plane or type 128 spline surface.
 * @returns {StepEntity} Support in output length units.
 */
function readSurface(model, directory, entity) {
    if (entity.type === 190) {
        const point = directory.entry(entity.params[1], 116)
        const origin = directory.point(xyzAt(point, 1), point)
        const normal = directory.direction(directory.entry(entity.params[2], 123))
        // Form zero leaves the in-plane axis unspecified. The frame evaluator
        // selects its perpendicular from the smallest absolute normal component.
        const frame =
            entity.form === 1
                ? model.frame(origin, normal, directory.direction(directory.entry(entity.params[3], 123)))
                : model.entity('AXIS2_PLACEMENT_3D', '', model.point(origin), model.direction(normal), null)
        return model.entity('PLANE', '', frame)
    }
    if (entity.type !== 128) {
        throw new SyntaxError('Unsupported IGES face surface')
    }
    const nu = countAt(entity, 1) + 1
    const nv = countAt(entity, 2) + 1
    const du = countAt(entity, 3)
    const dv = countAt(entity, 4)
    const u = axisKnots(entity, 10, nu, du)
    const v = axisKnots(entity, u.next, nv, dv)
    const start = v.next + nu * nv
    const end = start + 3 * nu * nv
    if (
        end + 4 > entity.params.length ||
        numberAt(entity, end) >= numberAt(entity, end + 1) ||
        numberAt(entity, end + 2) >= numberAt(entity, end + 3)
    ) {
        throw new SyntaxError('Invalid IGES surface interval')
    }
    // The file varies U fastest. The evaluator stores an outer array of U columns.
    const weights = []
    const poles = []
    for (let i = 0; i < nu; i++) {
        const column = []
        const values = []
        for (let j = 0; j < nv; j++) {
            const index = j * nu + i
            column.push(model.point(directory.point(xyzAt(entity, start + 3 * index), entity)))
            values.push(numberAt(entity, v.next + index))
        }
        weights.push(values)
        poles.push(column)
    }
    const geometry = [du, dv, poles, '.UNSPECIFIED.', flagAt(entity, 5) ? '.T.' : '.F.', flagAt(entity, 6) ? '.T.' : '.F.', '.F.']
    return spline(model, 'SURFACE', geometry, [u.multiplicities, v.multiplicities, u.knots, v.knots], weights)
}

/**
 * Constructs the six supporting planes of an IGES type 150 block. Opposite
 * sides use opposite cyclic axis orders so each wire follows its outward normal.
 * @param {SolidModel} model Target topology.
 * @param {SolidDirectory} directory Placement of this primitive.
 * @param {IgesEntity} entity Block lengths, origin, X and Z directions.
 * @returns {StepEntity} Closed solid with shared edges.
 */
function buildBlock(model, directory, entity) {
    const lengths = xyzAt(entity, 1)
    const origin = xyzAt(entity, 4, [0, 0, 0])
    const x = Vector3.normalize(xyzAt(entity, 7, [1, 0, 0]))
    const z = Vector3.normalize(xyzAt(entity, 10, [0, 0, 1]))
    const y = Vector3.normalize(Vector3.cross(z, x))
    if (lengths.some((value) => value <= 0) || !y.some(Boolean) || Math.abs(Vector3.dot(x, z)) > 1e-7) {
        throw new SyntaxError('Invalid IGES block dimensions or frame')
    }
    const axes = [x, y, z].map((axis, i) => Vector3.scale(axis, lengths[i]))
    const corners = Array.from({ length: 8 }, (_, code) => {
        let point = origin
        for (let i = 0; i < 3; i++) {
            if (code & (1 << i)) {
                point = Vector3.add(point, axes[i])
            }
        }
        return directory.point(point)
    })
    const vertices = corners.map((corner) => model.vertex(corner))
    const edges = new Map()
    const faces = []
    for (let axis = 0; axis < 3; axis++) {
        for (const side of [0, 1]) {
            const base = side << axis
            const u = 1 << ((axis + 2 - side) % 3)
            const v = 1 << ((axis + 1 + side) % 3)
            const loop = [base, base | u, base | u | v, base | v]
            const uses = loop.map((a, i) => {
                const b = loop[(i + 1) % loop.length]
                const lo = Math.min(a, b)
                const hi = Math.max(a, b)
                const key = lo * vertices.length + hi
                if (!edges.has(key)) {
                    edges.set(key, model.edge(vertices[lo], vertices[hi]))
                }
                return model.use(edges.get(key), a === lo)
            })
            const du = Vector3.subtract(corners[base | u], corners[base])
            const dv = Vector3.subtract(corners[base | v], corners[base])
            const frame = model.frame(corners[base], Vector3.cross(du, dv), du)
            faces.push(model.face([model.bound(uses)], model.entity('PLANE', '', frame)))
        }
    }
    return model.solid(faces)
}

/**
 * Reads fixed-format IGES records, resolving the parameter data owned by each directory entry.
 * @param {string} text Complete decoded exchange file.
 * @returns {IgesDocument} Global length scale and indexed entities.
 * @throws {SyntaxError} If the sections, fields, units or directory references are invalid.
 */
function parseIges(text) {
    const { G, D, P } = readSections(text)
    const global = G.join('')
    // The global section declares its own delimiters. Each declaration either occupies
    // a one-character Hollerith field or defaults to the standard separator.
    const header = /^(?: *1[Hh](.))? *([^ ])(?: *1[Hh](.))? *([^ ])/.exec(global)
    const separator = header?.[1] ?? ','
    const terminator = header?.[3] ?? ';'
    const invalid = separator === terminator || /[- 0-9+.DEH]/i.test(separator + terminator)
    if (!header || header[2] !== separator || header[4] !== separator || invalid) {
        throw new SyntaxError('Invalid IGES delimiter declaration')
    }
    const scale = lengthScale(readFields(global, separator, terminator))
    /** @type {Map<number, IgesEntity>} */
    const entities = new Map()
    let claimed = 0
    for (let index = 0; index < D.length; index += 2) {
        const first = D[index]
        const second = D[index + 1]
        const id = index + 1
        const type = integer(first.slice(0, 8))
        const start = integer(first.slice(8, 16)) - 1
        const count = integer(second.slice(24, 32))
        if (type <= 0 || integer(second.slice(0, 8)) !== type || start < 0 || count < 1 || start + count > P.length) {
            throw new SyntaxError('Invalid IGES directory entry')
        }

        // Each row carries the pointer back to its sole owner, so two entries cannot
        // claim overlapping ranges even if their parameter blocks are out of order.
        const data = []
        for (let row = start; row < start + count; row += 1) {
            if (P[row][64] !== ' ' || integer(P[row].slice(65)) !== id) {
                throw new SyntaxError('Invalid IGES parameter owner')
            }
            data.push(P[row].slice(0, 64))
        }
        claimed += count
        const params = readFields(data.join(''), separator, terminator)
        // The second pair of status digits specifies whether this entity depends on a parent.
        const status = first.slice(64)
        const subordinate = integer(status.slice(2, 4))
        if (params[0] !== type || !/^[ 0-9]{8}$/.test(status) || subordinate > 3) {
            throw new SyntaxError('Inconsistent IGES entity type or status')
        }
        entities.set(id, {
            id,
            type,
            form: integer(second.slice(32, 40)),
            label: second.slice(56, 64).trim(),
            subscript: second.slice(64).trim() ? integer(second.slice(64)) : null,
            transform: integer(first.slice(48, 56)),
            color: integer(second.slice(16, 24)),
            subordinate,
            params
        })
    }
    if (claimed !== P.length) {
        throw new SyntaxError('Unclaimed IGES parameter records')
    }
    for (const { transform, color } of entities.values()) {
        if (transform !== 0 && entities.get(transform)?.type !== 124) {
            throw new SyntaxError('Invalid IGES transformation pointer')
        }
        if (color < 0 && entities.get(-color)?.type !== 314) {
            throw new SyntaxError('Invalid IGES color pointer')
        }
    }
    return { scale, entities }
}

/**
 * Decodes the five sections of 80-column records and checks the four totals in the termination record.
 * @param {string} text Exchange file with optional line breaks between records.
 * @returns {{S: string[], G: string[], D: string[], P: string[], T: string[]}} Data columns by section.
 * @throws {SyntaxError} If records are missing, malformed, out of sequence or have inconsistent counts.
 */
function readSections(text) {
    const sections = { S: [], G: [], D: [], P: [], T: [] }
    const order = 'SGDPT'
    let current = 0
    let offset = text.startsWith('\uFEFF') ? 1 : 0
    while (offset < text.length) {
        const row = text.slice(offset, offset + 80)
        const section = row[72]
        const next = order.indexOf(section)
        if (row.length !== 80 || /[\x00-\x1f\x7f]/.test(row) || next < current || next > current + 1) {
            throw new SyntaxError('Expected ordered IGES records of 80 columns')
        }
        const records = sections[section]
        if (integer(row.slice(73)) !== records.length + 1) {
            throw new SyntaxError('Invalid IGES sequence number')
        }
        current = next
        records.push(row.slice(0, 72))
        offset += 80
        if (text[offset] === '\r') {
            offset += 1
        }
        if (text[offset] === '\n') {
            offset += 1
        }
    }
    if (!sections.S.length || sections.T.length !== 1 || sections.D.length % 2 !== 0) {
        throw new SyntaxError('Incomplete IGES sections')
    }
    const totals = sections.T[0]
    for (let index = 0; index < 4; index += 1) {
        const section = order[index]
        const offset = index * 8
        if (totals[offset] !== section || integer(totals.slice(offset + 1, offset + 8)) !== sections[section].length) {
            throw new SyntaxError('Inconsistent IGES section count')
        }
    }
    return sections
}

/**
 * Reads a fixed-width integer, treating a blank directory slot as zero.
 * @param {string} field Up to eight columns.
 * @returns {number} Decimal value.
 * @throws {SyntaxError} If a nonblank field is not a decimal integer.
 */
function integer(field) {
    const value = field.trim()
    if (value && !/^[+-]?\d+$/.test(value)) {
        throw new SyntaxError('Invalid IGES integer field')
    }
    return Number(value)
}

/**
 * Scans a global or entity parameter list. A Hollerith length counts every data column,
 * including padding, embedded separators and text continuing onto the next record.
 * @param {string} source Concatenated data columns of one logical record.
 * @param {string} separator Field separator.
 * @param {string} terminator End of data before optional comments.
 * @returns {(number|string|null)[]} Decoded values, with null for omitted fields.
 * @throws {SyntaxError} If a field is invalid or the list is truncated.
 */
function readFields(source, separator, terminator) {
    const fields = []
    const token = /(\d+)[Hh]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[dDeE][+-]?\d+)?/y
    let offset = 0
    while (offset < source.length) {
        while (source[offset] === ' ') {
            offset += 1
        }
        token.lastIndex = offset
        const match = token.exec(source)
        if (!match) {
            fields.push(null)
        } else if (match[1]) {
            const size = Number(match[1])
            offset = token.lastIndex + size
            if (size < 1 || offset > source.length) {
                throw new SyntaxError('Invalid IGES string length')
            }
            fields.push(source.slice(token.lastIndex, offset))
        } else {
            const value = Number(match[0].replace(/[dD]/, 'E'))
            if (!Number.isFinite(value)) {
                throw new SyntaxError('Non-finite IGES number')
            }
            fields.push(value)
            offset = token.lastIndex
        }
        while (source[offset] === ' ') {
            offset += 1
        }
        if (source[offset] === terminator) {
            return fields
        }
        if (source[offset] !== separator) {
            throw new SyntaxError('Expected an IGES field separator')
        }
        offset += 1
    }
    throw new SyntaxError('Missing IGES record terminator')
}

/**
 * Converts global parameters 13–15 to millimetres. Model scale is the ratio of
 * model lengths to real lengths. Only flag 3 delegates unit selection to the text field.
 * @param {(number|string|null)[]} fields Global parameters starting at index zero.
 * @returns {number} Millimetres per model coordinate.
 * @throws {SyntaxError} If the global section is truncated, the unit is unknown or the scale is invalid.
 */
function lengthScale(fields) {
    const modelScale = fields[12] ?? 1
    const flag = fields[13] ?? 1
    const units = ['', 'IN', 'MM', '', 'FT', 'MI', 'M', 'KM', 'MIL', 'UM', 'CM', 'UIN']
    const factors = [0, 25.4, 1, 0, 304.8, 1609344, 1000, 1000000, 0.0254, 0.001, 10, 0.0000254]
    const name = String(fields[14] ?? '')
        .trim()
        .toUpperCase()
    const index = flag === 3 ? units.indexOf(name === 'INCH' ? 'IN' : name) : flag
    const scale = typeof index === 'number' && typeof modelScale === 'number' ? factors[index] / modelScale : NaN
    if (fields.length < 14 || !Number.isFinite(scale) || scale <= 0) {
        throw new SyntaxError('Unsupported IGES length unit or model scale')
    }
    return scale
}

/**
 * Imports fixed-record IGES manifold solids and block primitives in directory order.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer Source text, complete buffer or view of the selected bytes.
 * @param {object|null} [params=null] Requested length unit and meshing tolerances.
 * @param {{includeSurfaceNormals?: boolean}|null} [options=null] Set includeSurfaceNormals to retain analytical normals.
 * @returns {Promise<import('../api/types.mjs').ImportResult>} Indexed meshes or success false for malformed or unsupported geometry.
 * @throws {Error} Rejects for invalid meshing parameters.
 */
export async function ReadIgesFile(buffer, params = null, options = null) {
    const parameters = readStepMeshingParameters(params)
    try {
        const document = parseIges(decodeExchangeText(buffer))
        const model = new SolidModel()
        const solids = []
        const styles = []
        for (const entity of document.entities.values()) {
            if (entity.subordinate !== 0 || (entity.type !== 186 && entity.type !== 150)) {
                continue
            }
            const directory = new SolidDirectory(document, entity, parameters.linearUnit)
            const faceColors = []
            let propertyStart = 13
            if (entity.type === 150) {
                solids.push(buildBlock(model, directory, entity))
            } else {
                const solid = new ManifoldSolid(model, directory)
                solids.push(solid.transfer(entity, faceColors))
                propertyStart = 4 + 2 * countAt(entity, 3, 2)
            }
            styles.push({ name: directory.name(entity, propertyStart), color: directory.color(entity), faceColors })
        }
        if (!solids.length) {
            return { success: false }
        }
        const meshes = model.mesh(solids, parameters, options)
        if (meshes.length !== styles.length) {
            return { success: false }
        }
        const children = meshes.map((mesh, index) => {
            const { name, color, faceColors } = styles[index]
            mesh.name = name
            if (color) {
                mesh.color = color
            }
            for (const [i, face] of mesh.brep_faces.entries()) {
                face.color = faceColors[i] ?? null
            }
            return { name, meshes: [index], children: [] }
        })
        return { success: true, root: { name: '', meshes: [], children }, meshes }
    } catch (error) {
        if (error instanceof StepMeshingParameterError) {
            throw error
        }
        if (globalThis.process?.env?.TRACE_CAD_IMPORT_FAILURE === '1') {
            console.error('TRACE_IMPORT_FAILURE', error)
        }
        return { success: false }
    }
}

/** Resolves a type 186 solid from shell, face, loop, edge and vertex directory pointers. */
class ManifoldSolid {
    #model
    #directory
    #vertices = new Map()
    #edges = new Map()
    #incidence = new Map()

    /**
     * @param {SolidModel} model Target mesh topology.
     * @param {SolidDirectory} directory Solid placement and file references.
     */
    constructor(model, directory) {
        this.#model = model
        this.#directory = directory
    }

    /**
     * @param {IgesEntity} entity Manifold solid pointing to its exterior and optional void shells.
     * @param {(number[]|null)[]} colors Receives face colors in shell traversal order.
     * @returns {StepEntity} Linked solid with shared boundaries.
     */
    transfer(entity, colors) {
        const outer = this.#shell(entity.params[1], flagAt(entity, 2), colors)
        const count = countAt(entity, 3, 2)
        const voids = []
        for (let i = 0; i < count; i++) {
            voids.push(this.#shell(entity.params[4 + 2 * i], flagAt(entity, 5 + 2 * i), colors))
        }
        return this.#model.solid(outer, voids)
    }

    /**
     * Checks that each shared edge has two uses before accepting a closed shell.
     * @param {number|string|null} pointer Type 514 directory pointer.
     * @param {boolean} forward Whether this occurrence follows the shell normals.
     * @param {(number[]|null)[]} colors Receives one color or null per emitted face.
     * @returns {StepEntity[]} Faces in shell order.
     */
    #shell(pointer, forward, colors) {
        const shell = this.#directory.entry(pointer, 514)
        const count = countAt(shell, 1, 2)
        const faces = []
        this.#incidence.clear()
        for (let i = 0; i < count; i++) {
            const face = this.#directory.entry(shell.params[2 + 2 * i], 510)
            const sameSense = flagAt(shell, 3 + 2 * i) === forward
            const surface = readSurface(this.#model, this.#directory, this.#directory.entry(face.params[1]))
            const loopCount = countAt(face, 2)
            if (!loopCount || !flagAt(face, 3)) {
                throw new SyntaxError('Expected an explicit exterior loop')
            }
            const bounds = []
            for (let j = 0; j < loopCount; j++) {
                const loop = this.#directory.entry(face.params[4 + j], 508)
                bounds.push(this.#model.bound(this.#uses(loop), j === 0, sameSense))
            }
            faces.push(this.#model.face(bounds, surface, sameSense))
            colors.push(this.#directory.color(face) ?? null)
        }
        if (!faces.length || this.#incidence.size === 0 || [...this.#incidence.values()].some((n) => n !== 2)) {
            throw new SyntaxError('Expected closed IGES shell')
        }
        return faces
    }

    /**
     * Transfers a loop in traversal order. Spatial edge curves determine the trim.
     * Parameter curves are optional and have separate pointers for each face.
     * @param {IgesEntity} loop Type 508 loop of oriented edge uses.
     * @returns {StepEntity[]} Ordered uses forming a connected closed boundary.
     */
    #uses(loop) {
        const count = countAt(loop, 1, 5)
        let offset = 2
        let first = null
        let last = null
        const uses = []
        for (let i = 0; i < count; i++) {
            if (flagAt(loop, offset)) {
                throw new SyntaxError('Expected an IGES edge use')
            }
            const list = this.#directory.entry(loop.params[offset + 1], 504)
            const edge = this.#edge(list, numberAt(loop, offset + 2))
            const forward = flagAt(loop, offset + 3)
            const start = edge.linkedArgs[forward ? 1 : 2]
            if (last && last !== start) {
                throw new SyntaxError('Disconnected IGES loop')
            }
            first ??= start
            last = edge.linkedArgs[forward ? 2 : 1]
            const usesSoFar = this.#incidence.get(edge) ?? 0
            if (usesSoFar === 2) {
                throw new SyntaxError('Non-manifold IGES edge')
            }
            this.#incidence.set(edge, usesSoFar + 1)
            uses.push(this.#model.use(edge, forward))
            const curves = countAt(loop, offset + 4, 2)
            offset += 5
            for (let j = 0; j < curves; j++) {
                this.#directory.entry(loop.params[offset + 1])
                offset += 2
            }
        }
        if (first !== last) {
            throw new SyntaxError('Unclosed IGES loop')
        }
        return uses
    }

    /**
     * Vertex identity is the list pointer plus a one-based index. Coordinates alone
     * cannot distinguish separate junctions placed at the same position.
     * @param {number|string|null} pointer Type 502 vertex list.
     * @param {number} index Position in that list, starting at one.
     * @returns {StepEntity} Shared topological vertex.
     */
    #vertex(pointer, index) {
        const list = this.#directory.entry(pointer, 502)
        if (!Number.isInteger(index) || index < 1 || index > countAt(list, 1, 3)) {
            throw new SyntaxError('Invalid IGES vertex index')
        }
        const key = list.id + ':' + index
        if (!this.#vertices.has(key)) {
            const point = this.#directory.point(xyzAt(list, 2 + 3 * (index - 1)), list)
            this.#vertices.set(key, this.#model.vertex(point))
        }
        return this.#vertices.get(key)
    }

    /**
     * Resolves the order of the edge's endpoints relative to its underlying curve.
     * @param {IgesEntity} list Type 504 list containing spatial curves and vertex selectors.
     * @param {number} index One-based edge index.
     * @returns {StepEntity} Unoriented edge shared by the adjacent faces.
     */
    #edge(list, index) {
        if (!Number.isInteger(index) || index < 1 || index > countAt(list, 1, 5)) {
            throw new SyntaxError('Invalid IGES edge index')
        }
        const key = list.id + ':' + index
        if (!this.#edges.has(key)) {
            const offset = 2 + 5 * (index - 1)
            const start = this.#vertex(list.params[offset + 1], numberAt(list, offset + 2))
            const end = this.#vertex(list.params[offset + 3], numberAt(list, offset + 4))
            const support = this.#directory.entry(list.params[offset])
            const { curve, first, last } = readCurve(this.#model, this.#directory, support)
            const a = start.linkedArgs[1].linkedArgs[1]
            const b = end.linkedArgs[1].linkedArgs[1]
            const direct = Vector3.squareDistance(first, a) + Vector3.squareDistance(last, b)
            const reversed = Vector3.squareDistance(first, b) + Vector3.squareDistance(last, a)
            this.#edges.set(key, this.#model.edge(start, end, curve, direct <= reversed))
        }
        return this.#edges.get(key)
    }
}
