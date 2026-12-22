/**
 * Indexes related representations and all SDRs assigned to the same product shape.
 * Include every directly assigned shape definition representation. Auxiliary wireframes
 * can supplement the product's boundary representation without replacing its binding.
 * @param {import('../step/types.mjs').StepDocument|null} stepDocument Linked STEP document, or null for an empty graph.
 * @param {import('./types.mjs').EntityRecords} [relationships=stepDocument.entities] SDRs and SRRs in their original interleaved order.
 * @returns {Map<number, import('../step/types.mjs').StepEntity[]>} Bidirectional representation graph.
 */
export function indexShapeRepresentationLinks(stepDocument, relationships = stepDocument?.entities) {
    const links = new Map()
    const representationsByDefinition = new Map()
    relationships?.forEach?.((entity) => {
        if (entity.name === 'SHAPE_REPRESENTATION_RELATIONSHIP') {
            const source = entity.linkedArgs?.[2]
            const target = entity.linkedArgs?.[3]
            connect(links, source, target)
        } else if (entity.name === 'SHAPE_DEFINITION_REPRESENTATION') {
            const definition = entity.linkedArgs?.[0]
            const representation = entity.linkedArgs?.[1]
            if (!definition || !representation) {
                return
            }
            const key = definition.name === 'PRODUCT_DEFINITION_SHAPE' ? definition.linkedArgs?.[2]?.id ?? definition.id : definition.id
            const representations = representationsByDefinition.get(key) ?? []
            for (let index = 0; index < representations.length; index++) {
                connect(links, representations[index], representation)
            }
            representations.push(representation)
            representationsByDefinition.set(key, representations)
        }
    })
    return links
}

/**
 * Connects two distinct representation bindings once in each direction.
 * @param {Map<number, object[]>} links Mutable representation graph.
 * @param {object|null} source First representation.
 * @param {object|null} target Second representation.
 * @returns {void}
 * @private
 */
function connect(links, source, target) {
    if (!source || !target || source.id === target.id) {
        return
    }
    addLink(links, source, target)
    addLink(links, target, source)
}

/**
 * Adds one directed representation link unless an entry with the same ID is already present.
 * @param {Map<number, object[]>} links Mutable representation graph.
 * @param {object} from Representation whose related list is extended.
 * @param {object} to Related representation.
 * @returns {void}
 * @private
 */
function addLink(links, from, to) {
    const related = links.get(from.id) ?? []
    if (!related.some((entry) => entry.id === to.id)) {
        related.push(to)
    }
    links.set(from.id, related)
}
