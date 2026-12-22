/**
 * Creates a minimal STEP B-spline curve entity for synthetic tolerance and projection tests.
 *
 * @param {number[][]} controlPoints Curve control points.
 * @returns {object} STEP-like B-spline entity.
 */
export function createBsplineCurveEntity(controlPoints) {
    return {
        name: 'B_SPLINE_CURVE_WITH_KNOTS',
        linkedArgs: [
            '',
            2,
            controlPoints.map((point) => ({
                name: 'CARTESIAN_POINT',
                linkedArgs: ['', point]
            })),
            '.UNSPECIFIED.',
            false,
            false,
            [3, 3],
            [0, 1]
        ]
    }
}

/**
 * Builds a bilinear square with a split boundary and opposed adjacent quadratic curve bases.
 *
 * Its first edge runs from (2, 0, 0) to (1, 0, 0). The next curve has the opposite basis
 * orientation, letting reference missing-pcurve healing reuse the shared endpoint from its cache.
 *
 * @returns {{source: string, faceId: number, predecessorEdgeId: number}} Code-owned STEP fixture.
 */
export function createSplitSplineBoundaryFixture() {
    const records = []

    /** Appends a STEP entity and returns its numeric identifier. */
    function entity(body) {
        records.push(`#${records.length + 1}=${body};`)
        return records.length
    }

    /** Appends a Cartesian point with valid STEP real literals. */
    function point(coordinates) {
        const values = coordinates.map((value) => Number.isInteger(value) ? `${value}.` : String(value))
        return entity(`CARTESIAN_POINT('',(${values.join(',')}))`)
    }

    const application = entity("APPLICATION_CONTEXT('configuration controlled 3d designs of mechanical parts and assemblies')")
    entity(`APPLICATION_PROTOCOL_DEFINITION('international standard','config_control_design',1994,#${application})`)
    const productContext = entity(`PRODUCT_CONTEXT('',#${application},'mechanical')`)
    const product = entity(`PRODUCT('sample','sample','',(#${productContext}))`)
    const formation = entity(`PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',#${product},.NOT_KNOWN.)`)
    const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('part definition',#${application},'design')`)
    const definition = entity(`PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`)
    const definitionShape = entity(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`)
    const length = entity('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))')
    const angle = entity('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))')
    const solidAngle = entity('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())')
    const uncertainty = entity(
        `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#${length},'distance_accuracy_value','')`
    )
    const context = entity(
        '(GEOMETRIC_REPRESENTATION_CONTEXT(3) ' +
        `GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertainty})) ` +
        `GLOBAL_UNIT_ASSIGNED_CONTEXT((#${length},#${angle},#${solidAngle})) REPRESENTATION_CONTEXT('',''))`
    )
    const coordinates = [[2, 0, 0], [1, 0, 0], [0, 0, 0], [0, 2, 0], [2, 2, 0]]
    const pointIds = coordinates.map(point)
    const vertices = pointIds.map((id) => entity(`VERTEX_POINT('',#${id})`))
    const surface = entity(
        `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((#${pointIds[2]},#${pointIds[3]}),(#${pointIds[0]},#${pointIds[4]})),` +
        '.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)'
    )
    const edgeIds = []
    const orientedEdgeIds = []
    for (let index = 0; index < coordinates.length; index += 1) {
        const next = (index + 1) % coordinates.length
        const start = index === 1 ? next : index
        const end = index === 1 ? index : next
        const midpoint = point(coordinates[start].map((value, axis) => (value + coordinates[end][axis]) / 2))
        const curve = entity(
            `B_SPLINE_CURVE_WITH_KNOTS('',2,(#${pointIds[start]},#${midpoint},#${pointIds[end]}),` +
            '.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)'
        )
        const edge = entity(`EDGE_CURVE('',#${vertices[start]},#${vertices[end]},#${curve},.T.)`)
        edgeIds.push(edge)
        orientedEdgeIds.push(entity(`ORIENTED_EDGE('',*,*,#${edge},${index === 1 ? '.F.' : '.T.'})`))
    }
    const loop = entity(`EDGE_LOOP('',(${orientedEdgeIds.map((id) => `#${id}`).join(',')}))`)
    const bound = entity(`FACE_OUTER_BOUND('',#${loop},.T.)`)
    const faceId = entity(`ADVANCED_FACE('',(#${bound}),#${surface},.T.)`)
    const shell = entity(`OPEN_SHELL('',(#${faceId}))`)
    const model = entity(`SHELL_BASED_SURFACE_MODEL('',(#${shell}))`)
    const representation = entity(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#${model}),#${context})`)
    entity(`SHAPE_DEFINITION_REPRESENTATION(#${definitionShape},#${representation})`)
    const source = [
        'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
        "FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));", 'ENDSEC;', 'DATA;', ...records, 'ENDSEC;', 'END-ISO-10303-21;'
    ].join('\n')
    return { source, faceId, predecessorEdgeId: edgeIds[0] }
}
