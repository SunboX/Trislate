/** Builds a synthetic torus bounded by a closed meridian and two non-diametric circular arcs. */
export function buildSplitMeridianTorusFixture({
    scale = 1,
    reversed = true,
    rotated = false,
    reverseSurfaceReference = false,
    secondMeridianAngle = Math.PI,
    splitAngle = 0.7,
    splitWireFirst = false,
    firstMeridianPhase = 0,
    secondMeridianClosed = false,
    capFirstMeridian = false,
    millimetersPerUnit = 1,
    lengthUnitName = 'length unit'
} = {}) {
    const rows = []
    const translation = [3, -2, 4]
    /** Adds one STEP record. */
    function add(id, body) {
        rows.push(`#${id}=${body};`)
    }
    /** Applies an optional proper cyclic rotation to a vector. */
    function rotate(vector) {
        return rotated ? [vector[2], vector[0], vector[1]] : vector
    }
    /** Adds a scaled and translated Cartesian point. */
    function point(id, coordinates) {
        const values = rotate(coordinates).map((value, axis) => (value * scale + translation[axis]).toPrecision(16))
        add(id, `CARTESIAN_POINT('',(${values.join(',')}))`)
    }
    /** Adds a direction in the same rotated frame. */
    function direction(id, coordinates) {
        add(id, `DIRECTION('',(${rotate(coordinates).join(',')}))`)
    }
    add(1, "APPLICATION_CONTEXT('mechanical design')")
    add(2, "PRODUCT_CONTEXT('',#1,'mechanical')")
    add(3, "PRODUCT('surface','surface','',(#2))")
    add(4, "PRODUCT_DEFINITION_FORMATION('','',#3)")
    add(5, "PRODUCT_DEFINITION_CONTEXT('',#1,'design')")
    add(6, "PRODUCT_DEFINITION('','',#4,#5)")
    add(7, "PRODUCT_DEFINITION_SHAPE('','',#6)")
    add(8, 'SHAPE_DEFINITION_REPRESENTATION(#7,#9)')
    add(9, "MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#10),#40)")
    add(10, "SHELL_BASED_SURFACE_MODEL('',(#11))")
    add(11, `OPEN_SHELL('',(${capFirstMeridian ? '#12,#60' : '#12'}))`)
    add(12, `ADVANCED_FACE('',(${splitWireFirst ? '#14,#13' : '#13,#14'}),#20,.T.)`)
    add(13, "FACE_BOUND('',#15,.T.)")
    add(14, "FACE_BOUND('',#16,.T.)")
    add(15, "EDGE_LOOP('',(#17))")
    add(16, `EDGE_LOOP('',(${secondMeridianClosed ? '#18' : reversed ? '#18,#19' : '#19,#18'}))`)
    add(17, "ORIENTED_EDGE('',*,*,#30,.T.)")
    add(18, `ORIENTED_EDGE('',*,*,#31,${reversed ? '.F.' : '.T.'})`)
    add(19, `ORIENTED_EDGE('',*,*,#32,${reversed ? '.F.' : '.T.'})`)
    add(20, `TOROIDAL_SURFACE('',#21,${5 * scale},${0.8 * scale})`)
    add(21, `AXIS2_PLACEMENT_3D('',#100,#110,#${reverseSurfaceReference ? 115 : 111})`)
    add(22, `CIRCLE('',#23,${0.8 * scale})`)
    add(23, "AXIS2_PLACEMENT_3D('',#101,#112,#111)")
    add(24, `CIRCLE('',#25,${0.8 * scale})`)
    add(25, "AXIS2_PLACEMENT_3D('',#102,#113,#114)")
    add(30, "EDGE_CURVE('',#33,#33,#22,.T.)")
    add(31, `EDGE_CURVE('',#35,${secondMeridianClosed ? '#35' : '#34'},#24,.T.)`)
    add(32, "EDGE_CURVE('',#34,#35,#24,.T.)")
    add(33, "VERTEX_POINT('',#103)")
    add(34, "VERTEX_POINT('',#104)")
    add(35, "VERTEX_POINT('',#105)")
    point(100, [0, 0, 0])
    point(101, [5, 0, 0])
    const secondRadial = secondMeridianAngle === Math.PI ? [-1, 0, 0] : [Math.cos(secondMeridianAngle), Math.sin(secondMeridianAngle), 0]
    point(
        102,
        secondRadial.map((value) => value * 5)
    )
    point(103, [5 + 0.8 * Math.cos(firstMeridianPhase), 0, 0.8 * Math.sin(firstMeridianPhase)])
    point(
        104,
        secondRadial.map((value) => value * 5.8)
    )
    point(
        105,
        secondRadial.map((value, axis) => value * (5 + 0.8 * Math.cos(splitAngle)) + (axis === 2 ? 0.8 * Math.sin(splitAngle) : 0))
    )
    direction(110, [0, 0, 1])
    direction(111, [1, 0, 0])
    direction(112, [0, -1, 0])
    direction(113, [secondRadial[1], -secondRadial[0], 0])
    direction(114, secondRadial)
    direction(115, [-1, 0, 0])
    if (capFirstMeridian) {
        // The first meridian traverses increasing V, so torus material lies on
        // its negative-U side. Its planar cap consequently points along +Y.
        add(60, "ADVANCED_FACE('',(#61),#64,.F.)")
        add(61, "FACE_OUTER_BOUND('',#62,.T.)")
        add(62, "EDGE_LOOP('',(#63))")
        add(63, "ORIENTED_EDGE('',*,*,#30,.F.)")
        add(64, "PLANE('',#23)")
    }
    add(
        40,
        "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''))"
    )
    if (millimetersPerUnit === 1) {
        add(41, '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    } else {
        add(41, `(CONVERSION_BASED_UNIT('${lengthUnitName}',#45)LENGTH_UNIT()NAMED_UNIT(#47))`)
        add(45, `LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${millimetersPerUnit}),#46)`)
        add(46, '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
        add(47, 'DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.)')
    }
    add(42, '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    add(43, '(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    add(44, "UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','')")
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic torus'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${rows.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}
