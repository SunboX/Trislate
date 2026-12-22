/**
 * Builds a code-owned torus rectangle with four analytic edges and optional adjoining cylindrical trim.
 * @param {{major?:number,minor?:number,u0?:number,u1?:number,v0?:number,v1?:number,phase?:number,translation?:number[],permutation?:number[],sameSense?:boolean,linearEdges?:boolean,lineVectorMagnitude?:number,sharedVertex?:boolean,sharedSplineSegments?:number,lengthPrecision?:number}} [options={}]
 * @returns {Uint8Array} STEP source with generic metadata and a single open-shell face.
 */
export function buildToroidalRectangleFixture({
    major = 4.3,
    minor = 0.9,
    u0 = 0.41,
    u1 = 1.83,
    v0 = -0.63,
    v1 = 0.52,
    phase = 0.23,
    translation = [1.7, -2.9, 3.1],
    permutation = [0, 1, 2],
    sameSense = true,
    linearEdges = false,
    lineVectorMagnitude = 1,
    sharedVertex = false,
    sharedSplineSegments = 0,
    lengthPrecision = null
} = {}) {
    const rows = []
    /** Appends a STEP record. */
    const add = (body) => {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /** Applies a proper cyclic rotation. */
    const rotate = (v) => permutation.map((i) => v[i])
    /** Emits a point in the synthetic occurrence frame. */
    const point = (v) =>
        add(
            `CARTESIAN_POINT('',(${rotate(v)
                .map((x, i) => x + translation[i])
                .join(',')}))`
        )
    /** Emits an analytic direction. */
    const direction = (v) => add(`DIRECTION('',(${rotate(v).join(',')}))`)
    /** Emits an analytic placement. */
    const placement = (o, z, x) => add(`AXIS2_PLACEMENT_3D('',${point(o)},${direction(z)},${direction(x)})`)
    /** Evaluates the torus. */
    const position = (u, v) => [
        (major + minor * Math.cos(v)) * Math.cos(u),
        (major + minor * Math.cos(v)) * Math.sin(u),
        minor * Math.sin(v)
    ]
    /** Emits one latitude circle in an independently phased curve frame. */
    const latitude = (v) =>
        add(
            `CIRCLE('',${placement([0, 0, minor * Math.sin(v)], [0, 0, 1], [Math.cos(phase), Math.sin(phase), 0])},${major + minor * Math.cos(v)})`
        )
    /** Emits one meridian circle. */
    const meridian = (u) =>
        add(
            `CIRCLE('',${placement([major * Math.cos(u), major * Math.sin(u), 0], [Math.sin(u), -Math.cos(u), 0], [Math.cos(u), Math.sin(u), 0])},${minor})`
        )
    const corners = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1]
    ]
    const vertices = corners.map(([u, v]) => add(`VERTEX_POINT('',${point(position(u, v))})`))
    if (sharedVertex) vertices.fill(vertices[0])
    const curves = linearEdges
        ? corners.map(([u, v], index) => {
              const start = position(u, v)
              const end = position(...corners[(index + 1) % corners.length])
              const vector = add(`VECTOR('',${direction(end.map((value, axis) => value - start[axis]))},${lineVectorMagnitude})`)
              return add(`LINE('',${point(start)},${vector})`)
          })
        : [latitude(v0), meridian(u1), latitude(v1), meridian(u0)]
    if (sharedSplineSegments) {
        const radius = major + minor * Math.cos(v0)
        const delta = (u1 - u0) / sharedSplineSegments
        const control = (4 / 3) * Math.tan(delta / 4) * radius
        const poles = [point(position(u0, v0))]
        for (let i = 0; i < sharedSplineSegments; i++) {
            const a = u0 + i * delta
            const b = a + delta
            const start = position(a, v0)
            const end = position(b, v0)
            poles.push(
                point([start[0] - control * Math.sin(a), start[1] + control * Math.cos(a), start[2]]),
                point([end[0] + control * Math.sin(b), end[1] - control * Math.cos(b), end[2]]),
                point(end)
            )
        }
        const knots = Array.from({ length: sharedSplineSegments + 1 }, (_, i) => i * radius * delta)
        const mults = knots.map((_, i) => i === 0 || i === sharedSplineSegments ? 4 : 3)
        curves[0] = add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${poles}),.UNSPECIFIED.,.F.,.F.,(${mults}),(${knots}),.UNSPECIFIED.)`)
    }
    const physical = []
    const edges = curves.map((curve, i) => {
        const edge = add(`EDGE_CURVE('',${vertices[i]},${vertices[(i + 1) % 4]},${curve},.${linearEdges || i < 2 ? 'T' : 'F'}.)`)
        physical.push(edge)
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const wire = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${wire},.T.)`)
    const surface = add(`TOROIDAL_SURFACE('',${placement([0, 0, 0], [0, 0, 1], [1, 0, 0])},${major},${minor})`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${sameSense ? 'T' : 'F'}.)`)
    const faces = [face]
    if (sharedSplineSegments) {
        const radius = major + minor * Math.cos(v0)
        const base = position(u0, v0)[2]
        const height = minor * 1.37
        /** Emits a vertical side of the adjacent cylindrical trim. */
        const straight = (u) => {
            const start = position(u, v0)
            const end = add(`VERTEX_POINT('',${point([start[0], start[1], base - height])})`)
            const vector = add(`VECTOR('',${direction([0, 0, -1])},1.)`)
            const curve = add(`LINE('',${point(start)},${vector})`)
            return { end, curve }
        }
        const a = straight(u0)
        const b = straight(u1)
        const closing = add(`CIRCLE('',${placement([0, 0, base - height], [0, 0, 1], [1, 0, 0])},${radius})`)
        const aEdge = add(`EDGE_CURVE('',${vertices[0]},${a.end},${a.curve},.T.)`)
        const arc = add(`EDGE_CURVE('',${a.end},${b.end},${closing},.T.)`)
        const bEdge = add(`EDGE_CURVE('',${vertices[1]},${b.end},${b.curve},.T.)`)
        const boundary = [physical[0], aEdge, arc, bEdge].map((edge, i) =>
            add(`ORIENTED_EDGE('',*,*,${edge},.${i === 0 || i === 3 ? 'F' : 'T'}.)`)
        )
        const otherWire = add(`EDGE_LOOP('',(${boundary}))`)
        const otherBound = add(`FACE_OUTER_BOUND('',${otherWire},.T.)`)
        const cylinder = add(`CYLINDRICAL_SURFACE('',${placement([0, 0, base], [0, 0, 1], [1, 0, 0])},${radius})`)
        faces.push(add(`ADVANCED_FACE('',(${otherBound}),${cylinder},.T.)`))
    }
    const shell = add(`OPEN_SHELL('',(${faces}))`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solid = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${lengthPrecision ?? '1.E-7'}),${length},'','')`)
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
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`)
    return new TextEncoder().encode(
        `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    )
}
