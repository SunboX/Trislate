/** Builds a synthetic cylinder with optional contractible holes and two rails requiring a missing-seam repair. */
export function buildSeparateCircularCylinderFixture({
    radius = 2.7,
    height = 5.3,
    firstAngle = 0.3,
    secondAngle = 2.1,
    scale = 1,
    rotated = false,
    faceSameSense = false,
    includeCircularBounds = true,
    includeCylinder = true,
    coneSameSense = false,
    coneSharedEdgeSense = true,
    holes = [],
    surfaceAxis = [0, 0, 1],
    secondRailTilt = 0,
    secondRailPhase = 0,
    coneContinuation = false,
    apexPredecessor = false,
    sphericalCap = null,
    intersectingCylinder = null,
    secondRailSpline = false,
    secondRailSplineKnotOrigin = 0,
    secondRailSplineVertexKnot = null,
    forwardRailOccurrences = false
} = {}) {
    const rows = []
    /** Appends a STEP entity. */
    function add(id, value) {
        rows.push(`#${id}=${value};`)
    }
    /** Applies a proper cyclic rotation to an arbitrary vector. */
    function rotate(value) {
        return rotated ? [value[2], value[0], value[1]] : value
    }
    /** Creates a translated geometric point without source-identifying coordinates. */
    function point(id, value) {
        const coordinates = rotate(value).map((entry, axis) => entry * scale + [1.3, -2.7, 4.1][axis])
        add(id, `CARTESIAN_POINT('',(${coordinates.join(',')}))`)
    }
    /** Creates an axis direction. */
    function direction(id, value) {
        add(id, `DIRECTION('',(${rotate(value).join(',')}))`)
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
    const faceIds = includeCylinder ? ['#12'] : []
    if (apexPredecessor) faceIds.unshift('#70')
    else if (coneContinuation) faceIds.push('#70')
    if (sphericalCap?.first) faceIds.unshift('#120')
    else if (sphericalCap) faceIds.push('#120')
    if (intersectingCylinder?.first) faceIds.unshift('#130')
    else if (intersectingCylinder) faceIds.push('#130')
    add(11, `OPEN_SHELL('',(${faceIds.join(',')}))`)
    if (sphericalCap) {
        add(120, "ADVANCED_FACE('',(#121),#124,.T.)")
        add(121, "FACE_OUTER_BOUND('',#122,.T.)")
        add(122, "EDGE_LOOP('',(#123))")
        add(123, "ORIENTED_EDGE('',*,*,#31,.T.)")
        add(124, `SPHERICAL_SURFACE('',#125,${radius * scale})`)
        add(125, "AXIS2_PLACEMENT_3D('',#102,#126,#127)")
        direction(126, sphericalCap.axis)
        direction(127, sphericalCap.xDirection ?? [0, 1, 0])
    }
    if (intersectingCylinder) {
        // Reflect the first cylinder axis through the ellipse plane. Both
        // cylinders then contain the same tilted ellipse as a physical edge.
        const { length, meridian, vertexAngle } = intersectingCylinder
        const cosine = Math.cos(2 * secondRailTilt)
        const sine = Math.sin(2 * secondRailTilt)
        const phaseX = Math.cos(secondRailPhase)
        const phaseY = Math.sin(secondRailPhase)
        const axis = [-sine * phaseX, -sine * phaseY, cosine]
        const xAxis = [cosine * phaseX, cosine * phaseY, sine]
        const yAxis = [-phaseY, phaseX, 0]
        /** Forms a unit radial direction on the second cylinder. */
        function radial(angle) {
            return xAxis.map((value, i) => value * Math.cos(angle) + yAxis[i] * Math.sin(angle))
        }
        const center = axis.map((value, i) => value * length + (i === 2 ? height : 0))
        const vertexDirection = radial(vertexAngle)
        add(130, "ADVANCED_FACE('',(#131,#132),#140,.T.)")
        add(131, "FACE_BOUND('',#133,.T.)")
        add(132, "FACE_BOUND('',#134,.T.)")
        add(133, "EDGE_LOOP('',(#135))")
        add(134, "EDGE_LOOP('',(#136))")
        add(135, "ORIENTED_EDGE('',*,*,#31,.T.)")
        add(136, "ORIENTED_EDGE('',*,*,#151,.T.)")
        add(140, `CYLINDRICAL_SURFACE('',#141,${radius * scale})`)
        add(141, "AXIS2_PLACEMENT_3D('',#102,#142,#143)")
        direction(142, axis)
        direction(143, radial(meridian))
        add(151, "EDGE_CURVE('',#152,#152,#155,.T.)")
        add(152, "VERTEX_POINT('',#153)")
        point(153, center.map((value, i) => value + radius * vertexDirection[i]))
        add(155, `CIRCLE('',#156,${radius * scale})`)
        add(156, "AXIS2_PLACEMENT_3D('',#157,#142,#143)")
        point(157, center)
    }
    const holeBounds = holes.map((unused, index) => `#${200 + index * 100}`)
    const bounds = includeCircularBounds ? ['#13', '#14', ...holeBounds] : holeBounds
    add(12, `ADVANCED_FACE('',(${bounds.join(',')}),#20,.${faceSameSense ? 'T' : 'F'}.)`)
    add(13, "FACE_BOUND('',#15,.T.)")
    add(14, "FACE_BOUND('',#16,.T.)")
    add(15, "EDGE_LOOP('',(#17))")
    add(16, "EDGE_LOOP('',(#18))")
    const railSense = forwardRailOccurrences ? '.T.' : '.F.'
    add(17, `ORIENTED_EDGE('',*,*,#30,${railSense})`)
    add(18, `ORIENTED_EDGE('',*,*,#31,${railSense})`)
    add(20, `CYLINDRICAL_SURFACE('',#21,${radius * scale})`)
    add(21, "AXIS2_PLACEMENT_3D('',#100,#113,#111)")
    add(22, `CIRCLE('',#23,${radius * scale})`)
    add(23, "AXIS2_PLACEMENT_3D('',#101,#110,#111)")
    let secondRailVertexPoint = 104
    if (secondRailSpline) {
        const base = 1000 + holes.length * 100
        // Each even pole is the actual on-curve point at a quarter-circle knot.
        if (secondRailSplineVertexKnot !== null) secondRailVertexPoint = base + 2 * secondRailSplineVertexKnot
        const knots = [0, 1, 2, 3, 4].map((offset) => {
            const value = secondRailSplineKnotOrigin + offset
            return Number.isInteger(value) ? value + '.' : String(value)
        })
        const controls = [
            [1, 0],
            [1, 1],
            [0, 1],
            [-1, 1],
            [-1, 0],
            [-1, -1],
            [0, -1],
            [1, -1],
            [1, 0]
        ]
        const cosine = Math.cos(secondAngle)
        const sine = Math.sin(secondAngle)
        controls.forEach(([x, y], index) => {
            const radialX = radius * (cosine * x + sine * y)
            const radialY = radius * (sine * x - cosine * y)
            point(base + index, [
                radialX,
                radialY,
                height + (radialX * Math.cos(secondRailPhase) + radialY * Math.sin(secondRailPhase)) * Math.tan(secondRailTilt)
            ])
        })
        const weights = controls.map((unused, index) => (index % 2 === 0 ? 1 : Math.SQRT1_2))
        add(
            24,
            `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${controls.map((unused, index) => `#${base + index}`).join(',')}),` +
                `.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(${knots.join(',')}),.UNSPECIFIED.)` +
                `CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''))`
        )
    } else {
        add(
            24,
            secondRailTilt === 0
                ? `CIRCLE('',#25,${radius * scale})`
                : `ELLIPSE('',#25,${(radius * scale) / Math.cos(secondRailTilt)},${radius * scale})`
        )
    }
    add(25, "AXIS2_PLACEMENT_3D('',#102,#112,#114)")
    add(30, "EDGE_CURVE('',#33,#33,#22,.T.)")
    add(31, "EDGE_CURVE('',#34,#34,#24,.T.)")
    add(33, "VERTEX_POINT('',#103)")
    add(34, `VERTEX_POINT('',#${secondRailVertexPoint})`)
    point(100, [0, 0, 0])
    point(101, [0, 0, 0])
    point(102, [0, 0, height])
    point(103, [radius * Math.cos(firstAngle), radius * Math.sin(firstAngle), 0])
    point(104, [
        radius * Math.cos(secondAngle),
        radius * Math.sin(secondAngle),
        height + radius * Math.tan(secondRailTilt) * Math.cos(secondAngle - secondRailPhase)
    ])
    direction(110, [0, 0, 1])
    direction(111, [1, 0, 0])
    direction(112, [
        Math.sin(secondRailTilt) * Math.cos(secondRailPhase),
        Math.sin(secondRailTilt) * Math.sin(secondRailPhase),
        -Math.cos(secondRailTilt)
    ])
    direction(113, surfaceAxis)
    direction(114, [
        Math.cos(secondRailTilt) * Math.cos(secondRailPhase),
        Math.cos(secondRailTilt) * Math.sin(secondRailPhase),
        Math.sin(secondRailTilt)
    ])
    if (apexPredecessor) {
        const coneHeight = height * 0.4
        add(70, "ADVANCED_FACE('',(#71,#72),#90,.F.)")
        add(71, "FACE_BOUND('',#73,.T.)")
        add(72, "FACE_BOUND('',#74,.T.)")
        add(73, "VERTEX_LOOP('',#95)")
        add(74, "EDGE_LOOP('',(#75))")
        add(75, "ORIENTED_EDGE('',*,*,#30,.T.)")
        add(95, "VERTEX_POINT('',#96)")
        point(96, [0, 0, -coneHeight])
        add(90, `CONICAL_SURFACE('',#91,${radius * scale},${Math.atan(radius / coneHeight)})`)
        add(91, "AXIS2_PLACEMENT_3D('',#100,#110,#111)")
    } else if (coneContinuation) {
        const coneHeight = height * 0.4
        const outerRadius = radius * 1.4
        add(70, `ADVANCED_FACE('',(#71,#72),#90,.${coneSameSense ? 'T' : 'F'}.)`)
        add(71, "FACE_BOUND('',#73,.T.)")
        add(72, "FACE_BOUND('',#74,.T.)")
        add(73, "EDGE_LOOP('',(#75))")
        add(74, "EDGE_LOOP('',(#76))")
        add(75, `ORIENTED_EDGE('',*,*,#31,.${coneSharedEdgeSense ? 'T' : 'F'}.)`)
        add(76, "ORIENTED_EDGE('',*,*,#80,.T.)")
        add(80, "EDGE_CURVE('',#81,#81,#84,.T.)")
        add(81, "VERTEX_POINT('',#82)")
        point(82, [outerRadius * Math.cos(firstAngle), outerRadius * Math.sin(firstAngle), height + coneHeight])
        point(83, [0, 0, height + coneHeight])
        add(84, `CIRCLE('',#85,${outerRadius * scale})`)
        add(85, "AXIS2_PLACEMENT_3D('',#83,#110,#111)")
        add(90, `CONICAL_SURFACE('',#91,${radius * scale},${Math.atan((outerRadius - radius) / coneHeight)})`)
        add(91, "AXIS2_PLACEMENT_3D('',#102,#110,#92)")
        direction(92, [Math.cos(secondAngle), Math.sin(secondAngle), 0])
    }
    for (let index = 0; index < holes.length; index += 1) {
        const { startAngle, endAngle, lower = height * 0.35, upper = height * 0.65, splineRails = false, boundSameSense = true } = holes[index]
        const base = 200 + index * 100
        add(base, `FACE_BOUND('',#${base + 1},.${boundSameSense ? 'T' : 'F'}.)`)
        add(base + 1, `EDGE_LOOP('',(#${base + 2},#${base + 3},#${base + 4},#${base + 5}))`)
        const coordinates = [
            [startAngle, lower],
            [endAngle, lower],
            [endAngle, upper],
            [startAngle, upper]
        ]
        for (let corner = 0; corner < 4; corner += 1) {
            const [angle, z] = coordinates[corner]
            point(base + 20 + corner, [radius * Math.cos(angle), radius * Math.sin(angle), z])
            add(base + 10 + corner, `VERTEX_POINT('',#${base + 20 + corner})`)
            add(base + 2 + corner, `ORIENTED_EDGE('',*,*,#${base + 30 + corner},.T.)`)
        }
        for (const [offset, z] of [
            [0, lower],
            [2, upper]
        ]) {
            if (splineRails) {
                // A rational quadratic circular arc is exact on the cylinder and gives a
                // contractible mixed B-spline/line wire without source-derived geometry.
                const halfSweep = (endAngle - startAngle) / 2
                const midAngle = (startAngle + endAngle) / 2
                const weight = Math.cos(halfSweep)
                if (!(weight > 0)) throw new Error('Synthetic rational arc must span less than pi')
                const poles = [
                    [radius * Math.cos(startAngle), radius * Math.sin(startAngle), z],
                    [(radius * Math.cos(midAngle)) / weight, (radius * Math.sin(midAngle)) / weight, z],
                    [radius * Math.cos(endAngle), radius * Math.sin(endAngle), z]
                ]
                const poleIds = poles.map((value, index) => {
                    const id = base + 70 + offset * 3 + index
                    point(id, value)
                    return `#${id}`
                })
                add(
                    base + 60 + offset,
                    `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poleIds.join(',')}),.UNSPECIFIED.,.F.,.F.)` +
                        `B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()` +
                        `RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''))`
                )
            } else {
                point(base + 40 + offset, [0, 0, z])
                add(base + 50 + offset, `AXIS2_PLACEMENT_3D('',#${base + 40 + offset},#110,#111)`)
                add(base + 60 + offset, `CIRCLE('',#${base + 50 + offset},${radius * scale})`)
            }
            add(
                base + 30 + offset,
                `EDGE_CURVE('',#${base + 10 + offset},#${base + 10 + ((offset + 1) % 4)},#${base + 60 + offset},.${offset === 0 ? 'T' : 'F'}.)`
            )
        }
        for (const offset of [1, 3]) {
            add(base + 60 + offset, `VECTOR('',#${offset === 1 ? 110 : 112},1.)`)
            add(base + 50 + offset, `LINE('',#${base + 20 + offset},#${base + 60 + offset})`)
            add(base + 30 + offset, `EDGE_CURVE('',#${base + 10 + offset},#${base + 10 + ((offset + 1) % 4)},#${base + 50 + offset},.T.)`)
        }
    }
    add(
        40,
        "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#44))GLOBAL_UNIT_ASSIGNED_CONTEXT((#41,#42,#43))REPRESENTATION_CONTEXT('',''))"
    )
    add(41, '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    add(42, '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    add(43, '(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    add(44, "UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#41,'','')")
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic cylinder'),'2;1');
FILE_NAME('synthetic','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${rows.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}
