/**
 * Wraps one code-owned surface representation in an assembly of shared instances.
 * @param {Uint8Array} bytes Self-contained fixture with one surface product.
 * @param {{origin: number[], zAxis: number[], xAxis: number[]}[]} placements Instance frames.
 * @returns {Uint8Array} STEP assembly retaining one shared geometric definition.
 */
export function buildRepeatedStepInstanceFixture(bytes, placements) {
    let source = new TextDecoder().decode(bytes)
    const representation = /#(\d+)=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\('',\(([^;]+)\),#(\d+)\);/.exec(source)
    const product = /#(\d+)=PRODUCT_DEFINITION\(/.exec(source)
    const application = /#(\d+)=APPLICATION_CONTEXT\(/.exec(source)
    if (!representation || !product || !application) throw new Error('Expected one code-owned surface product')
    const records = []
    let next = Math.max(...[...source.matchAll(/#(\d+)/g)].map((match) => Number(match[1]))) + 1
    /** Emits a wrapper entity without colliding with the source representation. */
    function add(body) {
        const reference = `#${next++}`
        records.push(`${reference}=${body};`)
        return reference
    }
    /** Emits one independent axis placement. */
    function axis({ origin, zAxis, xAxis }) {
        const point = add(`CARTESIAN_POINT('',(${origin.join(',')}))`)
        const z = add(`DIRECTION('',(${zAxis.join(',')}))`)
        const x = add(`DIRECTION('',(${xAxis.join(',')}))`)
        return add(`AXIS2_PLACEMENT_3D('',${point},${z},${x})`)
    }
    const identity = axis({ origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })
    source = source.replace(representation[0], representation[0].replace(`(${representation[2]})`, `(${representation[2]},${identity})`))
    const frames = placements.map(axis)
    const context = add(`PRODUCT_CONTEXT('',#${application[1]},'mechanical')`)
    const assembly = add(`PRODUCT('assembly','assembly','',(${context}))`)
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${assembly})`)
    const definitionContext = add(`PRODUCT_DEFINITION_CONTEXT('',#${application[1]},'design')`)
    const definition = add(`PRODUCT_DEFINITION('','',${formation},${definitionContext})`)
    const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)
    const parent = add(`SHAPE_REPRESENTATION('',(${identity},${frames.join(',')}),#${representation[3]})`)
    add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${parent})`)
    for (const [index, frame] of frames.entries()) {
        const occurrence = add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${index}','instance-${index}','',${definition},#${product[1]},$)`)
        const occurrenceShape = add(`PRODUCT_DEFINITION_SHAPE('','',${occurrence})`)
        const transform = add(`ITEM_DEFINED_TRANSFORMATION('','',${frame},${identity})`)
        const relationship = add(`(REPRESENTATION_RELATIONSHIP('','',${parent},#${representation[1]})` +
            `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transform})SHAPE_REPRESENTATION_RELATIONSHIP())`)
        add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relationship},${occurrenceShape})`)
    }
    return new TextEncoder().encode(source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`))
}
