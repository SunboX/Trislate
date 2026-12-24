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
        return ['disk', 'cylinder', 'cone', 'cap', 'torus', 'patch', 'spline revolution', 'circle revolution', 'extruded circle']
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
        } else if (kind === 'extruded circle') {
            const circle = this.#file.add(`CIRCLE('',${this.#placement()},${size})`)
            const vector = this.#file.add(`VECTOR('',${this.#file.direction(this.#axes[2])},1.)`)
            this.#band(`SURFACE_OF_LINEAR_EXTRUSION('',${circle},${vector})`, [size, low], [size, high])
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
        } else if (kind === 'patch') {
            this.#patch(size, random)
        } else {
            this.#revolution(size, random, kind === 'circle revolution')
        }
    }

    /**
     * Writes a part of a turn around the axis between two parallels and two meridians.
     * @param {number} size Mean radius.
     * @param {() => number} random Source of numbers for the angle and the shape of the meridian.
     * @param {boolean} isCircular Whether the meridian is an arc. It is a cubic spline otherwise.
     * @returns {void}
     */
    #revolution(size, random, isCircular) {
        const angle = 0.5 + 2.5 * random()
        const [first, last] = [-1.4 * random(), 0.2 + 1.2 * random()]
        const poles = isCircular
            ? [first, last].map((parameter) => [size * (1.5 + 0.5 * Math.cos(parameter)), 0.5 * size * Math.sin(parameter)])
            : [0.5, 2, 2, 0.5].map((bulge, index) => [size * (0.5 + bulge * random()), size * (index - 1.5)])
        /**
         * Turns a point of the meridian around the axis.
         * @param {number[]} point Radius and height.
         * @param {number} turn Angle in radians.
         * @returns {number[]} Position in the file.
         */
        const place = ([radius, height], turn) => this.#point(radius * Math.cos(turn), radius * Math.sin(turn), height)
        /**
         * Writes the meridian at an angle.
         * @param {number} turn Angle in radians.
         * @returns {string} Curve reference.
         */
        const curve = (turn) => {
            if (!isCircular) {
                return this.#file.cubic(poles.map((pole) => place(pole, turn)))
            }
            const [reference, side] = [
                this.#direction(Math.cos(turn), Math.sin(turn), 0),
                this.#direction(Math.sin(turn), -Math.cos(turn), 0)
            ]
            return this.#file.add(`CIRCLE('',${this.#file.placement(place([1.5 * size, 0], turn), side, reference)},${0.5 * size})`)
        }
        const [bottom, top] = [poles[0], poles.at(-1)].map(([radius, height]) =>
            this.#file.arc(this.#point(0, 0, height), radius, place([radius, height], 0), place([radius, height], angle), {
                axis: this.#axes[2],
                reference: this.#axes[0]
            })
        )
        const [left, right] = [0, angle].map((turn) => this.#file.edge(curve(turn), place(poles[0], turn), place(poles.at(-1), turn)))
        const axis = this.#file.add(`AXIS1_PLACEMENT('',${this.#file.point(this.#origin)},${this.#file.direction(this.#axes[2])})`)
        const surface = this.#file.add(`SURFACE_OF_REVOLUTION('',${curve(0)},${axis})`)
        this.#file.face(surface, [[bottom, right, ...GeneratedStepFaces.reverse([top]), ...GeneratedStepFaces.reverse([left])]])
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
        return this.#direction(x, y, z).map((value, axis) => this.#origin[axis] + value)
    }

    /**
     * Turns a direction.
     * @param {number} x Local X.
     * @param {number} y Local Y.
     * @param {number} z Local Z.
     * @returns {number[]} Direction in the file.
     */
    #direction(x, y, z) {
        return [0, 1, 2].map((axis) => x * this.#axes[0][axis] + y * this.#axes[1][axis] + z * this.#axes[2][axis])
    }
}
