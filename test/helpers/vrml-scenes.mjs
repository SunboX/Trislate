// Standalone VRML test scenes use Cartesian coordinates in metres and rotations in radians.

const turn = Math.PI * 2
const ocean = '0.08 0.39 0.53'
const mint = '0.22 0.73 0.61'
const coral = '0.94 0.35 0.22'
const honey = '0.98 0.68 0.19'
const slate = '0.26 0.30 0.44'

/**
 * Formats the numeric components of a VRML field.
 * @param {number[]} values Coordinates, scale or axis and angle.
 * @returns {string} Space-separated components rounded to six decimal places.
 */
function tuple(values) {
    return values.map((value) => String(Math.round(value * 1e6) / 1e6)).join(' ')
}

/**
 * Sample a surface along two axes. Closed directions share seam vertices.
 * @param {number} columns Number of cells around or across the surface.
 * @param {number} bands Number of cells along the second direction.
 * @param {'solid' | 'loop' | 'sheet'} kind End caps, two closed axes or two open axes.
 * @param {(u: number, v: number) => [number, number, number]} point Position at normalized parameters.
 * @param {boolean} [triangles] Split cells along the rising diagonal. Defaults to quadrilaterals.
 * @returns {string} IndexedFaceSet with outward winding and optional convex caps.
 */
function surface(columns, bands, kind, point, triangles = false) {
    const stride = kind === 'sheet' ? columns + 1 : columns
    const rows = kind === 'loop' ? bands : bands + 1
    const positions = []
    const faces = []
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < stride; col++) {
            positions.push(tuple(point(col / columns, row / bands)))
        }
    }
    for (let row = 0; row < bands; row++) {
        const lower = row * stride
        const upper = ((row + 1) % rows) * stride
        for (let col = 0; col < columns; col++) {
            const next = (col + 1) % stride
            const a = lower + col
            const b = lower + next
            const c = upper + next
            const d = upper + col
            if (triangles) {
                faces.push([a, b, c], [a, c, d])
            } else {
                faces.push([a, b, c, d])
            }
        }
    }
    if (kind === 'solid') {
        faces.push(Array.from({ length: columns }, (_, i) => columns - 1 - i))
        faces.push(Array.from({ length: columns }, (_, i) => bands * stride + i))
    }
    return `IndexedFaceSet {
    solid ${kind === 'sheet' ? 'FALSE' : 'TRUE'}
    coord Coordinate { point [
      ${positions.join(',\n      ')}
    ] }
    coordIndex [
      ${faces.map((face) => face.join(' ') + ' -1').join(',\n      ')}
    ]
  }`
}

/**
 * Converts an angle and a height to a point on a vertical cylinder.
 * @param {number} angle Angle in radians around the positive Y axis.
 * @param {number} radius Horizontal distance from the Y axis.
 * @param {number} y Vertical position.
 * @returns {[number, number, number]} Cartesian coordinates in a right-handed frame.
 */
function polar(angle, radius, y) {
    return [radius * Math.cos(angle), y, -radius * Math.sin(angle)]
}

/**
 * Builds a solid from two horizontal regular polygons.
 * @param {number} sides Number of polygon edges per cap.
 * @param {number} base Lower radius.
 * @param {number} height Distance between caps.
 * @param {number} [top] Upper radius, which defaults to the lower radius.
 * @returns {string} Centered polygonal prism or frustum with planar sides.
 */
function prism(sides, base, height, top = base) {
    return surface(sides, 1, 'solid', (u, v) => polar(turn * u, v === 0 ? base : top, height * (v - 0.5)))
}

/**
 * Joins two concentric walls with planar annular strips.
 * @param {number} radius Outer radius of the annulus.
 * @param {number} width Radial wall thickness.
 * @param {number} height Axial wall height.
 * @returns {string} Annular band with a rectangular cross section.
 */
function ring(radius, width, height) {
    return surface(32, 4, 'loop', (u, v) =>
        polar(turn * u, v < 0.5 ? radius : radius - width, (v === 0.25 || v === 0.5 ? 0.5 : -0.5) * height)
    )
}

/**
 * Samples both periodic directions of a torus.
 * @param {number} around Segments around the main circle.
 * @param {number} across Segments around the tube.
 * @returns {string} Toroidal mesh with two periodic directions.
 */
function torus(around, across) {
    return surface(around, across, 'loop', (u, v) => polar(turn * u, 1.6 + 0.42 * Math.cos(turn * v), 0.42 * Math.sin(turn * v)), true)
}

/**
 * Applies a diffuse material to one mesh.
 * @param {string} geometry IndexedFaceSet node.
 * @param {string} color Three diffuse color components.
 * @returns {string} Flat-colored Shape node.
 */
function shape(geometry, color) {
    return `Shape {
  appearance Appearance { material Material { diffuseColor ${color} } }
  geometry ${geometry}
}`
}

/**
 * Places child nodes in the coordinate system of a parent transform.
 * @param {string} nodes Child nodes or a shape reference.
 * @param {[number, number, number]} translation Offset in parent coordinates.
 * @param {number[]} [rotation] Unit axis and angle in radians, defaulting to zero rotation.
 * @param {[number, number, number]} [scale] Positive scale along each local axis, defaulting to unit scale.
 * @returns {string} Transform containing the children.
 */
function place(nodes, translation, rotation = [0, 1, 0, 0], scale = [1, 1, 1]) {
    return `Transform {
  translation ${tuple(translation)}
  rotation ${tuple(rotation)}
  scale ${tuple(scale)}
  children [
${nodes}
  ]
}`
}

/**
 * Arranges sibling nodes at uniform angular intervals.
 * @param {number} count Number of placements.
 * @param {(i: number, angle: number) => string} make Node at an index and evenly spaced angle.
 * @returns {string} Sibling nodes in stable index order.
 */
function repeat(count, make) {
    return Array.from({ length: count }, (_, i) => make(i, (turn * i) / count)).join('\n')
}

/**
 * Defines a shape once and reuses it at each subsequent placement.
 * @param {string} name Unique identifier in the scene.
 * @param {string} prototype Shape to define at the first placement.
 * @param {number} count Total number of occurrences, including the definition.
 * @param {(node: string, i: number, angle: number) => string} arrange Placement of each occurrence.
 * @returns {string} One DEF and subsequent USE instances in individual transforms.
 */
function instances(name, prototype, count, arrange) {
    return repeat(count, (i, angle) => arrange(i === 0 ? `DEF ${name} ${prototype}` : `USE ${name}`, i, angle))
}

/**
 * Generates mesh, placement and repetition fixtures from geometric primitives.
 * @returns {Map<string, string>} Original standalone VRML scenes keyed by basename.
 */
export function buildVrmlScenes() {
    const scenes = new Map()
    /**
     * Wraps one scene in a complete VRML 2 document.
     * @param {string} name Scene name without the .wrl extension.
     * @param {...string} nodes Top-level nodes in drawing order.
     * @returns {void} Stores the complete scene including header and final newline.
     */
    function add(name, ...nodes) {
        scenes.set(`${name}.wrl`, `#VRML V2.0 utf8\n\n${nodes.join('\n')}\n`)
    }

    add('hexagonal-prism', shape(prism(6, 1.2, 1.8), ocean))
    add('taper-pair', place(shape(prism(8, 1, 2.4, 0.45), coral), [-1.12, 0, 0]), place(shape(prism(8, 0.45, 2.4, 1), mint), [1.12, 0, 0]))
    add(
        'stepped-tower',
        repeat(5, (i) => place(shape(prism(12, 1.8 - 0.28 * i, 0.47), i % 2 ? honey : slate), [0, (i - 2) * 0.5, 0]))
    )
    add(
        'concentric-bands',
        repeat(4, (i) => shape(ring(0.55 + 0.46 * i, 0.3, 1.2 - 0.25 * i), [mint, ocean, coral, honey][i]))
    )
    add(
        'crossed-beams',
        repeat(3, (i) =>
            place(
                place(shape(prism(4, 1, 0.3), [ocean, honey, coral][i]), [0, 0, 0], [0, 1, 0, turn / 8]),
                [0, (i - 1) * 0.36, 0],
                [0, 1, 0, (turn * i) / 6],
                [3, 1, 0.45]
            )
        )
    )
    add(
        'radial-pillars',
        shape(prism(10, 0.9, 0.75), slate),
        instances('Pillar', shape(prism(5, 0.32, 1.2, 0.19), honey), 14, (node, i, angle) =>
            place(node, polar(angle, 2, 0), [0, 1, 0, angle])
        )
    )
    add(
        'nested-orbits',
        shape(ring(1.65, 0.12, 0.1), ocean),
        instances('Satellite', shape(prism(6, 0.22, 0.45), coral), 12, (node, i, angle) =>
            place(place(node, [i % 2 ? 1.17 : 2.04, 0, 0], [1, 0, 0, 0.4]), [0, 0, 0], [0, 1, 0, angle])
        )
    )
    add(
        'tilted-rings',
        repeat(4, (i) => place(shape(ring(1 + i * 0.42, 0.16, 0.2), [honey, slate, mint, coral][i]), [0, 0, 0], [1, 0, 0, i * 0.72]))
    )
    add(
        'hexagonal-grid',
        instances('Tile', shape(prism(6, 0.5, 0.17), mint), 35, (node, i) =>
            place(node, [((i % 7) - 3) * 0.8, 0, (Math.floor(i / 7) - 2 + 0.5 * ((i % 7) % 2)) * 0.924])
        )
    )
    add(
        'scaled-grid',
        instances('Post', shape(prism(8, 0.28, 1), ocean), 49, (node, i) => {
            const x = (i % 7) - 3
            const z = Math.floor(i / 7) - 3
            const height = 0.45 + 2.8 / (1 + 0.5 * (x * x + z * z))
            return place(node, [x * 0.7, height / 2, z * 0.7], [0, 1, 0, turn / 16], [1, height, 1])
        })
    )
    add(
        'sine-ribbon',
        shape(
            surface(36, 3, 'sheet', (u, v) => [6 * u - 3, 0.64 * Math.sin(2 * turn * u) + 0.36 * (v - 0.5), 0.8 - 1.6 * v]),
            coral
        )
    )
    add(
        'layered-waves',
        repeat(3, (i) =>
            shape(
                surface(
                    20,
                    16,
                    'sheet',
                    (u, v) => [4 * u - 2, i - 1 + 0.33 * Math.cos(turn * u + i) * Math.sin(turn * v), 2 - 4 * v],
                    true
                ),
                [ocean, mint, honey][i]
            )
        )
    )
    add(
        'twisted-column',
        shape(
            surface(5, 32, 'solid', (u, v) => polar(turn * (u + 0.35 * v), 0.86, 4 * v - 2), true),
            mint
        )
    )
    add(
        'spiral-stairs',
        shape(prism(16, 0.29, 4.6), slate),
        instances('Step', shape(prism(4, 1, 0.11), honey), 24, (node, i, angle) =>
            place(
                place(node, [0, 0, 0], [0, 1, 0, turn / 8]),
                polar(angle * 1.5, 1.25, 0.18 * (i - 11.5)),
                [0, 1, 0, angle * 1.5],
                [1.23, 1, 0.32]
            )
        )
    )
    add(
        'fluted-vessel',
        shape(
            surface(
                72,
                24,
                'solid',
                (u, v) => polar(turn * u, 0.62 + Math.sin(Math.PI * v) * (0.52 + 0.13 * Math.cos(9 * turn * u)), 3 * v - 1.5),
                true
            ),
            coral
        )
    )
    add('faceted-torus', shape(torus(18, 8), honey))
    add('dense-torus', shape(torus(160, 48), ocean))
    add(
        'dense-wave',
        shape(
            surface(128, 96, 'sheet', (u, v) => [6 * u - 3, 0.52 * Math.cos(3 * turn * u) * Math.sin(2 * turn * v), 2 - 4 * v], true),
            mint
        )
    )
    add(
        'dense-array',
        instances('Spindle', shape(prism(24, 0.18, 0.75, 0.08), slate), 400, (node, i) =>
            place(node, [((i % 20) - 9.5) * 0.46, 0.34 * Math.sin(i * 0.44), (Math.floor(i / 20) - 9.5) * 0.46])
        )
    )
    return scenes
}
