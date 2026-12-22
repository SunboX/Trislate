const turn = 2 * Math.PI
const quarter = turn / 4

/** Writes one assembly in model units with analytic faces and rigidly placed components. */
class Assembly {
    #locations = []
    #pcurves = []
    #curves = []
    #surfaces = []
    #shapes = []

    /**
     * Stores a shape with signed, one-based references to earlier definitions.
     * @param {string} body Shape kind, geometry and flags.
     * @param {number[]} [children=[]] Oriented uses in traversal order.
     * @param {number[]} [locations=[]] Optional placement indices parallel to the child list.
     * @returns {number} Definition index in insertion order.
     */
    #shape(body, children = [], locations = []) {
        return this.#shapes.push({ body, children, locations })
    }

    /**
     * @param {number[]} point XYZ coordinates.
     * @returns {number} Vertex shared by all incident edges.
     */
    #vertex(point) {
        return this.#shape(`Ve\n1e-7\n${point.join(' ')}\n0 0\n\n0101101`)
    }

    /**
     * Records a curve interval with signed endpoints and any associated surface traces.
     * @param {number} a First vertex.
     * @param {number} b Last vertex, equal to a for a complete circle.
     * @param {string} curve Spatial curve definition.
     * @param {number} extent Final parameter measured from zero.
     * @param {string} [trace=''] Optional parameter-space curve reference without the range.
     * @returns {number} Edge shared between two oriented face boundaries.
     */
    #edge(a, b, curve, extent, trace = '') {
        const range = `0 0 ${extent}\n`
        const records = `1 ${this.#curves.push(curve)} ${range}` + (trace ? `${trace} ${range}` : '')
        return this.#shape(`Ed\n1e-7 1 1 0\n${records}0\n\n0101000`, [a, -b])
    }

    /**
     * @param {number} surface Supporting surface index.
     * @param {number[][]} loops Signed edges per wire, exterior first, in the support's orientation.
     * @returns {number} Trimmed face index.
     */
    #face(surface, loops) {
        const wires = loops.map((edges) => this.#shape('Wi\n\n0101100', edges))
        return this.#shape(`Fa\n0 1e-7 ${surface} 0\n\n0111000`, wires)
    }

    /**
     * @param {number[]} faces Oriented faces with two uses of every edge.
     * @returns {number} Reusable solid definition.
     */
    #solid(faces) {
        const shell = this.#shape('Sh\n\n0101100', faces)
        return this.#shape('So\n\n0100000', [shell])
    }

    /**
     * Turns a solid or hollow cylinder about the local Z axis, starting at Z = 0.
     * @param {number} radius Outside radius.
     * @param {number} height Positive axial distance.
     * @param {number} [bore=0] Inside radius, zero for a solid cylinder.
     * @returns {number} Cylinder or sleeve definition.
     */
    cylinder(radius, height, bore = 0) {
        const frames = [0, height].map((z) => `0 0 ${z} 0 0 1 1 0 0 0 1 0`)
        const caps = [[], []]
        const faces = []
        for (const r of bore ? [radius, bore] : [radius]) {
            const sign = r === radius ? 1 : -1
            const side = this.#surfaces.push(`2 ${frames[0]} ${r}`)
            const vertices = [0, height].map((z) => this.#vertex([r, 0, z]))
            const rims = vertices.map((vertex, i) => {
                const uv = this.#pcurves.push(`1 0 ${i * height} 1 0`)
                const rim = this.#edge(vertex, vertex, `2 ${frames[i]} ${r}`, turn, `2 ${uv} ${side}`)
                caps[i].push([sign * rim])
                return rim
            })
            // The same axial edge closes both ends of a periodic face in UV space.
            const end = this.#pcurves.push(`1 ${turn} 0 0 1`)
            const start = this.#pcurves.push('1 0 0 0 1')
            const seam = this.#edge(vertices[0], vertices[1], `1 ${r} 0 0 0 0 1`, height, `3 ${end} ${start} CN ${side}`)
            faces.push(sign * this.#face(side, [[rims[0], seam, -rims[1], -seam]]))
        }
        for (const [i, frame] of frames.entries()) {
            const face = this.#face(this.#surfaces.push(`1 ${frame}`), caps[i])
            faces.push(i === 0 ? -face : face)
        }
        return this.#solid(faces)
    }

    /**
     * Extrudes an outline from Z = 0 to a parallel cap, sharing the longitudinal edges.
     * @param {number[][]} outline Counterclockwise XY points without a duplicate endpoint.
     * @param {number} thickness Positive distance along Z.
     * @returns {number} Prismatic solid definition.
     */
    prism(outline, thickness) {
        const vertices = [0, thickness].map((z) => outline.map(([x, y]) => this.#vertex([x, y, z])))
        const sides = outline.map(([x, y], i) => this.#edge(vertices[0][i], vertices[1][i], `1 ${x} ${y} 0 0 0 1`, thickness))
        const caps = [[], []]
        const faces = outline.map(([x, y], i) => {
            const next = (i + 1) % outline.length
            const [dx, dy] = [outline[next][0] - x, outline[next][1] - y]
            const length = Math.hypot(dx, dy)
            const [u, v] = [dx / length, dy / length]
            const rims = [0, thickness].map((z, j) => {
                const edge = this.#edge(vertices[j][i], vertices[j][next], `1 ${x} ${y} ${z} ${u} ${v} 0`, length)
                caps[j].push(edge)
                return edge
            })
            // U follows the outline, V points up, hence U × V points outside.
            const plane = this.#surfaces.push(`1 ${x} ${y} 0 ${v} ${-u} 0 ${u} ${v} 0 0 0 1`)
            return this.#face(plane, [[rims[0], sides[next], -rims[1], -sides[i]]])
        })
        for (const [i, z] of [0, thickness].entries()) {
            const plane = this.#surfaces.push(`1 0 0 ${z} 0 0 1 1 0 0 0 1 0`)
            const face = this.#face(plane, [caps[i]])
            faces.push(i === 0 ? -face : face)
        }
        return this.#solid(faces)
    }

    /**
     * Places an occurrence by rotating about X, then Y, then Z before translation.
     * @param {number} shape Solid or compound definition.
     * @param {number} [x=0] Parent-frame X coordinate.
     * @param {number} [y=0] Parent-frame Y coordinate.
     * @param {number} [z=0] Parent-frame Z coordinate.
     * @param {number} [yaw=0] Rotation about Z in radians.
     * @param {number} [pitch=0] Rotation about Y in radians.
     * @param {number} [roll=0] Rotation about X in radians.
     * @returns {{shape: number, location: number}} Component use in the parent assembly.
     */
    at(shape, x = 0, y = 0, z = 0, yaw = 0, pitch = 0, roll = 0) {
        if (!x && !y && !z && !yaw && !pitch && !roll) {
            return { shape, location: 0 }
        }
        const [cx, cy, cz] = [roll, pitch, yaw].map(Math.cos)
        const [sx, sy, sz] = [roll, pitch, yaw].map(Math.sin)
        const rows = [
            [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, x],
            [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, y],
            [-sy, cy * sx, cy * cx, z]
        ]
        const matrix = rows.map((row) => row.map((value) => Number(value.toFixed(12))).join(' ')).join('\n')
        return { shape, location: this.#locations.push(`1\n${matrix}`) }
    }

    /**
     * @param {{shape: number, location: number}[]} parts Occurrences in one local frame.
     * @returns {number} Reusable subassembly definition.
     */
    group(parts) {
        return this.#shape(
            'Co\n\n0100000',
            parts.map((part) => part.shape),
            parts.map((part) => part.location)
        )
    }

    /**
     * @param {number} shape One complete sector, including any radial offset.
     * @param {number} count Number of equally spaced copies about local Z.
     * @returns {number} Reusable circular pattern.
     */
    pattern(shape, count) {
        return this.group(Array.from({ length: count }, (_, i) => this.at(shape, 0, 0, 0, (i * turn) / count)))
    }

    /**
     * Closes the assembly with one final compound and serializes its definition tables.
     * @param {{shape: number, location: number}[]} parts Top-level occurrences.
     * @returns {string} ASCII BREP with reverse-numbered shape references.
     */
    finish(parts) {
        this.group(parts)
        const records = this.#shapes.map(({ body, children, locations }) => {
            const uses = children.map((ref, i) => `${ref > 0 ? '+' : '-'}${this.#shapes.length + 1 - Math.abs(ref)} ${locations[i] ?? 0}`)
            return `${body}\n${[...uses, '*'].join(' ')}`
        })
        return [
            'CASCADE Topology V1',
            `Locations ${this.#locations.length}`,
            ...this.#locations,
            `Curve2ds ${this.#pcurves.length}`,
            ...this.#pcurves,
            `Curves ${this.#curves.length}`,
            ...this.#curves,
            'Polygon3D 0',
            'PolygonOnTriangulations 0',
            `Surfaces ${this.#surfaces.length}`,
            ...this.#surfaces,
            'Triangulations 0',
            `TShapes ${records.length}`,
            ...records,
            '+1 0',
            ''
        ].join('\n')
    }
}

/**
 * Builds a seven-cylinder engine with a flanged crankcase, finned barrels and paired pushrods.
 * @returns {string} Assembly looking down the propeller shaft from positive Z.
 */
function radialEngine() {
    const a = new Assembly()
    const coolingFin = a.cylinder(13, 1.15, 9.5)
    const rocker = a.cylinder(5.5, 6)
    const rod = a.cylinder(1.35, 44)
    const socket = a.cylinder(2.35, 6)
    const guide = a.cylinder(3.2, 10)
    const headBolt = a.cylinder(2.2, 1.8)
    const bank = [
        a.at(a.cylinder(12.5, 5), 27, 0, 0, 0, quarter),
        a.at(a.cylinder(9.5, 29), 32, 0, 0, 0, quarter),
        a.at(a.cylinder(13.5, 5), 61, 0, 0, 0, quarter)
    ]
    for (let i = 0; i < 11; i++) {
        bank.push(a.at(coolingFin, 33 + i * 2.5, 0, 0, 0, quarter))
    }
    for (const y of [-6, 6]) {
        bank.push(
            a.at(rocker, 63, y, 4, 0, quarter),
            a.at(headBolt, 69, y, 4, 0, quarter),
            a.at(rod, 20, y, 16, 0, quarter),
            a.at(socket, 22, y, 16, 0, quarter),
            a.at(guide, 64, y, 8)
        )
    }
    const caseBolt = a.group([a.at(a.cylinder(1.5, 2.5), 26, 0, 16)])
    const shaftBolt = a.group([a.at(a.cylinder(1.25, 2), 11, 0, 25)])
    return a.finish([
        a.at(a.pattern(a.group(bank), 7), 0, 0, 0, quarter),
        a.at(a.cylinder(30, 32), 0, 0, -16),
        a.at(a.cylinder(26, 4), 0, 0, -20),
        a.at(a.cylinder(22, 5), 0, 0, 16),
        a.at(a.cylinder(18, 2), 0, 0, 21),
        a.at(a.cylinder(14, 2), 0, 0, 23),
        a.at(a.cylinder(8, 8, 3.5), 0, 0, 25),
        a.at(a.pattern(caseBolt, 14), 0, 0, 0, quarter),
        a.at(a.pattern(shaftBolt, 8))
    ])
}

/**
 * Suspends a spoked flywheel inside nested gimbals over a stepped pedestal.
 * @returns {string} Gyroscope with the pedestal in the XY plane and Z up.
 */
function gyroscope() {
    const a = new Assembly()
    const spoke = a.group([a.at(a.cylinder(1.8, 18), 6, 0, 0, 0, quarter)])
    const rotor = a.group([
        a.at(a.cylinder(28, 12, 23), 0, 0, -6),
        a.at(a.cylinder(7, 16, 2.5), 0, 0, -8),
        a.at(a.cylinder(2.5, 67), 0, 0, -33.5),
        a.at(a.pattern(spoke, 8))
    ])
    // The flywheel axle spans the inner hoop along Y. Its pivots lie on the perpendicular X axis.
    const bearing = a.group([a.at(a.cylinder(4, 5), 31, 0, 0, 0, quarter), a.at(a.cylinder(2.5, 5), 36, 0, 0, 0, quarter)])
    const inner = a.group([a.at(a.cylinder(34, 6, 31), 0, 0, -3), a.at(a.pattern(bearing, 2)), a.at(rotor, 0, 0, 0, 0, 0, quarter)])
    const outer = a.group([a.at(a.cylinder(42, 7, 39), 0, 0, -3.5), a.at(inner, 0, 0, 0, quarter, 0, -0.75)])
    const post = a.group([
        a.at(a.cylinder(3.5, 49), 50, 0, -52),
        a.at(a.cylinder(6, 5), 50, 0, -52),
        a.at(a.cylinder(5, 3), 50, 0, -47),
        a.at(a.cylinder(6, 10), 45, 0, 0, 0, quarter),
        a.at(a.cylinder(3, 18), 39, 0, 0, 0, quarter),
        a.at(a.cylinder(4.5, 2), 56, 0, 0, 0, quarter)
    ])
    const foot = a.group([a.at(a.cylinder(5.5, 4), 47, 0, -63)])
    const longMark = a.prism(
        [
            [32, -0.8],
            [41, -0.8],
            [41, 0.8],
            [32, 0.8]
        ],
        1
    )
    const shortMark = a.prism(
        [
            [37, -0.4],
            [41, -0.4],
            [41, 0.4],
            [37, 0.4]
        ],
        1
    )
    const scale = a.group([a.at(longMark), ...[1, 2, 3, 4].map((i) => a.at(shortMark, 0, 0, 0, (i * turn) / 60))])
    return a.finish([
        a.at(outer, 0, 0, 0, 0, 0, 0.94),
        a.at(a.pattern(post, 2)),
        a.at(a.cylinder(58, 4), 0, 0, -59),
        a.at(a.cylinder(56, 3), 0, 0, -55),
        a.at(a.cylinder(42, 1, 31), 0, 0, -52),
        a.at(a.pattern(scale, 12), 0, 0, -51),
        a.at(a.pattern(foot, 4), 0, 0, 0, turn / 8)
    ])
}

/**
 * Mounts two staggered rows of pitched, swept blades on a hollow shaft.
 * @returns {string} Compressor assembly with the large intake rotor at positive Z.
 */
function compressorRotor() {
    const a = new Assembly()
    // Increasing chord toward the tip follows the growing pitch between adjacent blades.
    const blade = a.prism(
        [
            [18, -2.5],
            [34, -2],
            [52, 4],
            [59, 9],
            [56, 21],
            [45, 12],
            [31, 5],
            [18, 2.5]
        ],
        1.5
    )
    const disk = a.group([
        a.at(a.cylinder(20, 18, 7), 0, 0, -7),
        a.at(a.cylinder(22, 2, 7), 0, 0, 11),
        a.at(a.pattern(a.group([a.at(blade, 0, 0, 0, 0, 0, 0.68)]), 20))
    ])
    const stud = a.group([a.at(a.cylinder(1.35, 2), 18, 0, 23)])
    return a.finish([
        a.at(disk, 0, 0, 10),
        a.at(disk, 0, 0, -15, turn / 40),
        a.at(a.cylinder(7, 64, 4), 0, 0, -32),
        a.at(a.cylinder(16, 5, 7), 0, 0, -2),
        a.at(a.cylinder(14, 4, 7), 0, 0, 23),
        a.at(a.cylinder(10, 2, 7), 0, 0, 27),
        a.at(a.pattern(stud, 12))
    ])
}

/**
 * Generates the public ASCII BREP gallery entirely from original geometry.
 * @returns {Array<{name: string, file: string, data: string}>} Display names, relative filenames and complete model text.
 */
export function brepModels() {
    return [
        { name: 'Radial engine', file: 'radial-engine.brep', data: radialEngine() },
        { name: 'Gyroscope', file: 'gyroscope.brep', data: gyroscope() },
        { name: 'Compressor rotor', file: 'compressor-rotor.brep', data: compressorRotor() }
    ]
}
