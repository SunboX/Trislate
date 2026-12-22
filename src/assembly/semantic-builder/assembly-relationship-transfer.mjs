import { StepPlacements } from './placements.mjs'
import { StepValues } from './shared-utils.mjs'
import { SemanticNode } from '../document-model.mjs'

/**
 * Resolves an assembly occurrence with no product-owned representation. Check the relationship direction
 * before looking for a PRODUCT_DEFINITION. If none exists, use the last shape relationship that shares
 * the selected representation.
 * @param {Map<number, object>} entities Linked STEP entities in model order.
 * @param {Map<object, object[]>} contexts Context-dependent representations grouped by NAUO record.
 * @param {Map<number, object>} products Semantic products.
 * @returns {Set<object>} Representation endpoints reached directly by a fallback SRR transfer.
 */
export function resolveAssemblyRelationshipTransfers(entities, contexts, products) {
    const endpoints = new Set()
    if (!contexts.size) {
        return endpoints
    }
    const owner = new Map()
    const lastRelation = new Map()
    for (const entity of entities.values()) {
        if (entity.name === 'SHAPE_DEFINITION_REPRESENTATION') {
            const [shape, representation] = entity.linkedArgs
            const definition = shape?.linkedArgs?.[2]
            if (shape?.name === 'PRODUCT_DEFINITION_SHAPE' && definition?.name === 'PRODUCT_DEFINITION' && !owner.has(representation)) {
                owner.set(representation, definition)
            }
        } else if (entity.name === 'SHAPE_REPRESENTATION_RELATIONSHIP' || entity.parts?.some((part) => part.name === 'SHAPE_REPRESENTATION_RELATIONSHIP')) {
            const info = StepPlacements.extractRepresentationRelationship(entity, entities)
            if (info?.sourceRepresentation) {
                lastRelation.set(info.sourceRepresentation, entity)
            }
            if (info?.targetRepresentation) {
                lastRelation.set(info.targetRepresentation, entity)
            }
        }
    }
    for (const [record, occurrences] of contexts) {
        let definition = null
        let relationship = null
        let context
        let reversed = false
        for (const cdsr of occurrences) {
            const info = StepPlacements.extractRepresentationRelationship(cdsr.relationship, entities)
            if (!info?.sourceRepresentation || !info.targetRepresentation) {
                continue
            }
            context = cdsr
            const sourceOwner = owner.get(info.sourceRepresentation)
            const targetOwner = owner.get(info.targetRepresentation)
            const parent = record.entity.linkedArgs[3]
            const child = record.entity.linkedArgs[4]
            reversed = !(sourceOwner === child && targetOwner === parent) && (targetOwner === child || sourceOwner === parent)
            const selected = reversed ? info.targetRepresentation : info.sourceRepresentation
            definition ??= owner.get(selected)
            relationship = lastRelation.get(selected) ?? relationship
        }
        if (!context) {
            continue
        }
        if (definition) {
            record.transferProductId = definition.linkedArgs?.[2]?.linkedArgs?.[2]?.id
            record.placement = StepPlacements.buildInstancePlacement(context, record, entities, products, reversed)
        } else if (relationship) {
            const info = StepPlacements.extractRepresentationRelationship(relationship, entities)
            const representations = [info.sourceRepresentation, info.targetRepresentation].filter(Boolean)
            record.relationshipTransfer = { relationship, representations }
            for (const representation of representations) {
                endpoints.add(representation)
            }
            record.placement = StepPlacements.buildInstancePlacement({ ...context, relationship }, record, entities, products, false)
        }
    }
    return endpoints
}

/**
 * Builds the shape for the representation relationship itself. Visit both representations without applying
 * the root transform and retain repeated occurrences. An already bound relationship supplies no new occurrence.
 * @param {object} occurrence NAUO transfer data.
 * @param {Set<object>} boundRelationships Relationships already bound in this transfer process.
 * @returns {object|null} Unlocated reference shape, or null for an unbound occurrence.
 */
export function buildTransferredRelationshipReference(occurrence, boundRelationships) {
    const { relationship, representations } = occurrence.relationshipTransfer
    if (boundRelationships.has(relationship)) {
        return null
    }
    const transferred = representations.filter((representation) => representation.shapeBinding)
    if (!transferred.length) {
        return null
    }
    boundRelationships.add(relationship)
    const nodes = transferred.map((representation) => {
        const binding = representation.shapeBinding
        // The unlocated representation binder has its geometric items and unit context.
        // Hybrid SRRs and representation coordinate-system items are only followed from a product SDR.
        const direct = { ...representation, directShapeTransfer: true }
        return new SemanticNode({ id: representation.id, representation: direct, name: binding.assembly ? '' : binding.type })
    })
    if (nodes.length === 1) {
        const reference = nodes[0]
        // Name extraction writes to the NAUO label. A located reference exposes the unlocated shape's auto-name.
        if (!occurrence.placement?.transform) {
            reference.name = [2, 1, 0].map((index) => StepValues.stringValue(occurrence.entity.linkedArgs[index])).find(Boolean) ?? ''
        }
        return reference
    }
    // The shape map contains the constituent representations. The compound introduced by their
    // relationship has no independent entry.
    const reference = new SemanticNode({ id: relationship.id, kind: 'assembly', children: nodes })
    reference.relationshipCompound = true
    return reference
}
