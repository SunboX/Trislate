import { BoxDocument } from '../../helpers/box.mjs'

/**
 * @typedef {{point: number[], id: string}} TrimVertex A topological vertex with its unrounded position.
 * @typedef {{origin: number[], direction: number[], magnitude: number}} ParametricLine A line in surface coordinates.
 * @typedef {{bytes: Uint8Array, faceId: number}} SingleFaceModel Encoded shape and the generated face number.
 */

/** Constructs finite analytic and polynomial supports with independently specified 3D and 2D trim lines. */
export class AnalyticLineTrimFixture {
    #doc = new BoxDocument()
    #surface
    #context = this.#doc.add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)REPRESENTATION_CONTEXT('',''))")

    /**
     * Sets up a single analytic support. An absent radius reserves the support for a tensor-product patch.
     * @param {number|null} [radius=null] Sphere radius or torus major radius in millimetres.
     * @param {number|null} [minor=null] Torus tube radius, or null for a sphere.
     */
    constructor(radius = null, minor = null) {
        if (radius !== null) {
            const frame = this.#doc.frame([0, 0, 0])
            this.#surface = this.#doc.add(
                minor === null ? `SPHERICAL_SURFACE('',${frame},${radius})` : `TOROIDAL_SURFACE('',${frame},${radius},${minor})`
            )
        }
    }

    /**
     * Creates an independent vertex even when another vertex is geometrically coincident.
     * @param {number[]} point Position in millimetres.
     * @returns {TrimVertex} Position and STEP reference.
     */
    #vertex(point) {
        return { point, id: this.#doc.add(`VERTEX_POINT('',${this.#doc.point(point)})`) }
    }

    /**
     * Appends a line without normalizing away very small vectors or invalid directions.
     * @param {number[]} origin 2D parameter or 3D Cartesian origin.
     * @param {number[]} direction Direction ratios in the same space.
     * @param {number} magnitude Length of the vector.
     * @returns {string} Line reference.
     */
    #line(origin, direction, magnitude) {
        const vector = this.#doc.add(`VECTOR('',${this.#doc.direction(direction)},${magnitude})`)
        return this.#doc.add(`LINE('',${this.#doc.point(origin)},${vector})`)
    }

    /**
     * Joins two vertices by a chord, optionally associating an independent surface parameter line.
     * @param {TrimVertex} from First vertex.
     * @param {TrimVertex} to Last vertex.
     * @param {ParametricLine|null} [uv=null] Optional 2D trim description.
     * @param {{direction?:number[],magnitude?:number}} [override={}] Explicit vector for singular or closed chords.
     * @returns {string} Edge reference.
     */
    #chord(from, to, uv = null, override = {}) {
        const delta = to.point.map((value, i) => value - from.point[i])
        const length = Math.hypot(...delta)
        const axis = override.direction ?? (length ? delta : [1, 0, 0])
        let curve = this.#line(from.point, axis, override.magnitude ?? length)
        if (uv) {
            const line = this.#line(uv.origin, uv.direction, uv.magnitude)
            const definition = this.#doc.add(`DEFINITIONAL_REPRESENTATION('',(${line}),${this.#context})`)
            const pcurve = this.#doc.add(`PCURVE('',${this.#surface},${definition})`)
            curve = this.#doc.add(`SURFACE_CURVE('',${curve},(${pcurve}),.PCURVE_S1.)`)
        }
        return this.#doc.add(`EDGE_CURVE('',${from.id},${to.id},${curve},.T.)`)
    }

    /**
     * Exports an ordered loop, optionally reversing individual occurrences or the whole bound.
     * @param {string[]} edges Edge references in source order.
     * @param {{backwards?:number[],inverted?:boolean,solid?:boolean}} [options={}] Edge indices, bound sense and shell kind.
     * @returns {SingleFaceModel} Complete product and face identity.
     */
    #finish(edges, { backwards = [], inverted = false, solid = false } = {}) {
        const uses = edges.map((edge, index) => this.#doc.add(`ORIENTED_EDGE('',*,*,${edge},.${backwards.includes(index) ? 'F' : 'T'}.)`))
        const wire = this.#doc.add(`EDGE_LOOP('',(${uses.join(',')}))`)
        const bound = this.#doc.add(inverted ? `FACE_BOUND('',${wire},.F.)` : `FACE_OUTER_BOUND('',${wire},.T.)`)
        const face = this.#doc.add(`ADVANCED_FACE('',(${bound}),${this.#surface},.T.)`)
        const shell = this.#doc.add(`${solid ? 'CLOSED_SHELL' : 'OPEN_SHELL'}('',(${face}))`)
        const body = this.#doc.add(solid ? `MANIFOLD_SOLID_BREP('',${shell})` : `SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
        const kind = solid ? 'ADVANCED_BREP_SHAPE_REPRESENTATION' : 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION'
        const shape = this.#doc.add(`${kind}('',(${body}),${this.#doc.context()})`)
        this.#doc.product('surface', shape)
        // Part 21 real literals use an uppercase exponent and require a decimal mantissa.
        const text = new TextDecoder()
            .decode(this.#doc.bytes())
            .replace(
                /([+-]?\d+(?:\.\d+)?)e([+-]?\d+)/g,
                (_, mantissa, exponent) => `${mantissa.includes('.') ? mantissa : mantissa + '.'}E${exponent}`
            )
        return { bytes: new TextEncoder().encode(text), faceId: Number(face.slice(1)) }
    }

    /**
     * Places polygon vertices on a small circle below the pole, while the pcurves traverse the collapsed latitude.
     * @param {number} radius Sphere radius in millimetres.
     * @param {number} latitude Physical latitude in radians.
     * @param {number} sides Number of chords excluding the extra zero-length edge.
     * @returns {SingleFaceModel} Spherical cap with a retraced vertex between adjacent chords.
     */
    static chordCap(radius, latitude, sides) {
        const fixture = new AnalyticLineTrimFixture(radius)
        const step = (2 * Math.PI) / sides
        const radial = radius * Math.cos(latitude)
        const vertices = Array.from({ length: sides }, (_, i) =>
            fixture.#vertex([radial * Math.cos(i * step), radial * Math.sin(i * step), radius * Math.sin(latitude)])
        )
        const edges = []
        for (const [i, start] of vertices.entries()) {
            const origin = [i * step, Math.PI / 2]
            if (i === Math.floor(sides / 2)) {
                edges.push(fixture.#chord(start, start, { origin, direction: [0, 1], magnitude: 1 }, { magnitude: 1 }))
            }
            edges.push(fixture.#chord(start, vertices[(i + 1) % sides], { origin, direction: [1, 0], magnitude: step }))
        }
        return fixture.#finish(edges)
    }

    /**
     * Places the three vertices inside the supporting sphere so each line projects to displaced meridian endpoints.
     * @param {number} radius Sphere radius in millimetres.
     * @param {number} fraction Ratio of the triangle's circumradius to the sphere radius.
     * @returns {SingleFaceModel} Single-face solid with an inset equatorial loop.
     */
    static insetTriangle(radius, fraction) {
        const fixture = new AnalyticLineTrimFixture(radius)
        const vertices = [0, 1, 2].map((i) => {
            const angle = (i * 2 * Math.PI) / 3
            return fixture.#vertex([fraction * radius * Math.cos(angle), fraction * radius * Math.sin(angle), 0])
        })
        return fixture.#finish(
            vertices.map((start, i) => fixture.#chord(start, vertices[(i + 1) % vertices.length])),
            { solid: true }
        )
    }

    /**
     * Wraps two sub-tolerance chords across longitude zero with independent parameter origins on either side.
     * @param {number} major Major torus radius in millimetres.
     * @param {number} minor Tube radius in millimetres.
     * @returns {SingleFaceModel} Torus whose failed trim falls back to the full periodic domain.
     */
    static narrowTorus(major, minor) {
        const fixture = new AnalyticLineTrimFixture(major, minor)
        const gap = 2e-9 / (major + minor)
        const angle = 0.63
        const coordinates = [
            [-gap, 0],
            [gap, 0],
            [gap, angle],
            [-gap, angle]
        ]
        const vertices = coordinates.map(([u, v]) => {
            const radial = major + minor * Math.cos(v)
            return fixture.#vertex([radial * Math.cos(u), radial * Math.sin(u), minor * Math.sin(v)])
        })
        const directions = [
            [1, 0],
            [0, 1],
            [-1, 0],
            [0, -1]
        ]
        return fixture.#finish(
            vertices.map((start, i) => {
                const [u, v] = coordinates[i]
                return fixture.#chord(start, vertices[(i + 1) % vertices.length], {
                    origin: [u < 0 ? 2 * Math.PI + u : u, v],
                    direction: directions[i],
                    magnitude: i % 2 ? angle : 2 * gap
                })
            })
        )
    }

    /**
     * Connects inner and outer torus equators with two opposite uses of the same radial chord.
     * @param {number} major Major torus radius in millimetres.
     * @param {number} minor Tube radius in millimetres.
     * @returns {SingleFaceModel} A deliberately unordered seam loop with repeated parameter-space nodes.
     */
    static reorderedSeam(major, minor) {
        const fixture = new AnalyticLineTrimFixture(major, minor)
        const rings = [major + minor, major - minor].map((radius) => {
            const start = fixture.#vertex([radius, 0, 0])
            const circle = fixture.#doc.add(`CIRCLE('',${fixture.#doc.frame([0, 0, 0])},${radius})`)
            const edge = fixture.#doc.add(`EDGE_CURVE('',${start.id},${start.id},${circle},.T.)`)
            return { start, edge }
        })
        const [outside, inside] = rings
        const seam = fixture.#chord(outside.start, inside.start)
        return fixture.#finish([seam, outside.edge, seam, inside.edge], { backwards: [2, 3], solid: true })
    }

    /**
     * Collapses two opposed trim lines onto one rail of a bilinear surface.
     * @param {number} width Distance between the two rails in millimetres.
     * @param {number} height Length of each rail in millimetres.
     * @returns {SingleFaceModel} Patch with zero vector magnitude in 3D and UV on the two collapsed edges.
     */
    static collapsedPatch(width, height) {
        const fixture = new AnalyticLineTrimFixture()
        const points = [
            [0, 0, 0],
            [0, height, 0],
            [width, 0, 0],
            [width, height, 0]
        ]
        const [a, b, c, d] = points.map((point) => fixture.#doc.point(point))
        fixture.#surface = fixture.#doc.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${a},${b}),(${c},${d})),` +
                '.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)'
        )
        const [first, second, third, fourth] = [0, 0, 1, 1].map((index) => fixture.#vertex(points[index]))
        return fixture.#finish([
            fixture.#chord(first, second, { origin: [0, 0], direction: [1, 0], magnitude: 0 }),
            fixture.#chord(second, third, { origin: [0, 0], direction: [0, 1], magnitude: 1 }),
            fixture.#chord(third, fourth, { origin: [0, 1], direction: [-1, 0], magnitude: 0 }),
            fixture.#chord(fourth, first, { origin: [0, 1], direction: [0, -1], magnitude: 1 })
        ])
    }

    /**
     * Creates a periodic strip with a zero direction at the pole despite a nonzero parameter length.
     * @param {number} radius Sphere radius in millimetres.
     * @param {number} sweep Longitude span of the collapsed polar edge in radians.
     * @returns {SingleFaceModel} Sphere with a complete or partial failed polar trim.
     */
    static polarStrip(radius, sweep) {
        const fixture = new AnalyticLineTrimFixture(radius)
        const first = fixture.#vertex([radius, 0, 0])
        const second = fixture.#vertex([radius, 0, 0])
        const third = fixture.#vertex([0, 0, radius])
        const fourth = fixture.#vertex([0, 0, radius])
        const turn = 2 * Math.PI
        const pole = Math.PI / 2
        return fixture.#finish([
            fixture.#chord(first, second, { origin: [0, 0], direction: [1, 0], magnitude: turn }, { magnitude: radius * turn }),
            fixture.#chord(second, third, { origin: [turn, 0], direction: [0, 1], magnitude: pole }),
            fixture.#chord(
                third,
                fourth,
                { origin: [sweep, pole], direction: [-1, 0], magnitude: sweep },
                { direction: [0, 0, 0], magnitude: radius * sweep }
            ),
            fixture.#chord(fourth, first, { origin: [0, pole], direction: [0, -1], magnitude: pole })
        ])
    }

    /**
     * Closes an inverted spherical trim between two different vertices at the same pole.
     * @param {number} radius Sphere radius in millimetres.
     * @param {number} latitude Latitude of the off-pole vertices in radians.
     * @returns {SingleFaceModel} Reversed bound containing a zero-length closing segment without a pcurve.
     */
    static invertedPole(radius, latitude) {
        const fixture = new AnalyticLineTrimFixture(radius)
        const radial = radius * Math.cos(latitude)
        const height = radius * Math.sin(latitude)
        const vertices = [
            [0, 0, radius],
            [radial, 0, height],
            [radial * Math.cos(0.91), radial * Math.sin(0.91), height],
            [0, 0, radius]
        ].map((point) => fixture.#vertex(point))
        return fixture.#finish(
            vertices.map((start, i) => fixture.#chord(start, vertices[(i + 1) % vertices.length])),
            { inverted: true }
        )
    }
}
