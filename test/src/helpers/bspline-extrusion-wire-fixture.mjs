/**
 * Builds a code-owned curved extrusion with independently parameterized rails
 * and one connector whose stored curve direction opposes its topological edge.
 * @param {object} [options={}] Degree, rationality, face/wire senses, curve perturbation and optional adjacent planar face.
 * @param {number} [options.cap.returnSegments=1] Number of collinear edges on the planar cap return.
 * @returns {{bytes:Uint8Array,faceId:number}} Synthetic STEP and its face identifier.
 */
export function buildBsplineExtrusionWireFixture({
    degree = 3,
    rational = false,
    faceSense = true,
    boundSense = true,
    perturb = 0,
    reverseLoop = false,
    cap = null
} = {}) {
    const rows = []
    let id = 1
    /** Appends a STEP entity. */
    const add = (body) => {
        const reference = `#${id++}`
        rows.push(`${reference}=${body};`)
        return reference
    }
    /** Emits a STEP real with a decimal mantissa and an uppercase exponent. */
    const real = (value) => {
        const [mantissa, exponent] = String(value).split(/[eE]/)
        return (mantissa.includes('.') ? mantissa : mantissa + '.') + (exponent === undefined ? '' : 'E' + exponent)
    }
    /** Appends a Cartesian point. */
    const point = (coordinates) => add(`CARTESIAN_POINT('',(${coordinates.map(real).join(',')}))`)
    const count = degree + 3
    const poles = Array.from({ length: count }, (unused, i) => [0.13 + i * 0.71, 0.23, i * i * 0.17 - i * 0.03])
    const weights = poles.map((unused, i) => 1 + i * 0.13)
    const multiplicities = [degree + 1, 1, 1, degree + 1].join(',')
    /** Appends a polynomial or rational B-spline with the same compact knot structure. */
    const spline = (coordinates) => {
        const references = coordinates.map(point).join(',')
        return add(
            rational
                ? `(BOUNDED_CURVE()B_SPLINE_CURVE(${degree},(${references}),.UNSPECIFIED.,.F.,.F.)B_SPLINE_CURVE_WITH_KNOTS((${multiplicities}),(0.,0.37,0.71,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.map(real).join(',')}))REPRESENTATION_ITEM(''))`
                : `B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${references}),.UNSPECIFIED.,.F.,.F.,(${multiplicities}),(0.,0.37,0.71,1.),.UNSPECIFIED.)`
        )
    }
    const axis = add("DIRECTION('',(0.,1.,0.))")
    const surface = add(`SURFACE_OF_LINEAR_EXTRUSION('',${spline(poles)},${add(`VECTOR('',${axis},1.)`)})`)
    const lower = poles.map((pole, i) => [pole[0] + perturb * (i + 1), pole[1] - 0.41, pole[2] - perturb * i])
    const upper = poles.map((pole, i) => [pole[0] - perturb * i, pole[1] + 0.63, pole[2] + perturb * (i + 1)])
    const corners = [lower[0], lower.at(-1), upper.at(-1), upper[0]]
    const vertices = corners.map((coordinates) => add(`VERTEX_POINT('',${point(coordinates)})`))
    /** Appends a line from its actual origin and normalized STEP vector direction. */
    const line = (first, last) => {
        const delta = last.map((value, axisIndex) => value - first[axisIndex])
        const length = Math.sqrt(delta.reduce((sum, value) => sum + value * value, 0))
        const direction = add(`DIRECTION('',(${delta.map((value) => real(value / length)).join(',')}))`)
        return add(`LINE('',${point(first)},${add(`VECTOR('',${direction},${real(length)})`)})`)
    }
    const curves = [spline(lower), line(corners[2], corners[1]), spline(upper), line(corners[3], corners[0])]
    const physicalEdges = []
    /** Applies one stored edge sense without changing the shared EDGE_CURVE. */
    const orient = (edge, reversed = false) => add(`ORIENTED_EDGE('',*,*,${edge},${reversed ? '.F.' : '.T.'})`)
    const edges = curves.map((curve, i) => {
        const edge = add(`EDGE_CURVE('',${vertices[i]},${vertices[(i + 1) % 4]},${curve},${i === 1 || i === 2 ? '.F.' : '.T.'})`)
        physicalEdges.push(edge)
        return orient(edge, reverseLoop)
    })
    /** Emits an EDGE_LOOP from ordered oriented occurrences. */
    const loop = (occurrences) => add(`EDGE_LOOP('',(${occurrences.join(',')}))`)
    const bound = add(`FACE_BOUND('',${loop(reverseLoop ? edges.toReversed() : edges)},${boundSense ? '.T.' : '.F.'})`)
    const faceId = id
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},${faceSense ? '.T.' : '.F.'})`)
    const shellFaces = [face]
    if (cap) {
        const corner = [corners[0][0] - 0.47, corners[0][1], corners[1][2] + 0.83]
        const vertex = add(`VERTEX_POINT('',${point(corner)})`)
        const normal = add("DIRECTION('',(0.,1.,0.))")
        const xAxis = add("DIRECTION('',(1.,0.,0.))")
        const placement = add(`AXIS2_PLACEMENT_3D('',${point(corners[0])},${normal},${xAxis})`)
        const plane = add(`PLANE('',${placement})`)
        const second = add(`EDGE_CURVE('',${vertices[1]},${vertex},${line(corners[1], corner)},.T.)`)
        const returnEdges = []
        const returnSegments = cap.returnSegments ?? 1
        let start = corner
        let startVertex = vertex
        for (let i = 1; i <= returnSegments; i += 1) {
            const last = i === returnSegments
            const end = last ? corners[0] : corner.map((value, axis) => value + (corners[0][axis] - value) * i / returnSegments)
            const endVertex = last ? vertices[0] : add(`VERTEX_POINT('',${point(end)})`)
            returnEdges.push(add(`EDGE_CURVE('',${startVertex},${endVertex},${line(start, end)},.T.)`))
            start = end
            startVertex = endVertex
        }
        const capBound = add(`FACE_BOUND('',${loop([physicalEdges[0], second, ...returnEdges].map((edge) => orient(edge)))},.T.)`)
        const capFace = add(`ADVANCED_FACE('',(${capBound}),${plane},${cap.sameSense === false ? '.F.' : '.T.'})`)
        if (cap.first) shellFaces.unshift(capFace)
        else shellFaces.push(capFace)
    }
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${add(`OPEN_SHELL('',(${shellFaces.join(',')}))`)}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solid = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(3.214567891E-4),${length},'','')`)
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
    return {
        faceId,
        bytes: new TextEncoder().encode(
            `ISO-10303-21;HEADER;FILE_DESCRIPTION(('Synthetic extrusion wire'),'2;1');FILE_NAME('surface','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
        )
    }
}
