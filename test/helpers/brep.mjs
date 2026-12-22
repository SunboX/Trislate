/**
 * Writes a rigid placement as three rows of a 3×4 affine matrix.
 * @param {number[]} placement XYZ translation followed by optional quarter turns around Z.
 * @returns {string} A directly defined location with an exact orthogonal basis.
 */
function locationRecord([x, y, z, turns = 0]) {
    const angle = ((turns % 4) + 4) % 4
    const cosine = [1, 0, -1, 0][angle]
    const sine = [0, 1, 0, -1][angle]
    return `1\n${cosine} ${-sine} 0 ${x}\n${sine} ${cosine} 0 ${y}\n0 0 1 ${z}`
}

/**
 * Builds a text BREP assembly from repeated occurrences of a shared solid.
 * Adjacent faces reuse the same edge and its topological endpoints.
 * @param {object} [options={}] Geometry and occurrence data.
 * @param {number[]} [options.size=[2,3,4]] Positive XYZ lengths for a rectangular solid.
 * @param {{radius: number, height: number}} [options.cylinder] Generate a cylindrical solid when provided.
 * @param {(number[]|null)[]} [options.placements=[[1,2,3],[6,-4,2]]] XYZ offsets with optional quarter turns, or null for no placement.
 * @param {boolean} [options.nested=true] Wrap the solid in a reusable subcompound.
 * @param {number[]} [options.offset] Optional local placement inside the subcompound.
 * @param {number[][]} [options.rootTransform] Ordered pairs of location number and exponent for the root.
 * @returns {Uint8Array} Encoded version 1 boundary representation.
 */
export function buildBrepFixture({
    size = [2, 3, 4],
    cylinder,
    placements = [
        [1, 2, 3],
        [6, -4, 2]
    ],
    nested = true,
    offset,
    rootTransform
} = {}) {
    const locations = []
    const positions = placements.map((placement) => (placement === null ? 0 : locations.push(locationRecord(placement))))
    const pcurves = []
    const curves = []
    const surfaces = []
    const shapes = []

    /**
     * Keeps signed, one-based references until the final record count is known.
     * @param {string} body Shape kind, geometry and flags.
     * @param {number[]} [children=[]] Signed insertion indices in traversal order.
     * @param {number[]} [positions=[]] Location per child, defaulting to identity.
     * @returns {number} One-based insertion index.
     */
    function add(body, children = [], positions = []) {
        return shapes.push({ body, children, positions })
    }

    /**
     * Bounds a face with a single oriented wire.
     * @param {number} surface One-based support surface index.
     * @param {number[]} edges Signed edges in traversal order.
     * @returns {number} Insertion index of the face.
     */
    function addFace(surface, edges) {
        const wire = add('Wi\n\n0101100', edges)
        return add(`Fa\n0 1e-7 ${surface} 0\n\n0111000`, [wire])
    }

    /**
     * Generates six planes from the three axis-aligned pairs of box sides.
     * @returns {number[]} Signed face indices with outward shell orientation.
     */
    function boxFaces() {
        const axes = [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1]
        ]
        const corners = Array.from({ length: 8 }, (_, id) => size.map((length, axis) => (id & (1 << axis) ? length : 0)))
        const vertices = corners.map((point) => add(`Ve\n1e-7\n${point.join(' ')}\n0 0\n\n0101101`))
        const edges = new Map()
        for (const [axis, direction] of axes.entries()) {
            for (const [start, point] of corners.entries()) {
                const end = start | (1 << axis)
                if (start === end) {
                    continue
                }
                const curve = curves.push(`1 ${point.join(' ')} ${direction.join(' ')}`)
                const edge = add(`Ed\n1e-7 1 1 0\n1 ${curve} 0 0 ${size[axis]}\n0\n\n0101000`, [vertices[start], -vertices[end]])
                edges.set(start * corners.length + end, edge)
                edges.set(end * corners.length + start, -edge)
            }
        }

        const faces = []
        for (const [axis, normal] of axes.entries()) {
            const u = (axis + 1) % 3
            const v = (axis + 2) % 3
            for (const high of [false, true]) {
                const start = high ? 1 << axis : 0
                const loop = [start, start | (1 << u), start | (1 << u) | (1 << v), start | (1 << v)]
                const uses = loop.map((a, i) => edges.get(a * corners.length + loop[(i + 1) % loop.length]))
                const plane = surfaces.push([1, ...corners[start], ...normal, ...axes[u], ...axes[v]].join(' '))
                const face = addFace(plane, uses)
                // Both supports point along the positive axis. Reverse only the low face in the shell.
                faces.push(high ? face : -face)
            }
        }
        return faces
    }

    /**
     * Shares both circular rims with the caps and uses one seam edge twice.
     * @param {{radius: number, height: number}} dimensions Positive radius and axial length.
     * @returns {number[]} Signed indices for the lateral surface and both planar caps.
     */
    function cylinderFaces({ radius, height }) {
        const turn = 2 * Math.PI
        const frames = [0, height].map((z) => `0 0 ${z} 0 0 1 1 0 0 0 1 0`)
        const side = surfaces.push(`2 ${frames[0]} ${radius}`)
        const vertices = [0, height].map((z) => add(`Ve\n1e-7\n${radius} 0 ${z}\n0 0\n\n0101101`))
        const rims = vertices.map((vertex, i) => {
            const circle = curves.push(`2 ${frames[i]} ${radius}`)
            const trim = pcurves.push(`1 0 ${i * height} 1 0`)
            const range = `0 0 ${turn}`
            return add(`Ed\n1e-7 1 1 0\n1 ${circle} ${range}\n2 ${trim} ${side} ${range}\n0\n\n0101000`, [vertex, -vertex])
        })
        const line = curves.push(`1 ${radius} 0 0 0 0 1`)
        // One spatial line has two traces at opposite ends of the periodic parameter interval.
        const end = pcurves.push(`1 ${turn} 0 0 1`)
        const start = pcurves.push('1 0 0 0 1')
        const seam = add(`Ed\n1e-7 1 1 0\n1 ${line} 0 0 ${height}\n3 ${end} ${start} CN ${side} 0 0 ${height}\n0\n\n0101000`, [
            vertices[0],
            -vertices[1]
        ])
        return [
            addFace(side, [rims[0], seam, -rims[1], -seam]),
            -addFace(surfaces.push(`1 ${frames[0]}`), [rims[0]]),
            addFace(surfaces.push(`1 ${frames[1]}`), [rims[1]])
        ]
    }

    const faces = cylinder ? cylinderFaces(cylinder) : boxFaces()
    const shell = add('Sh\n\n0101100', faces)
    const solid = add('So\n\n0100000', [shell])
    const member = nested ? add('Co\n\n0100000', [solid], [offset ? locations.push(locationRecord(offset)) : 0]) : solid
    add(
        'Co\n\n1100000',
        placements.map(() => member),
        positions
    )
    const rootLocation = rootTransform ? locations.push(`2 ${rootTransform.flat().join(' ')} 0`) : 0

    const records = shapes.map(({ body, children, positions }) => {
        // The format numbers the final shape first, with its dependencies following in reverse order.
        const links = children.map((ref, i) => `${ref > 0 ? '+' : '-'}${shapes.length + 1 - Math.abs(ref)} ${positions[i] ?? 0}`)
        return `${body}\n${[...links, '*'].join(' ')}`
    })
    return new TextEncoder().encode(
        [
            'DBRep_DrawableShape',
            '',
            'CASCADE Topology V1, (c) Matra-Datavision',
            `Locations ${locations.length}`,
            ...locations,
            `Curve2ds ${pcurves.length}`,
            ...pcurves,
            `Curves ${curves.length}`,
            ...curves,
            'Polygon3D 0',
            'PolygonOnTriangulations 0',
            `Surfaces ${surfaces.length}`,
            ...surfaces,
            'Triangulations 0',
            '',
            `TShapes ${records.length}`,
            ...records,
            '',
            `+1 ${rootLocation}`,
            ''
        ].join('\n')
    )
}
