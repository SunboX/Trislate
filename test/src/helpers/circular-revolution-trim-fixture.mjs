/** Builds a code-owned off-axis circular meridian and its four circular trim edges. */
export function buildCircularRevolutionTrimFixture({
    radius = 4.3,
    meridianRadius = 1.2,
    phase = 0.037,
    firstU = 0.23,
    lastU = 2.4,
    firstV = 0.12,
    lastV = 1.31,
    boundSameSense = true,
    faceSameSense = true,
    trimBasisEnd = null,
    rotated = false,
    scale = 1
} = {}) {
    const rows = []
    let next = 100
    /** Appends one STEP record. */
    function add(body, id = next++) {
        rows.push(`#${id}=${body};`)
        return `#${id}`
    }
    /** Applies an independent proper frame rotation. */
    function rotate(p) {
        return rotated ? [p[2], p[0], p[1]] : p
    }
    /** Emits a point in a translated frame. */
    function point(p) {
        return add(
            `CARTESIAN_POINT('',(${rotate(p)
                .map((v, i) => v * scale + [1.1, -2.3, 3.7][i])
                .join(',')}))`
        )
    }
    /** Emits a direction. */
    function direction(p) {
        return add(`DIRECTION('',(${rotate(p).join(',')}))`)
    }
    /** Emits a circle from its frame and radius. */
    function circle(center, normal, xAxis, r) {
        return add(`CIRCLE('',${add(`AXIS2_PLACEMENT_3D('',${point(center)},${direction(normal)},${direction(xAxis)})`)},${r * scale})`)
    }
    /** Evaluates a meridian point before rotation about the axis. */
    function value(u, v) {
        const r = radius + meridianRadius * Math.cos(v + phase)
        return [r * Math.cos(u), r * Math.sin(u), meridianRadius * Math.sin(v + phase)]
    }
    const vertices = [
        [firstU, firstV],
        [lastU, firstV],
        [lastU, lastV],
        [firstU, lastV]
    ].map(([u, v]) => add(`VERTEX_POINT('',${point(value(u, v))})`))
    /** Emits a parallel circle around the revolution axis. */
    function parallel(v) {
        return circle([0, 0, meridianRadius * Math.sin(v + phase)], [0, 0, 1], [1, 0, 0], radius + meridianRadius * Math.cos(v + phase))
    }
    /** Emits a circular meridian at a fixed revolution angle. */
    function meridian(u) {
        return circle(
            [radius * Math.cos(u), radius * Math.sin(u), 0],
            [Math.sin(u), -Math.cos(u), 0],
            [Math.cos(phase) * Math.cos(u), Math.cos(phase) * Math.sin(u), Math.sin(phase)],
            meridianRadius
        )
    }
    const curves = [parallel(firstV), meridian(lastU), parallel(lastV), meridian(firstU)]
    const edges = curves.map((curve, i) => {
        const edge = add(`EDGE_CURVE('',${vertices[i]},${vertices[(i + 1) % 4]},${curve},.${i < 2 ? 'T' : 'F'}.)`)
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.${boundSameSense ? 'T' : 'F'}.)`)
    let basis = meridian(0)
    if (trimBasisEnd !== null)
        basis = add(`TRIMMED_CURVE('',${basis},(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(${trimBasisEnd})),.T.,.PARAMETER.)`)
    const axis = add(`AXIS1_PLACEMENT('',${point([0, 0, 0])},${direction([0, 0, 1])})`)
    const surface = add(`SURFACE_OF_REVOLUTION('',${basis},${axis})`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${faceSameSense ? 'T' : 'F'}.)`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${add(`OPEN_SHELL('',(${face}))`)}))`)
    add("APPLICATION_CONTEXT('mechanical design')", 1)
    add("PRODUCT_CONTEXT('',#1,'mechanical')", 2)
    add("PRODUCT('trim','trim','',(#2))", 3)
    add("PRODUCT_DEFINITION_FORMATION('','',#3)", 4)
    add("PRODUCT_DEFINITION_CONTEXT('',#1,'design')", 5)
    add("PRODUCT_DEFINITION('','',#4,#5)", 6)
    add("PRODUCT_DEFINITION_SHAPE('','',#6)", 7)
    add('SHAPE_DEFINITION_REPRESENTATION(#7,#9)', 8)
    add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),#40)`, 9)
    add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))', 41)
    add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))', 42)
    add('(NAMED_UNIT(*)SOLID_ANGLE_UNIT()SI_UNIT($,.STERADIAN.))', 43)
    add("(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''))", 40)
    return new TextEncoder().encode(
        `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    )
}
