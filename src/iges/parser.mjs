/** @import { IgesDocument, IgesEntity } from './types.mjs' */

/**
 * Reads fixed-format IGES records, resolving the parameter data owned by each directory entry.
 * @param {string} text Complete decoded exchange file.
 * @returns {IgesDocument} Global length scale and indexed entities.
 * @throws {SyntaxError} If the sections, fields, units or directory references are invalid.
 */
export function parseIges(text) {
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
