/**
 * Builds a code-owned periodic extrusion with a closed rail and a notched companion.
 * @param {object} [options={}] Basis, vertex phase, companion shape, height and face orientation.
 * @returns {Uint8Array} STEP surface model with generic metadata.
 */
export function buildPeriodicNotchedExtrusionFixture({
    circle = false,
    seam = 0.73,
    major = 3.1,
    minor = 1.7,
    closedCompanion = false,
    height = 3.7,
    faceSameSense = true,
    axis = [0, 0, 1],
    curvedTrim = false
} = {}) {
    if (circle) minor = major
    const rows = []
    let id = 1
    /** Appends one entity and returns its STEP reference. */
    const add = (body) => {
        const ref = `#${id++}`
        rows.push(`${ref}=${body};`)
        return ref
    }
    /** Appends one Cartesian point. */
    const point = (values) => add(`CARTESIAN_POINT('',(${values.join(',')}))`)
    const origin = [0.13, -0.27, 0.41]
    const axisLength = Math.sqrt(axis.reduce((sum, value) => sum + value * value, 0))
    const normal = axis.map((value) => value / axisLength)
    const reference = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const dot = reference.reduce((sum, value, coordinate) => sum + value * normal[coordinate], 0)
    const projectedX = reference.map((value, coordinate) => value - dot * normal[coordinate])
    const xLength = Math.sqrt(projectedX.reduce((sum, value) => sum + value * value, 0))
    const xAxis = projectedX.map((value) => value / xLength)
    const yAxis = [
        normal[1] * xAxis[2] - normal[2] * xAxis[1],
        normal[2] * xAxis[0] - normal[0] * xAxis[2],
        normal[0] * xAxis[1] - normal[1] * xAxis[0]
    ]
    const z = add(`DIRECTION('',(${axis.join(',')}))`)
    const x = add(`DIRECTION('',(${xAxis.join(',')}))`)
    /** Builds one horizontal conic at the requested extrusion parameter. */
    const conic = (v) => {
        const frame = add(`AXIS2_PLACEMENT_3D('',${point(origin.map((value, coordinate) => value + v * normal[coordinate]))},${z},${x})`)
        return add(circle ? `CIRCLE('',${frame},${major})` : `ELLIPSE('',${frame},${major},${minor})`)
    }
    /** Evaluates one point of the analytic extrusion. */
    const position = (u, v) =>
        origin.map(
            (value, coordinate) =>
                value + major * Math.cos(u) * xAxis[coordinate] + minor * Math.sin(u) * yAxis[coordinate] + v * normal[coordinate]
        )
    /** Appends one topological vertex. */
    const vertex = (u, v) => add(`VERTEX_POINT('',${point(position(u, v))})`)
    /** Adds one oriented edge, keeping its stored 3D curve order independent. */
    const edge = (first, last, curve, forward = true) =>
        add(`ORIENTED_EDGE('',*,*,${add(`EDGE_CURVE('',${first},${last},${curve},.T.)`)},${forward ? '.T.' : '.F.'})`)
    /** Builds a straight B-spline trim between two surface points. */
    const segment = (first, last) =>
        add(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${point(first)},${point(last)}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`)
    const bottom = conic(0)
    const extrusion = add(`SURFACE_OF_LINEAR_EXTRUSION('',${bottom},${add(`VECTOR('',${z},1.)`)})`)
    const closed = vertex(seam, 0)
    const lower = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${edge(closed, closed, bottom)}))`)},.T.)`)
    let upper
    if (closedCompanion) {
        const vertexId = vertex(seam, height)
        const rail = edge(vertexId, vertexId, conic(height), false)
        upper = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${rail}))`)},.T.)`)
    } else {
        const start = 2.1
        const end = 2.8
        const notch = 1.9
        const a = vertex(start, height)
        const b = vertex(end, height)
        const c = vertex(start, notch)
        const d = vertex(end, notch)
        let notchCurve = conic(notch)
        if (curvedTrim) {
            const middle = 0.5 * (start + end)
            const weight = Math.cos(0.5 * (end - start))
            const middlePole = origin.map(
                (value, coordinate) =>
                    value +
                    (major * Math.cos(middle) * xAxis[coordinate] + minor * Math.sin(middle) * yAxis[coordinate]) / weight +
                    (notch + 0.23) * normal[coordinate]
            )
            const poles = [position(start, notch), middlePole, position(end, notch)].map(point)
            notchCurve = add(
                `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''))`
            )
        }
        const trims = [
            edge(b, a, conic(height), false),
            edge(b, d, segment(position(end, height), position(end, notch))),
            edge(c, d, notchCurve, false),
            edge(c, a, segment(position(start, notch), position(start, height)))
        ]
        upper = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${trims.join(',')}))`)},.T.)`)
    }
    const face = add(`ADVANCED_FACE('',(${lower},${upper}),${extrusion},${faceSameSense ? '.T.' : '.F.'})`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${add(`OPEN_SHELL('',(${face}))`)}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solid = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${length},'','')`)
    const context = add(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solid}))REPRESENTATION_CONTEXT('',''))`
    )
    const representation = add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context})`)
    const application = add("APPLICATION_CONTEXT('mechanical design')")
    const productContext = add(`PRODUCT_CONTEXT('',${application},'mechanical')`)
    const product = add(`PRODUCT('surface','surface','',(${productContext}))`)
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definitionContext = add(`PRODUCT_DEFINITION_CONTEXT('',${application},'design')`)
    const definition = add(`PRODUCT_DEFINITION('','',${formation},${definitionContext})`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${representation})`)
    return new TextEncoder().encode(
        `ISO-10303-21;HEADER;FILE_DESCRIPTION(('Synthetic periodic extrusion'),'2;1');FILE_NAME('surface','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    )
}
