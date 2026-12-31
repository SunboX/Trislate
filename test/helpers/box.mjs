/**
 * @typedef {object} BoxOptions
 * @property {number|number[]} [size=10] Side length or XYZ lengths in the source unit.
 * @property {number[]} [origin=[0,0,0]] Minimum corner in the source unit.
 * @property {string} [product='Box'] Product display name.
 * @property {string} [identifier] Product identifier, defaulting to the display name.
 * @property {number[]} [color] Optional sRGB solid color.
 * @property {string} [colorName=''] Optional name of the solid color.
 * @property {Record<number, number[]>} [faceColors] Optional sRGB overrides by zero-based face index.
 * @property {'millimeter'|'meter'|'inch'|'foot'|'centimeter'|'convertedMillimeter'} [unit='millimeter'] Source unit.
 * @property {string} [schema='AUTOMOTIVE_DESIGN'] Part 21 schema name.
 */

/** Constructs shared box topology and representation records for small STEP test cases. */
export class BoxDocument {
    #rows = []
    #application = this.add("APPLICATION_CONTEXT('mechanical design')")

    /**
     * Appends an entity definition and returns its STEP reference.
     * @param {string} body Entity body without label or terminator.
     * @returns {string} Reference including the number sign.
     */
    add(body) {
        const label = '#' + (this.#rows.length + 1)
        this.#rows.push(`${label}=${body};`)
        return label
    }

    /**
     * Adds a point in the model's length unit.
     * @param {number[]} xyz Position in the local frame.
     * @returns {string} Point reference.
     */
    point(xyz) {
        return this.add(`CARTESIAN_POINT('',(${xyz.join(',')}))`)
    }

    /**
     * Adds a direction independent of length units.
     * @param {number[]} ratios Direction ratios in XYZ order.
     * @returns {string} Direction reference.
     */
    direction(ratios) {
        return this.add(`DIRECTION('',(${ratios.join(',')}))`)
    }

    /**
     * Adds a local coordinate system, defaulting to a translated identity frame.
     * @param {number[]} origin Coordinates of the frame origin.
     * @param {number[]} [z=[0,0,1]] Frame normal.
     * @param {number[]} [x=[1,0,0]] In-plane reference.
     * @returns {string} Placement reference.
     */
    frame(origin, z = [0, 0, 1], x = [1, 0, 0]) {
        return this.add(`AXIS2_PLACEMENT_3D('',${this.point(origin)},${this.direction(z)},${this.direction(x)})`)
    }

    /**
     * Supplies an SI or conversion-based length definition and angular units.
     * @param {BoxOptions['unit']} [unit='millimeter'] Length unit of coordinates in this context.
     * @returns {string} Geometric representation context reference.
     */
    context(unit = 'millimeter') {
        const prefix = { millimeter: '.MILLI.', centimeter: '.CENTI.', meter: '$' }[unit]
        let length = this.add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(${prefix ?? '.MILLI.'},.METRE.))`)
        if (!prefix) {
            const [label, scale] = { inch: ['INCH', 25.4], foot: ['FOOT', 304.8], convertedMillimeter: ['MILLIMETRE', 1] }[unit]
            const measure = this.add(`MEASURE_WITH_UNIT(LENGTH_MEASURE(${scale}),${length})`)
            const dimensions = this.add('DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)')
            length = this.add(`(CONVERSION_BASED_UNIT('${label}',${measure})LENGTH_UNIT()NAMED_UNIT(${dimensions}))`)
        }
        const angle = this.add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
        const solid = this.add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
        const tolerance = this.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${length},'','')`)
        return this.add(
            `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${tolerance}))` +
                `GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solid}))REPRESENTATION_CONTEXT('',''))`
        )
    }

    /**
     * Links a product definition to its representation.
     * @param {string} name Display name, possibly empty.
     * @param {string} representation Shape representation reference.
     * @param {string} [identifier=name] Product identifier used when the display name is absent.
     * @returns {string} Product definition reference for occurrence relationships.
     */
    product(name, representation, identifier = name) {
        const context = this.add(`PRODUCT_CONTEXT('',${this.#application},'mechanical')`)
        const product = this.add(`PRODUCT('${identifier.replaceAll("'", "''")}','${name.replaceAll("'", "''")}','',(${context}))`)
        const formation = this.add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
        const design = this.add(`PRODUCT_DEFINITION_CONTEXT('',${this.#application},'design')`)
        const definition = this.add(`PRODUCT_DEFINITION('','',${formation},${design})`)
        const shape = this.add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
        this.add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`)
        return definition
    }

    /**
     * Attaches a double-sided surface fill to a representation, solid or face.
     * @param {string} item Target representation item.
     * @param {number[]} color Source sRGB channels.
     * @param {string} [name=''] Optional color name.
     * @returns {string} Styled item reference.
     */
    style(item, color, name = '') {
        const rgb = this.add(`COLOUR_RGB('${name.replaceAll("'", "''")}',${color.join(',')})`)
        const paint = this.add(`FILL_AREA_STYLE_COLOUR('',${rgb})`)
        const fill = this.add(`FILL_AREA_STYLE('',(${paint}))`)
        const surface = this.add(`SURFACE_STYLE_FILL_AREA(${fill})`)
        const side = this.add(`SURFACE_SIDE_STYLE('',(${surface}))`)
        const usage = this.add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`)
        const assignment = this.add(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`)
        return this.add(`STYLED_ITEM('',(${assignment}),${item})`)
    }

    /**
     * Constructs six outward-facing planes around eight corners. Each edge has two opposite uses.
     * @param {string} context Representation context for the optional presentation styles.
     * @param {BoxOptions} [options={}] Dimensions, placement and colors.
     * @returns {string} Solid representation item reference.
     */
    box(context, { size = 10, origin = [0, 0, 0], color, colorName, faceColors = {} } = {}) {
        const lengths = Array.isArray(size) ? size : [size, size, size]
        const corners = Array.from({ length: 8 }, (_, index) => origin.map((value, axis) => value + ((index >> axis) & 1) * lengths[axis]))
        const points = corners.map((corner) => this.point(corner))
        const vertices = points.map((point) => this.add(`VERTEX_POINT('',${point})`))
        const edges = new Map()
        const faces = []
        const styles = []
        // Each bit selects the low or high endpoint of the corresponding coordinate.
        for (const loop of [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 4, 6, 2],
            [1, 3, 7, 5]
        ]) {
            const uses = loop.map((a, i) => {
                const b = loop[(i + 1) % loop.length]
                const lo = Math.min(a, b)
                const hi = Math.max(a, b)
                const key = lo * vertices.length + hi
                if (!edges.has(key)) {
                    const axis = Math.log2(lo ^ hi)
                    const direction = this.direction([0, 1, 2].map((k) => Number(axis === k)))
                    const vector = this.add(`VECTOR('',${direction},${lengths[axis]})`)
                    const line = this.add(`LINE('',${points[lo]},${vector})`)
                    edges.set(key, this.add(`EDGE_CURVE('',${vertices[lo]},${vertices[hi]},${line},.T.)`))
                }
                return this.add(`ORIENTED_EDGE('',*,*,${edges.get(key)},${a < b ? '.T.' : '.F.'})`)
            })
            const wire = this.add(`EDGE_LOOP('',(${uses.join(',')}))`)
            const bound = this.add(`FACE_OUTER_BOUND('',${wire},.T.)`)
            const [a, b, , d] = loop
            const x = corners[b].map((value, k) => Math.sign(value - corners[a][k]))
            const y = corners[d].map((value, k) => Math.sign(value - corners[a][k]))
            const z = x.map((_, k) => x[(k + 1) % 3] * y[(k + 2) % 3] - x[(k + 2) % 3] * y[(k + 1) % 3])
            const plane = this.add(`PLANE('',${this.frame(corners[a], z, x)})`)
            faces.push(this.add(`ADVANCED_FACE('',(${bound}),${plane},.T.)`))
        }
        const shell = this.add(`CLOSED_SHELL('',(${faces.join(',')}))`)
        const solid = this.add(`MANIFOLD_SOLID_BREP('',${shell})`)
        if (color) {
            styles.push(this.style(solid, color, colorName))
        }
        for (const [index, rgb] of Object.entries(faceColors)) {
            styles.push(this.style(faces[index], rgb))
        }
        if (styles.length) {
            this.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styles.join(',')}),${context})`)
        }
        return solid
    }

    /**
     * Writes an ISO 10303-21 exchange file with one data section.
     * @param {string} [schema='AUTOMOTIVE_DESIGN'] Schema name.
     * @returns {Uint8Array} Encoded exchange file.
     */
    bytes(schema = 'AUTOMOTIVE_DESIGN') {
        return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Generated geometry'),'2;1');
FILE_NAME('model','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${this.#rows.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
    }
}

/**
 * Builds a solid with named product metadata and optional surface colors.
 * @param {BoxOptions} [options={}] Default geometry is a 10 mm cube at the origin.
 * @returns {Uint8Array} Complete STEP exchange file.
 */
export function buildBoxFixture(options = {}) {
    const doc = new BoxDocument()
    const context = doc.context(options.unit)
    const solid = doc.box(context, options)
    const representation = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${context})`)
    doc.product(options.product ?? 'Box', representation, options.identifier)
    return doc.bytes(options.schema)
}
