import { GeneratedStepFaces } from './generated-step-faces.mjs'

/** Writes single faces around any axis in space, so that several of them form one shape. */
export class PlacedFaces {
    #file
    #origin
    #axes

    /**
     * Selects the coordinates of the next faces.
     * @param {GeneratedStepFaces} file File under construction.
     * @param {number[]} origin Origin in millimetres.
     * @param {number[][]} axes Local X, Y and Z axis. They are perpendicular to each other and have the length 1.
     */
    constructor(file, origin, axes) {
        this.#file = file
        this.#origin = origin
        this.#axes = axes
    }

    /**
     * Lists the kinds of faces whose exact bounds follow from their own wires.
     * @returns {string[]} Names of the kinds.
     */
    static kinds() {
        return ['disk', 'cylinder', 'cone', 'cap', 'torus', 'patch']
    }

    /**
     * Writes one face.
     * @param {string} kind Name of the kind, which can also be `sphere` for a band between two circles on a sphere.
     * @param {number} size Radius or half of the width in millimetres.
     * @param {() => number} random Source of numbers between 0 and 1 for the other measures.
     * @returns {void}
     */
    add(kind, size, random) {
        const low = -size * random()
        const high = low + size * (0.3 + random())
        if (kind === 'disk') {
            this.#file.face(this.#file.plane(this.#placement()), [[this.#circle(size, 0)]])
        } else if (kind === 'cylinder') {
            this.#band(`CYLINDRICAL_SURFACE('',${this.#placement()},${size})`, [size, low], [size, high])
        } else if (kind === 'cone') {
            const angle = 0.2 + 0.6 * random()
            const [first, last] = [low, high].map((height) => [2 * size + height * Math.tan(angle), height])
            this.#band(`CONICAL_SURFACE('',${this.#placement()},${2 * size},${angle})`, first, last)
        } else if (kind === 'cap') {
            const angle = 2.4 * random() - 1.2
            const circle = this.#circle(size * Math.cos(angle), size * Math.sin(angle))
            this.#file.face(this.#file.add(`SPHERICAL_SURFACE('',${this.#placement()},${size})`), [[circle]])
        } else if (kind === 'sphere') {
            const [first, last] = [-1.2 * random(), 1.2 * random()].map((angle) => [size * Math.cos(angle), size * Math.sin(angle)])
            this.#band(`SPHERICAL_SURFACE('',${this.#placement()},${size})`, first, last)
        } else if (kind === 'torus') {
            const minor = size * (0.2 + 0.4 * random())
            const [first, last] = [-2 * random(), 2 * random()].map((angle) => [size + minor * Math.cos(angle), minor * Math.sin(angle)])
            this.#band(`TOROIDAL_SURFACE('',${this.#placement()},${size},${minor})`, first, last)
        } else {
            this.#patch(size, random)
        }
    }

    /**
     * Writes a rational cubic patch between its four border curves.
     * @param {number} size Half of the width.
     * @param {() => number} random Source of numbers for the heights and weights of the control points.
     * @returns {void}
     */
    #patch(size, random) {
        const steps = [0, 1, 2, 3]
        const poles = steps.map((row) =>
            steps.map((column) => this.#point(size * ((2 * row) / 3 - 1), size * ((2 * column) / 3 - 1), size * (2 * random() - 1)))
        )
        const rows = poles.map((row) => `(${row.map((pole) => this.#file.point(pole)).join()})`)
        /**
         * Chooses the weight of a control point. The border curves are not rational, so only the inner ones can have other weights.
         * @param {number} row Row of the control point.
         * @param {number} column Column of the control point.
         * @returns {number} Positive weight.
         */
        const weigh = (row, column) => (row % 3 && column % 3 ? 0.2 + 3 * random() : 1)
        const weights = steps.map((row) => `(${steps.map((column) => weigh(row, column).toFixed(6)).join()})`)
        const surface = this.#file.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(3,3,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.)` +
                'B_SPLINE_SURFACE_WITH_KNOTS((4,4),(4,4),(0.,1.),(0.,1.),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()' +
                `RATIONAL_B_SPLINE_SURFACE((${weights.join()}))REPRESENTATION_ITEM('')SURFACE())`
        )
        const borders = [poles.map((row) => row[0]), poles[3], poles.map((row) => row[3]).toReversed(), poles[0].toReversed()]
        this.#file.face(surface, [borders.map((border) => this.#file.edge(this.#file.cubic(border), border[0], border[3]))])
    }

    /**
     * Writes a face between two circles around the axis.
     * @param {string} surface Body of the surface entity.
     * @param {number[]} first Radius and height of the lower circle.
     * @param {number[]} last Radius and height of the upper circle.
     * @returns {void}
     */
    #band(surface, first, last) {
        this.#file.face(this.#file.add(surface), [[this.#circle(...first)], GeneratedStepFaces.reverse([this.#circle(...last)])])
    }

    /**
     * Writes a full circle around the axis.
     * @param {number} radius Radius.
     * @param {number} height Height above the origin.
     * @returns {import('./generated-step-faces.mjs').DirectedEdge} Forward edge.
     */
    #circle(radius, height) {
        const start = this.#point(radius, 0, height)
        const [reference, , axis] = this.#axes
        return this.#file.arc(this.#point(0, 0, height), radius, start, start, { axis, reference })
    }

    /**
     * Writes the placement of a surface.
     * @returns {string} Entity reference.
     */
    #placement() {
        return this.#file.placement(this.#origin, this.#axes[2], this.#axes[0])
    }

    /**
     * Places a point.
     * @param {number} x Local X.
     * @param {number} y Local Y.
     * @param {number} z Local Z.
     * @returns {number[]} Position in the file.
     */
    #point(x, y, z) {
        return this.#origin.map((value, axis) => value + x * this.#axes[0][axis] + y * this.#axes[1][axis] + z * this.#axes[2][axis])
    }
}
