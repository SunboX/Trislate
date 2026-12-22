/**
 * Builds a synthetic torus band with a closed upper rail and a notched periodic lower wire.
 * @param {{major?: number, minor?: number, sameSense?: boolean, seam?: number, lowerSeam?: number, lower?: number, upper?: number, notch?: number|null, start?: number, end?: number, lowerFirst?: boolean, reverseLowerCurve?: boolean, reverseUpperCurve?: boolean, earlierSharedFacePhase?: number|number[], laterSharedFacePhase?: number|number[]}} [options={}]
 * @returns {Uint8Array} STEP geometry with generic metadata and analytic circle trims.
 */
export function buildPeriodicNotchedTorusFixture({
    major = 3,
    minor = 1,
    sameSense = true,
    seam = 0.73,
    lowerSeam = seam,
    lower = -0.4,
    upper = 0.5,
    notch = 0.15,
    start = 2,
    end = 2.6,
    lowerFirst = false,
    reverseLowerCurve = false,
    reverseUpperCurve = false,
    laterSharedFacePhase = null,
    earlierSharedFacePhase = null
} = {}) {
    const records = []
    let nextId = 1
    /** Appends one STEP entity and returns its reference. */
    const add = (body) => {
        const reference = `#${nextId++}`
        records.push(`${reference}=${body};`)
        return reference
    }
    /** Adds a Cartesian point. */
    const point = (values) => add(`CARTESIAN_POINT('',(${values.join(',')}))`)
    /** Adds a direction. */
    const direction = (values) => add(`DIRECTION('',(${values.join(',')}))`)
    /** Adds an analytic placement. */
    const placement = (origin, zAxis, xAxis) => add(`AXIS2_PLACEMENT_3D('',${point(origin)},${direction(zAxis)},${direction(xAxis)})`)
    /** Evaluates the code-owned torus. */
    const position = (u, v) => [
        (major + minor * Math.cos(v)) * Math.cos(u),
        (major + minor * Math.cos(v)) * Math.sin(u),
        minor * Math.sin(v)
    ]
    /** Adds a vertex on the torus. */
    const vertex = (u, v) => add(`VERTEX_POINT('',${point(position(u, v))})`)
    /** Adds a constant-latitude circle. */
    const latitudeCircle = (v, phase = 0, reverse = false) =>
        add(
            `CIRCLE('',${placement([0, 0, minor * Math.sin(v)], [0, 0, reverse ? -1 : 1], [Math.cos(phase), Math.sin(phase), 0])},${major + minor * Math.cos(v)})`
        )
    /** Adds a constant-longitude minor circle. */
    const meridianCircle = (u) =>
        add(
            `CIRCLE('',${placement([major * Math.cos(u), major * Math.sin(u), 0], [Math.sin(u), -Math.cos(u), 0], [Math.cos(u), Math.sin(u), 0])},${minor})`
        )
    /** Adds an oriented edge. */
    const edge = (first, last, curve, forward = true) =>
        add(`ORIENTED_EDGE('',*,*,${add(`EDGE_CURVE('',${first},${last},${curve},.T.)`)},${forward ? '.T.' : '.F.'})`)
    const torus = add(`TOROIDAL_SURFACE('',${placement([0, 0, 0], [0, 0, 1], [1, 0, 0])},${major},${minor})`)
    const upperVertex = vertex(seam, upper)
    const upperEdge = edge(upperVertex, upperVertex, latitudeCircle(upper, seam, reverseUpperCurve), reverseUpperCurve)
    let edges
    if (notch === null) {
        const lowerVertex = vertex(lowerSeam, lower)
        edges = [edge(lowerVertex, lowerVertex, latitudeCircle(lower, lowerSeam, reverseLowerCurve), !reverseLowerCurve)]
    } else {
        const leftLower = vertex(start, lower)
        const rightLower = vertex(end, lower)
        const leftNotch = vertex(start, notch)
        const rightNotch = vertex(end, notch)
        edges = [
            edge(rightLower, leftLower, latitudeCircle(lower)),
            edge(leftLower, leftNotch, meridianCircle(start)),
            edge(leftNotch, rightNotch, latitudeCircle(notch)),
            edge(rightLower, rightNotch, meridianCircle(end), false)
        ]
    }
    const upperBound = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${upperEdge}))`)},.T.)`)
    const lowerBound = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${edges.join(',')}))`)},.T.)`)
    const face = add(
        `ADVANCED_FACE('',(${lowerFirst ? [lowerBound, upperBound] : [upperBound, lowerBound]}),${torus},.${sameSense ? 'T' : 'F'}.)`
    )
    const faces = [face]
    const adjacent = earlierSharedFacePhase ?? laterSharedFacePhase
    const phases = adjacent === null ? [] : (Array.isArray(adjacent) ? adjacent : [adjacent])
    for (const phase of phases) {
        const sharedEdge = /ORIENTED_EDGE\('',\*,\*,(#\d+),/.exec(records.find((record) => record.startsWith(`${upperEdge}=`)))[1]
        const sharedOccurrence = add(`ORIENTED_EDGE('',*,*,${sharedEdge},${reverseUpperCurve ? '.F.' : '.T.'})`)
        const otherVertex = vertex(phase, upper + 0.4)
        const otherOccurrence = edge(otherVertex, otherVertex, latitudeCircle(upper + 0.4, phase), false)
        const otherBound = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${otherOccurrence}))`)},.T.)`)
        const sharedBound = add(`FACE_BOUND('',${add(`EDGE_LOOP('',(${sharedOccurrence}))`)},.T.)`)
        const otherTorus = add(
            `TOROIDAL_SURFACE('',${placement([0, 0, 0], [0, 0, 1], [Math.cos(phase), Math.sin(phase), 0])},${major},${minor})`
        )
        faces.push(add(`ADVANCED_FACE('',(${otherBound},${sharedBound}),${otherTorus},.T.)`))
    }
    if (earlierSharedFacePhase !== null) faces.push(faces.shift())
    const shell = add(`OPEN_SHELL('',(${faces.join(',')}))`)
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const angle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solidAngle = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${length},'','')`)
    const context = add(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle}))REPRESENTATION_CONTEXT('',''))`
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
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic periodic trim'),'2;1');
FILE_NAME('surface','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${records.join('\n')}
ENDSEC;
END-ISO-10303-21;`)
}

/**
 * Builds a code-owned periodic torus band bounded by two complete latitude circles.
 * @param {{major?: number, minor?: number, sameSense?: boolean, seam?: number, lowerSeam?: number, lower?: number, upper?: number, lowerFirst?: boolean, reverseLowerCurve?: boolean, reverseUpperCurve?: boolean, earlierSharedFacePhase?: number|number[], laterSharedFacePhase?: number|number[]}} [options={}] Circle phase and latitudes.
 * @returns {Uint8Array} Analytic STEP geometry with two independent closed wires.
 */
export function buildPeriodicLatitudeBandFixture(options = {}) {
    return buildPeriodicNotchedTorusFixture({ ...options, notch: null })
}
