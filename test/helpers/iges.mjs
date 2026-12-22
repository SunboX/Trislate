/**
 * @typedef {object} IgesFixtureOptions
 * @property {number[]} [size=[4,6,9]] Edge lengths along the three local axes.
 * @property {number[]} [origin=[1,-3,2]] Position of the minimum corner.
 * @property {string} [name='Crate'] Name property. An empty string omits the property.
 * @property {number[]|null} [color=[100,0,0]] Surface color as RGB percentages, or null to leave it unspecified.
 * @property {boolean} [block=false] Use a block primitive instead of explicit topology.
 * @property {number[]} [topOffset=[0,0]] XY displacement of the top polygon for an explicit shell.
 * @property {number[]|null} [transform=null] Row-major 3 by 4 placement of the solid in its parent frame.
 * @property {boolean} [customDelimiters=false] Declare alternate parameter and record delimiters.
 * @property {'millimeter'|'inch'} [unit='millimeter'] Unit of the coordinates.
 */

/** Writes fixed-width exchange records and maintains independent sequence numbers for each section. */
class IgesDocument {
    #directory = []
    #parameters = []
    #separator
    #terminator

    /**
     * Selects the separator pair for both global and entity parameter records.
     * @param {boolean} customDelimiters Whether to override the default delimiters.
     */
    constructor(customDelimiters) {
        this.#separator = customDelimiters ? '^' : ','
        this.#terminator = customDelimiters ? '!' : ';'
    }

    /**
     * Encodes a string, allowing embedded parameter delimiters.
     * @param {string} value ASCII text for a Hollerith field.
     * @returns {string} Length-prefixed field.
     */
    static string(value) {
        return value.length + 'H' + value
    }

    /**
     * Appends a fixed-width section marker and sequence number.
     * @param {string} data Up to 72 characters of record contents.
     * @param {string} kind One-letter section identifier.
     * @param {number} index One-based record number within the section.
     * @returns {string} One 80-column record.
     */
    static #row(data, kind, index) {
        return data.padEnd(72) + kind + String(index).padStart(7)
    }

    /**
     * Packs complete numeric and text fields into the available columns.
     * @param {(number|string)[]} fields Values in parameter order.
     * @param {number} width Available columns before the sequence or owner pointer.
     * @returns {string[]} Records without section markers or trailing spaces.
     */
    #records(fields, width) {
        const rows = []
        let line = ''
        for (const [index, value] of fields.entries()) {
            let token = value + (index + 1 === fields.length ? this.#terminator : this.#separator)
            if (line && line.length + token.length > width) {
                rows.push(line)
                line = ''
            }
            // A long Hollerith value can span records. Its length excludes section markers and owner fields.
            while (token.length > width) {
                rows.push(token.slice(0, width))
                token = token.slice(width)
            }
            line += token
        }
        rows.push(line)
        return rows
    }

    /**
     * Writes directory fields in their eight-column slots.
     * @param {(number|string)[]} fields Values of the nine fields.
     * @returns {void}
     */
    #directoryRow(fields) {
        this.#directory.push(IgesDocument.#row(fields.map((value) => String(value).padStart(8)).join(''), 'D', this.#directory.length + 1))
    }

    /**
     * Adds an entity, splitting its parameters before the eight-column owner pointer.
     * @param {number} type IGES entity type.
     * @param {(number|string)[]} args Entity data excluding type and terminator.
     * @param {{form?:number, color?:number, root?:boolean, matrix?:number}} [options={}] Form, color, ownership and placement fields.
     * @returns {number} Odd sequence number of the first directory entry.
     */
    add(type, args, { form = 0, color = 0, root = false, matrix = 0 } = {}) {
        const id = this.#directory.length + 1
        const first = this.#parameters.length + 1
        for (const row of this.#records([type, ...args], 64)) {
            const line = row.padEnd(64) + String(id).padStart(8)
            this.#parameters.push(IgesDocument.#row(line, 'P', this.#parameters.length + 1))
        }
        this.#directoryRow([type, first, 0, 0, 0, 0, matrix, 0, root ? '00000000' : '00010000'])
        this.#directoryRow([type, 0, color, this.#parameters.length - first + 1, form, '', '', '', 0])
        return id
    }

    /**
     * Completes the section counts and global length-unit declaration.
     * @param {IgesFixtureOptions['unit']} unit Length unit used in this document.
     * @returns {Uint8Array} Complete ASCII exchange file.
     */
    encode(unit) {
        const units = unit === 'inch' ? [1, '2HIN'] : [2, '2HMM']
        const separators = this.#separator === ',' ? ['', ''] : [this.#separator, this.#terminator].map(IgesDocument.string)
        const system = [...separators, '4HPart', '8Hpart.igs', '4HTest', '4HTest', 32, 38, 7, 308, 15, '', '1.0D+0', ...units]
        const header = [...system, 1, 0.1, '15H20250101.000000', '1E-6', '10000.', '', '', 11, 0]
        const globals = this.#records(header, 72).map((row, i) => IgesDocument.#row(row, 'G', i + 1))
        const counts = { S: 1, G: globals.length, D: this.#directory.length, P: this.#parameters.length }
        const totals = Object.entries(counts)
            .map(([section, count]) => section + String(count).padStart(7))
            .join('')
        const rows = [
            IgesDocument.#row('Solid geometry', 'S', 1),
            ...globals,
            ...this.#directory,
            ...this.#parameters,
            IgesDocument.#row(totals, 'T', 1)
        ]
        return new TextEncoder().encode(rows.join('\n') + '\n')
    }
}

/**
 * Builds a closed shell from a shared vertex list, one curve per edge and one support per face.
 * @param {IgesDocument} doc Destination document.
 * @param {number[][]} points XYZ coordinates of the corners.
 * @param {number[][]} loops Vertex indices around each face, aligned with the supporting surface.
 * @param {number} color Directory color pointer for the faces or zero for no assigned color.
 * @param {boolean} [planes=false] Encode line and plane entities instead of B-splines.
 * @param {number[]} [reversed=[]] Faces whose support normal points into the solid.
 * @returns {number} Directory number of the shell.
 */
function addShell(doc, points, loops, color, planes = false, reversed = []) {
    const vertices = doc.add(502, [points.length, ...points.flat()], { form: 1 })
    const edges = new Map()
    // Store each undirected edge once and select its sense in each adjacent face loop.
    const uses = loops.map((corners) => {
        return corners.map((a, index) => {
            const b = corners[(index + 1) % corners.length]
            const first = Math.min(a, b)
            const last = Math.max(a, b)
            const key = `${first}-${last}`
            if (!edges.has(key)) {
                const coordinates = [...points[first], ...points[last]]
                const curve = planes
                    ? doc.add(110, coordinates)
                    : doc.add(126, [1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, ...coordinates, 0, 1, 0, 0, 0])
                edges.set(key, { index: edges.size + 1, row: [curve, vertices, first + 1, vertices, last + 1] })
            }
            return { edge: edges.get(key).index, sense: Number(a < b) }
        })
    })
    const list = doc.add(504, [edges.size, ...Array.from(edges.values(), (edge) => edge.row).flat()], { form: 1 })
    const faces = []
    for (const [i, corners] of loops.entries()) {
        const entries = uses[i].flatMap(({ edge, sense }) => [0, list, edge, sense, 0])
        const loop = doc.add(508, [corners.length, ...entries], { form: 1 })
        let surface
        if (planes) {
            const [a, b, c] = corners.map((index) => points[index])
            const u = b.map((x, axis) => x - a[axis])
            const v = c.map((x, axis) => x - a[axis])
            const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
            surface = doc.add(190, [doc.add(116, [...a, 0]), doc.add(123, normal)])
        } else {
            // The IGES control net varies first in the U direction.
            const net = [0, 1, 3, 2].flatMap((index) => points[corners[index]])
            const knots = [0, 0, 1, 1]
            surface = doc.add(128, [1, 1, 1, 1, 0, 0, 1, 0, 0, ...knots, ...knots, 1, 1, 1, 1, ...net, 0, 1, 0, 1])
        }
        const face = doc.add(510, [surface, 1, 1, loop], { form: 1, color })
        faces.push(face, Number(!reversed.includes(i)))
    }
    return doc.add(514, [faces.length / 2, ...faces], { form: 1 })
}

/**
 * Builds a solid with optional color and name properties.
 * @param {IgesFixtureOptions} [options={}] Geometry and metadata.
 * @returns {Uint8Array} IGES bytes including directory pointers and parameter records.
 */
export function buildIgesFixture({
    size = [4, 6, 9],
    origin = [1, -3, 2],
    name = 'Crate',
    color = [100, 0, 0],
    block = false,
    topOffset = [0, 0],
    transform = null,
    customDelimiters = false,
    unit = 'millimeter'
} = {}) {
    const doc = new IgesDocument(customDelimiters)
    const properties = name ? [0, 1, doc.add(406, [1, IgesDocument.string(name)], { form: 15 })] : []
    const style = color ? -doc.add(314, [...color, '']) : 0
    const matrix = transform ? doc.add(124, transform) : 0
    if (block) {
        doc.add(150, [...size, ...origin, 1, 0, 0, 0, 0, 1, ...properties], { root: true, color: style, matrix })
    } else {
        const points = Array.from({ length: 8 }, (_, i) => {
            const corner = origin.map((x, axis) => x + (i & (1 << axis) ? size[axis] : 0))
            if (i & 4) {
                corner[0] += topOffset[0]
                corner[1] += topOffset[1]
            }
            return corner
        })
        const loops = [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 4, 6, 2],
            [1, 3, 7, 5],
            [0, 1, 5, 4],
            [2, 6, 7, 3]
        ]
        const shell = addShell(doc, points, loops, style)
        doc.add(186, [shell, 1, 0, ...properties], { root: true, color: style, matrix })
    }
    return doc.encode(unit)
}

/**
 * Builds four triangular faces with explicit point and normal entities for each supporting plane.
 * @returns {Uint8Array} One tetrahedron in millimetres with a standard green face color.
 */
export function buildIgesTetrahedron() {
    const doc = new IgesDocument(false)
    const points = [
        [0, 0, 0],
        [6, 0, 0],
        [0, 3, 0],
        [0, 0, 4]
    ]
    // The base support points along +Z, while the adjacent shell must point away from the top vertex.
    const loops = [
        [0, 1, 2],
        [0, 1, 3],
        [0, 3, 2],
        [1, 2, 3]
    ]
    const shell = addShell(doc, points, loops, 3, true, [0])
    doc.add(186, [shell, 1, 0], { root: true })
    return doc.encode('millimeter')
}
