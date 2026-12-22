/** Writes independent IGES 150 solids with shared 314 color definitions in millimetres. */
class BlockAssembly {
    #directory = []
    #parameters = []
    #colors = new Map()
    #counts = new Map()

    /**
     * Pack complete tokens into the data columns of a global or parameter section.
     * @param {(number|string)[]} fields Short ASCII fields, including any Hollerith length prefixes.
     * @param {number} width Available columns before the owner pointer or section marker.
     * @returns {string[]} Data lines ending at field boundaries.
     */
    static #lines(fields, width) {
        const lines = []
        let line = ''
        for (const [i, field] of fields.entries()) {
            const token = field + (i + 1 === fields.length ? ';' : ',')
            if (line.length + token.length > width) {
                lines.push(line)
                line = ''
            }
            line += token
        }
        lines.push(line)
        return lines
    }

    /**
     * Append a directory entry and its parameter records.
     * @param {150|314} type Block primitive or color definition.
     * @param {string} label Part label of at most eight ASCII characters.
     * @param {number[]} values Real-valued parameters in exchange order.
     * @param {number} [color=0] Negative directory pointer for a colored block, zero for a color definition.
     * @returns {number} Odd sequence number of the first directory record.
     */
    #add(type, label, values, color = 0) {
        const id = this.#directory.length + 1
        const start = this.#parameters.length + 1
        // Keep decimal points for IGES reals and round trigonometric noise around the coordinate axes to unsigned zero.
        const fields = values.map((value) => (Math.abs(value) < 5e-9 ? '0.' : value.toFixed(8).replace(/0+$/, '')))
        for (const row of BlockAssembly.#lines([type, ...fields], 64)) {
            this.#parameters.push(row.padEnd(64) + String(id).padStart(8))
        }
        const count = this.#parameters.length - start + 1
        const subscript = (this.#counts.get(label) ?? 0) + 1
        this.#counts.set(label, subscript)
        const status = type === 150 ? '00000000' : '00000200'
        const first = [type, start, 0, 0, 0, 0, 0, 0, status]
        const second = [type, 0, color, count, 0, '', '', label.padEnd(8), subscript]
        for (const row of [first, second]) {
            this.#directory.push(row.map((field) => String(field).padStart(8)).join(''))
        }
        return id
    }

    /**
     * Place a centered block in a radial frame. Tilt rotates local X towards Z before the entire frame turns about Z.
     * @param {string} label Part label of at most eight ASCII characters.
     * @param {number} rgb Packed sRGB color, 0xRRGGBB.
     * @param {number[]} size Side lengths along the local axes in mm.
     * @param {number[]} center Local XYZ center in mm before tilt and radial translation.
     * @param {number} [turn=0] Azimuth in radians from +X towards +Y.
     * @param {number} [tilt=0] Inclination in radians above the XY plane.
     * @param {number} [radius=0] Distance in mm from the Z axis to the frame origin.
     * @returns {void}
     */
    block(label, rgb, size, center, turn = 0, tilt = 0, radius = 0) {
        if (!this.#colors.has(rgb)) {
            const percentages = [16, 8, 0].map((shift) => (((rgb >> shift) & 255) * 100) / 255)
            this.#colors.set(rgb, -this.#add(314, 'Color', percentages))
        }
        const c = Math.cos(turn)
        const s = Math.sin(turn)
        const u = Math.cos(tilt)
        const v = Math.sin(tilt)
        // Type 150 stores the low corner and the local X and Z directions. Y follows from Z cross X.
        const [x, y, z] = center.map((value, i) => value - size[i] / 2)
        const radial = radius + u * x - v * z
        const origin = [radial * c - y * s, radial * s + y * c, x * v + z * u]
        this.#add(150, label, [...size, ...origin, c * u, s * u, v, -c * v, -s * v, u], this.#colors.get(rgb))
    }

    /**
     * Assemble the five sections with per-section sequence numbers and final counts.
     * @param {string} name Short ASCII title with words separated by spaces.
     * @returns {{name:string, file:string, data:string}} Ready-to-serve ASCII model with a stable file name.
     */
    model(name) {
        const file = name.toLowerCase().replaceAll(' ', '-') + '.igs'
        const system = ['', '', name.length + 'H' + name, file.length + 'H' + file, '8HTrislate', '8HTrislate']
        const units = [32, 38, 7, 308, 15, '', '1.', 2, '2HMM']
        const global = [...system, ...units, 1, '0.1', '15H20260101.000000', '1E-6', '1000.', '', '', 11, 0]
        const sections = { S: [name], G: BlockAssembly.#lines(global, 72), D: this.#directory, P: this.#parameters }
        const totals = Object.entries(sections)
            .map(([key, rows]) => key + String(rows.length).padStart(7))
            .join('')
        const records = Object.entries({ ...sections, T: [totals] }).flatMap(([key, rows]) =>
            rows.map((row, i) => row.padEnd(72) + key + String(i + 1).padStart(7))
        )
        return { name, file, data: records.join('\n') + '\n' }
    }
}

/**
 * Stack recessed glass floors between twisting terraces with a narrow waist and an observation deck.
 * @returns {{name:string, file:string, data:string}} Tower with its foundation at Z = 0.
 */
function tower() {
    const model = new BlockAssembly()
    const glass = [0x193966, 0x1b5286, 0x176c98, 0x198fae, 0x17aeb8, 0x2ecac2]
    model.block('Plinth', 0x243b59, [36, 32, 2], [0, 0, 1])
    model.block('Lobby', 0xffaa38, [24, 21, 3], [0, 0, 3.5])
    const floors = 24
    const rotation = (Math.PI * 3) / 4
    for (let i = 0; i <= floors; i++) {
        const t = i / floors
        const turn = rotation * t
        const width = 32 - 11 * Math.sin(Math.PI * t)
        const depth = 0.8 * width
        const z = 5 + i * 2.5
        model.block('Terrace', i % 8 ? 0xd4eafa : 0xffb335, [width, depth, 0.6], [0, 0, z + 0.3], turn)
        if (i < floors) {
            model.block('Glass', glass[Math.floor(t * glass.length)], [width - 4, depth - 4, 1.9], [0, 0, z + 1.55], turn)
        }
    }
    model.block('Lookout', 0x193966, [19, 14, 3], [0, 0, 67.1], rotation)
    model.block('Roof', 0xd4eafa, [22, 17, 0.9], [0, 0, 69.05], rotation)
    model.block('Beacon', 0xffaa38, [1.2, 1.2, 7], [5, 0, 73], rotation)
    return model.model('Helix Tower')
}

/**
 * Surround a pitched impeller with a segmented nacelle and a fluted bore.
 * @returns {{name:string, file:string, data:string}} Turbine viewed from the inlet along negative Z.
 */
function turbine() {
    const model = new BlockAssembly()
    const sectors = 24
    const step = (2 * Math.PI) / sectors
    // At each inner radius use the polygon side length so adjacent housing segments meet along their inner edges.
    const span = 2 * Math.tan(step / 2)
    for (let i = 0; i < sectors; i++) {
        const turn = i * step
        model.block('Casing', i % 6 ? 0x215589 : 0x13babc, [4, 30 * span, 14], [32, 0, 0], turn)
        model.block('Intake', 0xbad8ec, [5, 29.5 * span, 1.4], [32, 0, 7.7], turn)
        model.block('Hub', 0xffac27, [4, 6 * span, 13], [8, 0, 0], turn)
        // Turning the blade frame by a quarter turn aligns its Y axis with the inward radial direction.
        const blade = turn + Math.PI / 2
        model.block('Vane', i % 2 ? 0x28c9c4 : 0x49a8ed, [7, 18.2, 1], [0, -19.1, 0], blade, 1.36)
        model.block('Tip', 0xffb938, [7, 1.2, 1], [0, -28.8, 0], blade, 1.36)
    }
    return model.model('Axial Turbine')
}

/**
 * Sweep square frames around a circular spine. Three quarter turns bring the square back into registration at the seam.
 * @returns {{name:string, file:string, data:string}} Kinetic sculpture centered on the origin.
 */
function orbit() {
    const model = new BlockAssembly()
    const colors = [0x745be9, 0xb455e1, 0xec5c9c, 0xff7954, 0xffac39, 0xffd566, 0xffac39, 0xff7954, 0xec5c9c, 0xb455e1]
    const count = 30
    for (let i = 0; i < count; i++) {
        const turn = (2 * Math.PI * i) / count
        const tilt = turn * 0.75
        const color = colors[Math.floor((i * colors.length) / count)]
        for (const side of [-1, 1]) {
            model.block('Rail', color, [22, 3, 2], [0, 0, side * 10], turn, tilt, 29)
            model.block('Post', color, [2, 3, 18], [side * 10, 0, 0], turn, tilt, 29)
        }
    }
    return model.model('Solar Orbit')
}

/**
 * Generate the original IGES examples for the web gallery without filesystem access.
 * @returns {{name:string, file:string, data:string}[]} Independent ASCII exchange files in display order.
 */
export function igesModels() {
    return [orbit(), turbine(), tower()]
}
