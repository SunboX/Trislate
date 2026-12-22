/**
 * Builds a period-open spindle wire or a cone with a complete retracing spur.
 * All entities are generated from dimensions and a proper placed frame.
 * @param {object} options Analytic support, dimensions and optional rotation.
 * @returns {Uint8Array} Minimal code-owned STEP surface model.
 */
export function buildDegeneratePeriodicSurfaceFixture({
    type = 'torus',
    radius = 0.73,
    minorRadius = 1.19,
    angle = 0.43,
    rotated = false,
    origin = [0.73, -1.2, 2.1],
    latitude = 0,
    phase = 0,
    pcurveDirection = 1,
    radialOffset = 0,
    faceSameSense = true,
    boundSameSense = true
} = {}) {
    const rows = []
    /** Appends one STEP entity. */
    function add(value) {
        rows.push(`#${rows.length + 1}=${value};`)
        return `#${rows.length}`
    }
    /** Rotates a local vector without reflection. */
    function rotate(value) {
        return rotated ? [value[2], value[0], value[1]] : value
    }
    /** Emits a placed geometric point. */
    function point(value) {
        return add(
            `CARTESIAN_POINT('',(${rotate(value)
                .map((v, axis) => v + origin[axis])
                .join(',')}))`
        )
    }
    /** Emits a direction in the same frame. */
    function direction(value) {
        return add(`DIRECTION('',(${rotate(value).join(',')}))`)
    }
    const application = add("APPLICATION_CONTEXT('mechanical design')")
    const productContext = add(`PRODUCT_CONTEXT('',${application},'mechanical')`)
    const product = add(`PRODUCT('surface','surface','',(${productContext}))`)
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const definitionContext = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`)
    const definition = add(`PRODUCT_DEFINITION('','','',${formation},${definitionContext})`)
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const frame = add(`AXIS2_PLACEMENT_3D('',${point([0, 0, 0])},${direction([0, 0, 1])},${direction([1, 0, 0])})`)
    const surface =
        type === 'torus'
            ? add(`TOROIDAL_SURFACE('',${frame},${radius},${minorRadius})`)
            : add(`CONICAL_SURFACE('',${frame},${radius},${angle})`)
    const edges = []
    if (type === 'torus') {
        const radial = radius + minorRadius * Math.cos(latitude)
        const base = point([
            radial * Math.cos(phase) + radialOffset,
            radial * Math.sin(phase),
            minorRadius * Math.sin(latitude)
        ])
        const first = add(`VERTEX_POINT('',${base})`),
            last = add(`VERTEX_POINT('',${base})`)
        const line = add(`LINE('',${base},${add(`VECTOR('',${direction([0, 1, 0])},0.003)`)})`)
        const uvOrigin = add(phase === 0 && latitude === 0 ? "CARTESIAN_POINT('',(0.,0.))" : `CARTESIAN_POINT('',(${phase},${latitude}))`)
        const uvDirection = add(pcurveDirection === 1 ? "DIRECTION('',(1.,0.))" : `DIRECTION('',(${pcurveDirection},0.))`)
        const uvLine = add(`LINE('',${uvOrigin},${add(`VECTOR('',${uvDirection},1.)`)})`)
        const uvContext = add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))")
        const representation = add(`DEFINITIONAL_REPRESENTATION('',(${uvLine}),${uvContext})`)
        const pcurve = add(`PCURVE('',${surface},${representation})`)
        const curve = add(`SURFACE_CURVE('',${line},(${pcurve}),.PCURVE_S1.)`)
        const edge = add(`EDGE_CURVE('',${first},${last},${curve},.T.)`)
        edges.push(add(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
    } else {
        const base = point([radius, 0, 0]),
            height = radius / Math.tan(angle)
        const far = point([0, 0, height])
        const first = add(`VERTEX_POINT('',${base})`),
            last = add(`VERTEX_POINT('',${far})`)
        const circle = add(`CIRCLE('',${frame},${radius})`)
        const rim = add(`EDGE_CURVE('',${first},${first},${circle},.T.)`)
        const line = add(`LINE('',${base},${add(`VECTOR('',${direction([-radius, 0, height])},1.)`)})`)
        const spur = add(`EDGE_CURVE('',${first},${last},${line},.T.)`)
        edges.push(
            add(`ORIENTED_EDGE('',*,*,${rim},.T.)`),
            add(`ORIENTED_EDGE('',*,*,${spur},.T.)`),
            add(`ORIENTED_EDGE('',*,*,${spur},.F.)`)
        )
    }
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.${boundSameSense ? 'T' : 'F'}.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${faceSameSense ? 'T' : 'F'}.)`)
    const shell = add(`OPEN_SHELL('',(${face}))`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angular = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solid = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${length},'','')`)
    const context = add(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angular},${solid}))REPRESENTATION_CONTEXT('',''))`
    )
    const representation = add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context})`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`)
    return new TextEncoder().encode(
        `ISO-10303-21;HEADER;FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;\n${rows.join('\n')}\nENDSEC;END-ISO-10303-21;`
    )
}
