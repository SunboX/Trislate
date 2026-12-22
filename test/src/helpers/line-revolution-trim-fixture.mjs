/** Builds a code-owned ruled analytic trim with optional split circular rails and spline meridians. */
export function buildLineRevolutionTrimFixture({
    radius = 4.3,
    cylinderRadius = radius,
    height = 2.8,
    taper = -0.35,
    angle = 1.1,
    startAngle = 0.23,
    splitRail = false,
    scale = 1,
    rotated = false,
    directCone = false,
    splineRails = false,
    splineLowerRail = false,
    splineUpperRail = false,
    directCylinder = false,
    lineMeridians = false,
    splineRailExtension = 0,
    meridianRadialOffset = 0,
    splineBasis = false
} = {}) {
    const rows = []
    let next = 100
    /** Appends an entity and returns its STEP reference. */
    function add(value, id = next++) {
        rows.push(`#${id}=${value};`)
        return `#${id}`
    }
    /** Applies a proper cyclic rotation. */
    function rotate(point) {
        return rotated ? [point[2], point[0], point[1]] : point
    }
    /** Emits a point in the synthetic document's frame. */
    function point(value) {
        return add(
            `CARTESIAN_POINT('',(${rotate(value)
                .map((coordinate, axis) => coordinate * scale + [1.1, -2.3, 3.7][axis])
                .join(',')}))`
        )
    }
    /** Emits a direction. */
    function direction(value) {
        return add(`DIRECTION('',(${rotate(value).join(',')}))`)
    }
    /** Emits a placement aligned with the revolution axis. */
    function placement(z) {
        return add(`AXIS2_PLACEMENT_3D('',${point([0, 0, z])},${direction([0, 0, 1])},${direction([1, 0, 0])})`)
    }
    /** Emits one radial point on a rail. */
    function railPoint(z, u) {
        const r = radius + taper * z
        return point([r * Math.cos(u), r * Math.sin(u), z])
    }
    const lower = add(`CIRCLE('',${placement(0)},${radius * scale})`)
    const upper = add(`CIRCLE('',${placement(height)},${(radius + taper * height) * scale})`)
    const angles = splitRail ? [startAngle, startAngle + angle * 0.43, startAngle + angle] : [startAngle, startAngle + angle]
    const lowVertices = angles.map((u) => add(`VERTEX_POINT('',${railPoint(0, u)})`))
    const highVertices = [angles[0], angles.at(-1)].map((u) => add(`VERTEX_POINT('',${railPoint(height, u)})`))
    const edges = []
    /** Adds one oriented edge occurrence to the wire. */
    function edge(start, end, curve, sameSense = true) {
        const reference = add(`EDGE_CURVE('',${start},${end},${curve},.${sameSense ? 'T' : 'F'}.)`)
        edges.push(add(`ORIENTED_EDGE('',*,*,${reference},.T.)`))
    }
    /** Emits an exact rational quadratic circular arc as a B-spline source curve. */
    function splineRail(z, first, last) {
        first -= splineRailExtension
        last += splineRailExtension
        const middle = (first + last) / 2
        const weight = Math.cos((last - first) / 2)
        const r = radius + taper * z
        const poles = [
            railPoint(z, first),
            point([(r * Math.cos(middle)) / weight, (r * Math.sin(middle)) / weight, z]),
            railPoint(z, last)
        ]
        return add(
            `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.)` +
                `B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()` +
                `RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''))`
        )
    }
    for (let index = 0; index + 1 < angles.length; index += 1) {
        edge(lowVertices[index], lowVertices[index + 1], splineRails || splineLowerRail ? splineRail(0, angles[index], angles[index + 1]) : lower)
    }
    /** Emits a line meridian or a quadratic rail with optional radial approximation error. */
    function meridian(u) {
        if (lineMeridians) {
            return add(`LINE('',${railPoint(0, u)},${add(`VECTOR('',${direction([taper * Math.cos(u), taper * Math.sin(u), 1])},1.)`)})`)
        }
        const poles = [0, height * 0.5, height].map((z, index) => {
            const r = radius + taper * z + (index === 1 ? meridianRadialOffset : 0)
            return point([r * Math.cos(u), r * Math.sin(u), z])
        })
        return add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
    }
    edge(lowVertices.at(-1), highVertices[1], meridian(angles.at(-1)))
    edge(highVertices[1], highVertices[0], splineRails || splineUpperRail ? splineRail(height, angles[0], angles.at(-1)) : upper, false)
    edge(highVertices[0], lowVertices[0], meridian(angles[0]), false)
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const basis = splineBasis ? meridian(0) : add(`LINE('',${point([radius, 0, 0])},${add(`VECTOR('',${direction([taper, 0, 1])},1.)`)})`)
    const axis = add(`AXIS1_PLACEMENT('',${point([0, 0, 0])},${direction([0, 0, 1])})`)
    const surface = directCylinder
        ? add(`CYLINDRICAL_SURFACE('',${placement(0)},${cylinderRadius * scale})`)
        : directCone
          ? add(
                `CONICAL_SURFACE('',${add(
                    `AXIS2_PLACEMENT_3D('',${point([0, 0, 0])},` + `${direction([0, 0, taper < 0 ? -1 : 1])},${direction([1, 0, 0])})`
                )},` + `${radius * scale},${Math.abs(Math.atan(taper))})`
            )
          : add(`SURFACE_OF_REVOLUTION('',${basis},${axis})`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.T.)`)
    const shell = add(`OPEN_SHELL('',(${face}))`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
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
    return `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
}
