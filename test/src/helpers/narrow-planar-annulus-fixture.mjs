/**
 * Builds two concentric circular trims whose coarse polygons cross despite disjoint curves.
 * @param {object} [options={}] Radius, radial clearance, seam phase, rigid placement and optional two adjoining inner faces.
 * @returns {Uint8Array} Synthetic trimmed planar geometry.
 */
export function buildNarrowPlanarAnnulusFixture({ radius = 8.3, gap = 0.018, phase = 0.37, rotated = false, fillHole = false } = {}) {
    const rows = []
    /** Appends a STEP record. */
    function add(id, value) {
        rows.push(`#${id}=${value};`)
    }
    /** Rotates an axis into a different world plane. */
    function rotate(value) {
        return rotated ? [value[2], value[0], value[1]] : value
    }
    /** Appends a placed point. */
    function point(id, value) {
        add(id, `CARTESIAN_POINT('',(${rotate(value).map((entry, axis) => entry + [1.7, -2.3, 0.9][axis]).join(',')}))`)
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
    add(11, `OPEN_SHELL('',(${fillHole ? '#12,#50,#60' : '#12'}))`)
    add(12, "ADVANCED_FACE('',(#13,#14),#20,.T.)")
    add(13, "FACE_BOUND('',#15,.T.)")
    add(14, "FACE_BOUND('',#16,.T.)")
    add(15, "EDGE_LOOP('',(#17))")
    add(16, "EDGE_LOOP('',(#18))")
    add(17, "ORIENTED_EDGE('',*,*,#30,.T.)")
    add(18, "ORIENTED_EDGE('',*,*,#31,.F.)")
    add(20, "PLANE('',#21)")
    add(21, "AXIS2_PLACEMENT_3D('',#100,#110,#111)")
    add(22, `CIRCLE('',#21,${radius})`)
    add(24, `CIRCLE('',#21,${radius - gap})`)
    add(30, "EDGE_CURVE('',#33,#33,#22,.T.)")
    add(31, "EDGE_CURVE('',#34,#34,#24,.T.)")
    add(33, "VERTEX_POINT('',#103)")
    add(34, "VERTEX_POINT('',#104)")
    point(100, [0, 0, 0])
    point(103, [radius, 0, 0])
    point(104, [(radius - gap) * Math.cos(phase), (radius - gap) * Math.sin(phase), 0])
    if (fillHole) {
        // The second annulus owns the first hole's physical edge. Its inner
        // rail also belongs to the disk, which has no edge on the narrow gap.
        add(50, "ADVANCED_FACE('',(#51,#52),#20,.T.)")
        add(51, "FACE_BOUND('',#53,.T.)")
        add(52, "FACE_BOUND('',#54,.T.)")
        add(53, "EDGE_LOOP('',(#55))")
        add(54, "EDGE_LOOP('',(#56))")
        add(55, "ORIENTED_EDGE('',*,*,#31,.T.)")
        add(56, "ORIENTED_EDGE('',*,*,#61,.F.)")
        add(60, "ADVANCED_FACE('',(#62),#20,.T.)")
        add(61, "EDGE_CURVE('',#66,#66,#67,.T.)")
        add(62, "FACE_BOUND('',#63,.T.)")
        add(63, "EDGE_LOOP('',(#64))")
        add(64, "ORIENTED_EDGE('',*,*,#61,.T.)")
        add(66, "VERTEX_POINT('',#105)")
        add(67, `CIRCLE('',#21,${radius / 2})`)
        point(105, [radius / 2, 0, 0])
    }
    add(110, `DIRECTION('',(${rotate([0, 0, 1]).join(',')}))`)
    add(111, `DIRECTION('',(${rotate([1, 0, 0]).join(',')}))`)
    add(40, "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''))")
    add(41, '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    add(42, '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    add(43, '(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    add(44, "UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','')")
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic planar face'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${rows.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}
