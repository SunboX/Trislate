/**
 * @typedef {[string, boolean]} DirectedEdge Edge entity reference and whether the loop follows the edge direction.
 */

/** Writes small STEP files that contain only faces assembled from generated curves. */
export class GeneratedStepFaces {
    /** @type {string[]} */
    #lines = []
    /** @type {Map<string, string>} */
    #vertices = new Map()
    /** @type {string[]} */
    #faces = []
    /** @type {(point: number[]) => number[]} */
    #placeVertex

    /**
     * Starts an empty file.
     * @param {(point: number[]) => number[]} [placeVertex] Position that the file states for the vertex at the end of an edge. It
     *     is the exact end of the curve by default.
     */
    constructor(placeVertex = (point) => point) {
        this.#placeVertex = placeVertex
    }

    /**
     * Appends one entity instance.
     * @param {string} text Entity body without its number.
     * @returns {string} Entity reference.
     */
    add(text) {
        this.#lines.push(`#${this.#lines.length + 1}=${text};`)
        return `#${this.#lines.length}`
    }

    /**
     * Writes a Cartesian point.
     * @param {number[]} point XYZ in millimetres.
     * @returns {string} Entity reference.
     */
    point(point) {
        return this.add(`CARTESIAN_POINT('',(${point.map(GeneratedStepFaces.#real).join(',')}))`)
    }

    /**
     * Writes a direction.
     * @param {number[]} direction XYZ components.
     * @returns {string} Entity reference.
     */
    direction(direction) {
        return this.add(`DIRECTION('',(${direction.map(GeneratedStepFaces.#real).join(',')}))`)
    }

    /**
     * Writes a right-handed placement.
     * @param {number[]} [origin=[0, 0, 0]] Origin in millimetres.
     * @param {number[]} [axis=[0, 0, 1]] Local Z direction.
     * @param {number[]} [reference=[1, 0, 0]] Local X direction.
     * @returns {string} Entity reference.
     */
    placement(origin = [0, 0, 0], axis = [0, 0, 1], reference = [1, 0, 0]) {
        return this.add(`AXIS2_PLACEMENT_3D('',${this.point(origin)},${this.direction(axis)},${this.direction(reference)})`)
    }

    /**
     * Writes a directed straight edge.
     * @param {number[]} start First vertex.
     * @param {number[]} end Last vertex.
     * @returns {DirectedEdge} Forward edge.
     */
    line(start, end) {
        const delta = end.map((value, axis) => value - start[axis])
        const length = Math.hypot(...delta)
        const vector = this.add(`VECTOR('',${this.direction(delta.map((value) => value / length))},1.)`)
        return this.edge(this.add(`LINE('',${this.point(start)},${vector})`), start, end)
    }

    /**
     * Writes a circular edge.
     * @param {number[]} center Circle center.
     * @param {number} radius Circle radius.
     * @param {number[]} start First vertex.
     * @param {number[]} end Last vertex, equal to the first for a full circle.
     * @param {{axis?: number[], reference?: number[]}} [frame={}] Circle axis and zero-angle direction.
     * @returns {DirectedEdge} Forward edge.
     */
    arc(center, radius, start, end, frame = {}) {
        const placement = this.placement(center, frame.axis, frame.reference)
        return this.edge(this.add(`CIRCLE('',${placement},${GeneratedStepFaces.#real(radius)})`), start, end)
    }

    /**
     * Writes a clamped cubic spline through uniform knots.
     * @param {number[][]} poles Control points.
     * @returns {string} Curve reference.
     */
    cubic(poles) {
        const spans = poles.length - 3
        const multiplicities = Array.from({ length: spans + 1 }, (_, index) => (index === 0 || index === spans ? 4 : 1))
        const knots = multiplicities.map((_, index) => `${index}.`)
        const points = poles.map((pole) => this.point(pole)).join(',')
        return this.add(
            `B_SPLINE_CURVE_WITH_KNOTS('',3,(${points}),.UNSPECIFIED.,.F.,.F.,(${multiplicities.join(',')}),(${knots.join(',')}),.UNSPECIFIED.)`
        )
    }

    /**
     * Writes the piecewise cubic Hermite interpolant of a parametric curve.
     * @param {(parameter: number) => number[]} evaluate Smooth curve in millimetres.
     * @param {number} first Start parameter.
     * @param {number} last End parameter.
     * @param {number} spans Number of cubic spans.
     * @returns {string} Curve reference.
     */
    interpolated(evaluate, first, last, spans) {
        const step = (last - first) / spans
        const offset = 1e-5
        const poles = [evaluate(first)]
        for (let span = 0; span < spans; span += 1) {
            for (const side of [0, 1]) {
                const parameter = first + (span + side) * step
                const before = evaluate(parameter - offset)
                const third = evaluate(parameter + offset).map((value, axis) => ((value - before[axis]) / (2 * offset)) * (step / 3))
                poles.push(evaluate(parameter).map((value, axis) => value + (side === 0 ? third[axis] : -third[axis])))
            }
            poles.push(evaluate(first + (span + 1) * step))
        }
        if (Math.hypot(...poles[0].map((value, axis) => value - poles.at(-1)[axis])) < 1e-9) {
            poles[poles.length - 1] = poles[0]
        }
        const multiplicities = Array.from({ length: spans + 1 }, (_, index) => (index === 0 || index === spans ? 4 : 3))
        const points = poles.map((pole) => this.point(pole)).join(',')
        const knots = multiplicities.map((_, index) => `${index}.`).join(',')
        return this.add(
            `B_SPLINE_CURVE_WITH_KNOTS('',3,(${points}),.UNSPECIFIED.,.F.,.F.,(${multiplicities.join(',')}),(${knots}),.UNSPECIFIED.)`
        )
    }

    /**
     * Writes a circle around a line along the Z axis as a cubic spline with evenly spaced knots. Its last three poles repeat the first
     * ones, so no knot has to be repeated.
     * @param {number[]} center Circle center.
     * @param {number} radius Circle radius.
     * @param {number} [start=0] Angle at which the spline starts.
     * @returns {string} Curve reference.
     */
    overlappingCircle([x, y, z], radius, start = 0) {
        const spans = 64
        const step = (2 * Math.PI) / spans
        // At a knot, the spline has the mean of three poles with the weights 1, 4 and 1.
        const distance = (3 * radius) / (2 + Math.cos(step))
        const poles = Array.from({ length: spans + 3 }, (unused, index) => {
            const angle = start + (index - 1) * step
            return this.point([x + distance * Math.cos(angle), y + distance * Math.sin(angle), z])
        })
        const knots = Array.from({ length: spans + 7 }, (unused, index) => `${index - 3}.`)
        return this.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${poles}),.UNSPECIFIED.,.F.,.F.,(${knots.map(() => 1)}),(${knots}),.UNSPECIFIED.)`)
    }

    /**
     * Writes an edge and shares vertices that have the same coordinates.
     * @param {string} curve Curve reference.
     * @param {number[]} start First vertex.
     * @param {number[]} end Last vertex.
     * @returns {DirectedEdge} Forward edge.
     */
    edge(curve, start, end) {
        return [this.add(`EDGE_CURVE('',${this.#vertex(start)},${this.#vertex(end)},${curve},.T.)`), true]
    }

    /**
     * Writes a face from its directed wires.
     * @param {string} surface Surface reference.
     * @param {DirectedEdge[][]} wires Outer wire followed by the holes.
     * @param {{sameSense?: boolean, boundSenses?: boolean[], points?: number[][]}} [options={}] Direction of the face against its surface
     *     and of each wire against its bound, which both default to the same direction, and positions of further bounds that are only a
     *     point, as in a tip.
     * @returns {void}
     */
    face(surface, wires, { sameSense = true, boundSenses = [], points = [] } = {}) {
        const bounds = wires.map((wire, index) => {
            const edges = wire.map(([edge, forward]) => this.add(`ORIENTED_EDGE('',*,*,${edge},${forward ? '.T.' : '.F.'})`))
            const loop = this.add(`EDGE_LOOP('',(${edges.join(',')}))`)
            const sense = boundSenses[index] === false ? '.F.' : '.T.'
            return this.add(`${index === 0 ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},${sense})`)
        })
        bounds.push(...points.map((point) => this.add(`FACE_BOUND('',${this.add(`VERTEX_LOOP('',${this.#vertex(point)})`)},.T.)`)))
        this.#faces.push(this.add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},${sameSense ? '.T.' : '.F.'})`))
    }

    /**
     * Writes a face without edges. Its only bound is a point.
     * @param {string} surface Surface reference.
     * @param {number[]} point Position of the point.
     * @param {{sameSense?: boolean}} [orientation={}] Direction of the face against its surface.
     * @returns {void}
     */
    pointFace(surface, point, orientation = {}) {
        this.face(surface, [], { ...orientation, points: [point] })
    }

    /**
     * Writes a planar face whose boundary is a POLY_LOOP.
     * @param {number[][]} corners Distinct corner positions.
     * @param {number[]} order Corner index of each listed point, where equal indices reference one point entity.
     * @returns {void}
     */
    polyLoopFace(corners, order) {
        const points = corners.map((corner) => this.point(corner))
        const loop = this.add(`POLY_LOOP('',(${order.map((index) => points[index]).join(',')}))`)
        const bound = this.add(`FACE_OUTER_BOUND('',${loop},.T.)`)
        this.#faces.push(this.add(`ADVANCED_FACE('',(${bound}),${this.plane()},.T.)`))
    }

    /**
     * Writes the XY plane or another plane.
     * @param {string} [placement] Placement reference.
     * @returns {string} Surface reference.
     */
    plane(placement = this.placement()) {
        return this.add(`PLANE('',${placement})`)
    }

    /**
     * Writes a trimmed surface.
     * @param {string} surface Reference of the whole surface.
     * @param {number[]} us First and last limit of the first parameter.
     * @param {number[]} vs First and last limit of the second parameter.
     * @param {boolean[]} [senses=[true, true]] Whether each parameter keeps its direction.
     * @returns {string} Surface reference.
     */
    trim(surface, us, vs, senses = [true, true]) {
        const limits = [...us, ...vs].map((value) => value.toFixed(12))
        const flags = senses.map((sense) => (sense ? '.T.' : '.F.'))
        return this.add(`RECTANGULAR_TRIMMED_SURFACE('',${surface},${limits.join()},${flags.join()})`)
    }

    /**
     * Finishes the file as one open shell with all faces or as a set of surfaces.
     * @param {{surfaces?: string[]|null, usesDegrees?: boolean, unit?: number, accuracy?: number}} [options={}] References of the surfaces in
     *     a geometric set, which replaces the shell, whether the file states angles in degrees instead of radians, its length unit in
     *     millimetres, and the accuracy that it states in this unit.
     * @returns {Uint8Array} STEP bytes.
     */
    bytes({ surfaces = null, usesDegrees = false, unit = 1, accuracy = 1e-7 } = {}) {
        const shell = surfaces ? null : this.add(`OPEN_SHELL('',(${this.#faces.join(',')}))`)
        const model = this.add(surfaces ? `GEOMETRIC_SET('',(${surfaces.join(',')}))` : `SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
        const length = this.#lengthUnit(unit)
        const angle = this.#angleUnit(usesDegrees)
        const solidAngle = this.add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
        const measure = `LENGTH_MEASURE(${GeneratedStepFaces.#real(accuracy)})`
        const uncertainty = this.add(`UNCERTAINTY_MEASURE_WITH_UNIT(${measure},${length},'distance_accuracy_value','')`)
        const context = this.add(
            `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))` +
                `GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle}))REPRESENTATION_CONTEXT('','3D'))`
        )
        const kind = surfaces ? 'GEOMETRICALLY_BOUNDED_SURFACE' : 'MANIFOLD_SURFACE'
        const shape = this.add(`${kind}_SHAPE_REPRESENTATION('',(${model},${this.placement()}),${context})`)
        const application = this.add("APPLICATION_CONTEXT('mechanical design')")
        const product = this.add(`PRODUCT('part','part','',(${this.add(`PRODUCT_CONTEXT('',${application},'mechanical')`)}))`)
        const formation = this.add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
        const stage = this.add(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`)
        const definition = this.add(`PRODUCT_DEFINITION('','',${formation},${stage})`)
        this.add(`SHAPE_DEFINITION_REPRESENTATION(${this.add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`)
        const header =
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n" +
            "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 3 1 1 }'));\nENDSEC;\nDATA;\n"
        return new TextEncoder().encode(`${header}${this.#lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`)
    }

    /**
     * Reverses a wire.
     * @param {DirectedEdge[]} wire Directed edges.
     * @returns {DirectedEdge[]} The same edges walked backwards.
     */
    static reverse(wire) {
        return wire.toReversed().map(([edge, forward]) => [edge, !forward])
    }

    /**
     * Writes or reuses a topological vertex.
     * @param {number[]} point Vertex position.
     * @returns {string} Entity reference.
     */
    #vertex(point) {
        const key = point.map((value) => value.toFixed(9)).join()
        if (!this.#vertices.has(key)) {
            this.#vertices.set(key, this.add(`VERTEX_POINT('',${this.point(this.#placeVertex(point))})`))
        }
        return this.#vertices.get(key)
    }

    /**
     * Writes the unit of all lengths.
     * @param {number} size Its length in millimetres.
     * @returns {string} Unit reference.
     */
    #lengthUnit(size) {
        const millimetre = this.add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
        if (size === 1) {
            return millimetre
        }
        const factor = this.add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${GeneratedStepFaces.#real(size)}),${millimetre})`)
        const dimensions = this.add('DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)')
        return this.add(`(CONVERSION_BASED_UNIT('PART OF A MILLIMETRE',${factor})LENGTH_UNIT()NAMED_UNIT(${dimensions}))`)
    }

    /**
     * Writes the unit of all angles.
     * @param {boolean} usesDegrees Whether the unit is a degree instead of a radian.
     * @returns {string} Unit reference.
     */
    #angleUnit(usesDegrees) {
        const radian = this.add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
        if (!usesDegrees) {
            return radian
        }
        const factor = this.add(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${Math.PI / 180}),${radian})`)
        const dimensions = this.add('DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.)')
        return this.add(`(CONVERSION_BASED_UNIT('DEGREE',${factor})NAMED_UNIT(${dimensions})PLANE_ANGLE_UNIT())`)
    }

    /**
     * Formats a STEP real.
     * @param {number} value Finite number.
     * @returns {string} Literal with a decimal point.
     */
    static #real(value) {
        const [mantissa, exponent] = String(value).split('e')
        return `${mantissa.includes('.') ? mantissa : `${mantissa}.`}${exponent === undefined ? '' : `E${exponent}`}`
    }
}
