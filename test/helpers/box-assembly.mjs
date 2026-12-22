import { BoxDocument } from './box.mjs'

/**
 * @typedef {object} BoxGroup
 * @property {string} name Display name of the product definition.
 * @property {number} count Number of solid bodies in this product.
 * @property {number[][]} positions Translations at which to instantiate this product.
 * @property {string} [identifier] Optional product identifier independent of the display name.
 * @property {number[]} [size] Lengths in model coordinates, defaulting to [2, 1, 0.5].
 */

/**
 * Constructs repeated multibody products with shared part definitions and explicit placements.
 * The default is an 18-body assembly with four occurrences and three geometry definitions.
 * @param {object} [options={}] Assembly options.
 * @param {string} [options.name='Rack'] Assembly product label.
 * @param {BoxGroup[]} [options.groups] Products and occurrence positions, in document order.
 * @param {string} [options.schema='CONFIG_CONTROL_DESIGN'] Part 21 schema name.
 * @param {'inch'|'millimeter'|'convertedMillimeter'} [options.unit='inch'] Assembly length unit.
 * @param {'inch'|'millimeter'|'convertedMillimeter'} [options.partUnit] Part length unit, defaulting to the assembly unit.
 * @param {number[]} [options.partOrigin=[0,0,0]] Source coordinate frame origin in part units.
 * @param {'occurrence'|'mapped'|'combined'} [options.mode='occurrence'] Placement encoding.
 * @param {boolean} [options.forward=false] Write occurrence shape records before their usage records.
 * @param {boolean} [options.related=false] Link the solid geometry to a separate frame representation.
 * @param {boolean} [options.nested=false] Add an intermediate parent between the root and all occurrences.
 * @param {boolean} [options.separate=false] Give each body of a multibody group its own product and placement.
 * @returns {Uint8Array} Complete STEP exchange file with placements and product definitions.
 */
export function buildBoxAssembly({
    name = 'Rack',
    groups = [
        { name: 'Base', count: 1, positions: [[0, 0, 0]], size: [13, 9, 0.75] },
        {
            name: 'Row',
            count: 7,
            positions: [
                [0.5, 0.25, 1],
                [6.5, 0.25, 1]
            ]
        },
        { name: 'Retainer', count: 3, positions: [[-5, 3, 2]] }
    ],
    schema = 'CONFIG_CONTROL_DESIGN',
    unit = 'inch',
    partUnit = unit,
    partOrigin = [0, 0, 0],
    mode = 'occurrence',
    forward = false,
    related = false,
    nested = false,
    separate = false
} = {}) {
    const doc = new BoxDocument()
    const context = doc.context(unit)
    const childContext = unit === partUnit ? context : doc.context(partUnit)
    const identity = doc.frame([0, 0, 0])
    const source = doc.frame(partOrigin)
    const placements = []
    const palette = [
        [0, 1, 1],
        [0, 0, 1],
        [1, 0, 0],
        [1, 1, 0]
    ]
    for (const [index, group] of groups.entries()) {
        const size = group.size ?? [2, 1, 0.5]
        const items = Array.from({ length: group.count }, (_, body) =>
            doc.box(childContext, {
                size,
                origin: [0, separate ? 0 : body * (size[1] + 0.25), 0],
                color: palette[(body + index) % palette.length]
            })
        )
        const componentFrames = separate && items.length > 1 ? items.map((item, body) => doc.frame([0, body * (size[1] + 0.25), 0])) : []
        const geometry = componentFrames.length
            ? doc.add(`SHAPE_REPRESENTATION('',(${[source, ...componentFrames].join(',')}),${childContext})`)
            : doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${[...items, source].join(',')}),${childContext})`)
        let representation = geometry
        if (related) {
            representation = doc.add(`SHAPE_REPRESENTATION('',(${source}),${childContext})`)
            doc.add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',${representation},${geometry})`)
        }
        const definition = doc.product(group.name, representation, group.identifier)
        for (const [body, target] of componentFrames.entries()) {
            const subRepresentation = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${items[body]},${source}),${childContext})`)
            const label = `${group.name} part ${body + 1}`
            const part = doc.product(label, subRepresentation)
            attach(definition, geometry, { definition: part, representation: subRepresentation, source, target, label })
        }
        const map = mode === 'occurrence' ? null : doc.add(`REPRESENTATION_MAP(${source},${representation})`)
        for (const [copy, position] of group.positions.entries()) {
            const target = doc.frame(position)
            const label = `Slot ${index + 1}.${copy + 1}`
            const item = map ? doc.add(`MAPPED_ITEM('${label}',${map},${target})`) : target
            placements.push({ definition, representation, source, target, label, item })
        }
    }

    /**
     * Links a product instance and optional placement to its owning representation.
     * @param {string} owner Parent product definition reference.
     * @param {string} parent Parent shape representation.
     * @param {{definition:string, representation:string, source:string, target:string, label:string}} child Child definition and frames.
     * @returns {void} Appends an assembly usage and any applicable transformation records.
     */
    function attach(owner, parent, child) {
        const { definition, representation, source, target, label } = child
        const occurrence = doc.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${label}','${label}','${label}',${owner},${definition},$)`)
        if (mode === 'occurrence') {
            const shape = doc.add(`PRODUCT_DEFINITION_SHAPE('','',${occurrence})`)
            const transform = doc.add(`ITEM_DEFINED_TRANSFORMATION('','',${source},${target})`)
            const relation = doc.add(
                `(REPRESENTATION_RELATIONSHIP('','',${representation},${parent})` +
                    `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transform})SHAPE_REPRESENTATION_RELATIONSHIP())`
            )
            doc.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation},${shape})`)
        }
    }

    const parent = doc.add(`SHAPE_REPRESENTATION('',(${[identity, ...placements.map((p) => p.item)].join(',')}),${context})`)
    const owner = doc.product(nested ? 'Carrier' : name, parent)
    if (mode !== 'mapped') {
        for (const placement of placements) {
            attach(owner, parent, placement)
        }
    }
    if (nested) {
        const base = doc.frame([1, 2, -3])
        const representation = doc.add(`SHAPE_REPRESENTATION('',(${base}),${context})`)
        const definition = doc.product(name, representation)
        attach(definition, representation, { definition: owner, representation: parent, source: identity, target: base, label: 'Module' })
    }
    const bytes = doc.bytes(schema)
    if (!forward) {
        return bytes
    }
    // Move the definition shape ahead of each usage without changing their entity references.
    const text = new TextDecoder().decode(bytes)
    return new TextEncoder().encode(
        text.replace(/^(#\d+=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(.*\);)\n(#\d+=PRODUCT_DEFINITION_SHAPE\(.*\);)$/gm, '$2\n$1')
    )
}
