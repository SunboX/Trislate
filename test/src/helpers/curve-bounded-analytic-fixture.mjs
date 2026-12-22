/**
 * Builds a code-owned geometric-set strip with independently trimmed composite curves.
 * @param {{radius?:number,height?:number,angle?:number,u0?:number,u1?:number,phase?:number,reverse?:boolean,holes?:object[],translation?:number[],permutation?:number[]}} [options={}]
 * @returns {Uint8Array} STEP with a cylindrical or conical curve-bounded support.
 */
export function buildCurveBoundedAnalyticFixture({
    radius = 2.7,
    height = 4.3,
    angle = 0,
    u0 = 0.31,
    u1 = 1.87,
    phase = 0.23,
    reverse = false,
    holes = [],
    translation = [1.7, -2.9, 3.1],
    permutation = [0, 1, 2]
} = {}) {
    const rows = []
    /** Appends a STEP entity. */
    const add = (body) => {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /** Applies the occurrence rotation to a vector. */
    const rotate = (v) => permutation.map((axis) => v[axis])
    /** Emits a positioned Cartesian point. */
    const point = (v) =>
        add(
            `CARTESIAN_POINT('',(${rotate(v)
                .map((value, axis) => value + translation[axis])
                .join(',')}))`
        )
    /** Emits a direction. */
    const direction = (v) => add(`DIRECTION('',(${rotate(v).join(',')}))`)
    /** Emits an analytic frame. */
    const placement = (origin, x = [1, 0, 0]) => add(`AXIS2_PLACEMENT_3D('',${point(origin)},${direction([0, 0, 1])},${direction(x)})`)
    /** Emits a parameter-trimmed curve. */
    const trim = (curve, first, last) =>
        add(`TRIMMED_CURVE('',${curve},(PARAMETER_VALUE(${first})),(PARAMETER_VALUE(${last})),.T.,.PARAMETER.)`)
    /** Emits one latitude circle. */
    const latitude = (v, first, last) =>
        trim(
            add(`CIRCLE('',${placement([0, 0, v], [Math.cos(phase), Math.sin(phase), 0])},${radius + v * Math.tan(angle)})`),
            first - phase,
            last - phase
        )
    /** Emits a straight generatrix. */
    const generatrix = (u, first, last) => {
        const vector = [Math.tan(angle) * Math.cos(u), Math.tan(angle) * Math.sin(u), 1]
        const magnitude = Math.hypot(...vector)
        const line = add(`LINE('',${point([radius * Math.cos(u), radius * Math.sin(u), 0])},${add(`VECTOR('',${direction(vector)},1.)`)})`)
        return trim(line, first * magnitude, last * magnitude)
    }
    /** Emits a complete rectangular wire in the support's angular and axial parameters. */
    const rectangle = (firstU, lastU, firstV, lastV, reversed, outer) => {
        const curves = [latitude(firstV, firstU, lastU), generatrix(lastU, firstV, lastV),
            latitude(lastV, firstU, lastU), generatrix(firstU, firstV, lastV)]
        const sequence = curves.map((curve, index) => ({ curve, forward: index < 2 }))
        if (reversed)
            sequence.reverse().forEach((entry) => {
                entry.forward = !entry.forward
            })
        const segments = sequence.map(({ curve, forward }) => add(`COMPOSITE_CURVE_SEGMENT(.CONTINUOUS.,.${forward ? 'T' : 'F'}.,${curve})`))
        return add(`${outer ? 'OUTER_BOUNDARY_CURVE' : 'BOUNDARY_CURVE'}('',(${segments.join(',')}),.F.)`)
    }
    const wires = [rectangle(u0, u1, 0, height, reverse, true),
        ...holes.map((hole) => rectangle(hole.u0, hole.u1, hole.v0, hole.v1, hole.reverse !== false, false))]
    const frame = placement([0, 0, 0])
    const support = add(angle === 0 ? `CYLINDRICAL_SURFACE('',${frame},${radius})` : `CONICAL_SURFACE('',${frame},${radius},${angle})`)
    const face = add(`CURVE_BOUNDED_SURFACE('',${support},(${wires.join(',')}),.T.)`)
    const model = add(`GEOMETRIC_SET('',(${face}))`)
    const length = add('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))')
    const planeAngle = add('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))')
    const solidAngle = add('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())')
    const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),${length},'','')`)
    const context = add(
        `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${planeAngle},${solidAngle}))REPRESENTATION_CONTEXT('',''))`
    )
    const representation = add(`GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context})`)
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
