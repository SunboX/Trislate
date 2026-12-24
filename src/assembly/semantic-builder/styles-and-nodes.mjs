import { StepValues } from './shared-utils.mjs'
import { SemanticColor, SemanticStyle, SemanticNode } from '../document-model.mjs'
import { StepPlacements } from './placements.mjs'
import { indexShapeRepresentationLinks } from '../shape-representations.mjs'
import { LongLists } from '../../runtime/data-utils.mjs'

/** Resolves nested STEP style assignments to colors and representation item styles. */
class StepStyleResolution {
    /**
     * Resolves style for representation scope.
     * @param {object} representation Input representation supplying `id`, `linkedArgs`.
     * @param {Map<number, SemanticStyle>} stylesByTargetId Styles by target ID used by the operation.
     * @param {Map<number, unknown[]>} representationLinksBySourceId Representation links by source ID used by the operation.
     * @param {Set<unknown>} [visited] Visited used by the operation.
     * @returns {unknown} Value produced by the current style for representation scope.
     */
    static resolveForRepresentationScope(representation, stylesByTargetId, representationLinksBySourceId, visited = new Set()) {
        if (!representation || typeof representation !== 'object') {
            return null
        }

        if (visited.has(representation.id)) {
            return null
        }
        if (representation.id !== undefined && representation.id !== null) {
            visited.add(representation.id)
        }

        const directStyle = stylesByTargetId.get(representation.id)
        if (directStyle) {
            return directStyle
        }

        for (const item of representation.linkedArgs?.[1] ?? []) {
            const itemStyle = StepStyleResolution.#resolveDirectRepresentationItemStyle(item, stylesByTargetId)
            if (itemStyle) {
                return itemStyle
            }
        }

        const relatedRepresentations = representationLinksBySourceId.get(representation.id) ?? []
        for (const relatedRepresentation of relatedRepresentations) {
            const style = StepStyleResolution.resolveForRepresentationScope(relatedRepresentation, stylesByTargetId, representationLinksBySourceId, visited)
            if (style) {
                return style
            }
        }

        return null
    }

    /**
     * Resolves a style applied directly to one top-level representation item.
     *
     * @param {*} item Representation item to inspect.
     * @param {Map<number, SemanticStyle>} stylesByTargetId Styles indexed by target id.
     * @returns {SemanticStyle|null} Directly assigned style.
     * @private
     */
    static #resolveDirectRepresentationItemStyle(item, stylesByTargetId) {
        if (!item || typeof item !== 'object') {
            return null
        }

        return stylesByTargetId.get(item.id) ?? null
    }

    /**
     * Resolves a color record from a style assignment structure.
     *
     * @param {*} assignment Style assignment payload.
     * @param {Map<number, SemanticColor>} colorsById Indexed colors.
     * @returns {SemanticColor|null} Resolved color.
     * @internal
     */
    static resolveColorFromStyleAssignment(assignment, colorsById) {
        if (!assignment) {
            return null
        }

        const color = StepStyleResolution.#findColorInValue(assignment, colorsById)
        if (!color) {
            return null
        }

        return color
    }

    /**
     * Recursively searches nested style values for a color definition.
     *
     * @param {*} value Value to inspect.
     * @param {Map<number, SemanticColor>} colorsById Indexed colors.
     * @param {Set<number>} [visited] Cycle guard.
     * @returns {SemanticColor|null} Resolved color.
     * @private
     */
    static #findColorInValue(value, colorsById, visited = new Set()) {
        if (Array.isArray(value)) {
            for (const item of value) {
                const color = StepStyleResolution.#findColorInValue(item, colorsById, visited)
                if (color) {
                    return color
                }
            }
            return null
        }

        if (!value || typeof value !== 'object') {
            return null
        }

        if (value.id !== undefined && value.id !== null) {
            if (visited.has(value.id)) {
                return null
            }
            visited.add(value.id)
        }

        if (colorsById.has(value.id)) {
            return colorsById.get(value.id)
        }

        if (value.name === 'COLOUR_RGB') {
            return new SemanticColor({
                id: value.id,
                name: StepValues.stringValue(value.linkedArgs?.[0]) || '',
                red: StepValues.numberValue(value.linkedArgs?.[1]),
                green: StepValues.numberValue(value.linkedArgs?.[2]),
                blue: StepValues.numberValue(value.linkedArgs?.[3]),
                source: value
            })
        }

        if (value.name === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
            const color = StepValues.colorFromPredefinedName(StepValues.stringValue(value.linkedArgs?.[0]))
            if (color) {
                color.id = value.id
                color.source = value
                return color
            }
        }

        if (value.name === 'FILL_AREA_STYLE_COLOUR') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[1] ?? value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'PRESENTATION_STYLE_ASSIGNMENT') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[0], colorsById, visited)
        }

        if (value.name === 'STYLED_ITEM') {
            return StepStyleResolution.#findColorInValue(value.linkedArgs?.[1], colorsById, visited) ?? StepStyleResolution.#findColorInValue(value.linkedArgs?.[2], colorsById, visited)
        }

        if (value.type === 'complex_entity') {
            for (const part of value.parts ?? []) {
                const color = StepStyleResolution.#findColorInValue(part.args ?? [], colorsById, visited)
                if (color) {
                    return color
                }
            }
            return null
        }

        for (const arg of value.linkedArgs ?? []) {
            const color = StepStyleResolution.#findColorInValue(arg, colorsById, visited)
            if (color) {
                return color
            }
        }

        return null
    }
}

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
function buildTransferredRelationshipReference(occurrence, boundRelationships) {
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

/** Builds semantic product nodes and indexes their presentation styles and placements. */
export class StepSemanticNodes {
    /**
     * Reads colour definitions and collects styled items in Part 21 record order.
     * Presentation style collection visits presentation containers and standalone
     * styles in one pass. A representation style listed in a container may be visited
     * again as a standalone leaf. Resolve assignments after the pass because a style
     * can refer forward to a later colour definition.
     *
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP entities in exchange order.
     * @returns {{colorsById: Map<number, SemanticColor>, stylesByTargetId: Map<number, SemanticStyle>}} Colour definitions and resolved item styles.
     */
    static indexStyles(stepDocument) {
        const colorsById = new Map()
        const stylesByTargetId = new Map()
        const rootOrderByStyleId = new Map()
        const leafOrderByStyleId = new Map()
        const styledItems = []

        // Map#forEach keeps exchange order without allocating an iterator result per entity.
        stepDocument.entities.forEach((entity) => {
            if (entity.name === 'COLOUR_RGB') {
                const color = new SemanticColor({
                    id: entity.id,
                    name: StepValues.stringValue(entity.linkedArgs?.[0]) || '',
                    red: StepValues.numberValue(entity.linkedArgs?.[1]),
                    green: StepValues.numberValue(entity.linkedArgs?.[2]),
                    blue: StepValues.numberValue(entity.linkedArgs?.[3]),
                    source: entity
                })
                colorsById.set(entity.id, color)
            } else if (entity.name === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
                const predefined = StepValues.colorFromPredefinedName(StepValues.stringValue(entity.linkedArgs?.[0]))
                if (predefined) {
                    predefined.id = entity.id
                    predefined.source = entity
                    colorsById.set(entity.id, predefined)
                }
            } else if (entity.name === 'STYLED_ITEM') {
                styledItems.push(entity)
                StepSemanticNodes.#addStandaloneStyleOrder(entity, rootOrderByStyleId, leafOrderByStyleId)
            } else if (StepSemanticNodes.#isStyleContainerEntity(entity)) {
                for (const item of entity.linkedArgs?.[1] ?? []) {
                    StepSemanticNodes.#addContainerStyleOrder(item, rootOrderByStyleId, leafOrderByStyleId)
                }
            }
        })

        for (const entity of styledItems) {
            const targetEntity = entity.linkedArgs?.[2]
            const assignment = entity.linkedArgs?.[1]
            const color = StepStyleResolution.resolveColorFromStyleAssignment(assignment, colorsById)
            if (!targetEntity || !color) {
                continue
            }

            const style = new SemanticStyle({
                id: entity.id,
                targetId: targetEntity.id,
                name: color.name,
                color,
                source: entity,
                rootOrder: rootOrderByStyleId.get(entity.id) ?? null,
                leafOrder: leafOrderByStyleId.get(entity.id) ?? null
            })
            stylesByTargetId.set(targetEntity.id, style)
        }

        return {
            colorsById,
            stylesByTargetId
        }
    }

    /**
     * Creates a semantic node for a product and recursively attaches instance children.
     *
     * @param {number} productId Product id.
     * @param {object} productIndex Product indexes.
     * @param {object} styleIndex Style indexes.
     * @param {Map<number, SemanticNode>} nodeCache Cache of already-built nodes.
     * @returns {SemanticNode|null} Semantic node for the product.
     * @internal
     */
    static buildProductNode(productId, productIndex, styleIndex, nodeCache) {
        if (nodeCache.has(productId)) {
            return nodeCache.get(productId)
        }

        const product = productIndex.productsById.get(productId)
        if (!product) {
            return null
        }

        let representations = product.shapeDefinitionRepresentations
        let representation = product.representation
        let related = productIndex.representationGraphLinksById.get(representation?.id) ?? []
        if (productIndex.rejectedShapeItems) {
            // Keep only representations that yielded a shape. If all items failed, preserve the product's
            // empty compound for meshing with absolute deflection.
            representations = representations.filter(StepSemanticNodes.#hasRepresentationResult)
            if (!StepSemanticNodes.#hasRepresentationResult(representation) && representations.length) {
                representation = representations[0]
                related = productIndex.representationGraphLinksById.get(representation?.id) ?? []
            }
            related = related.filter(StepSemanticNodes.#hasRepresentationResult)
        }
        const node = new SemanticNode({
            id: product.id,
            entityId: product.entity?.id ?? product.id,
            name: product.name || '',
            kind: product.childIds.size > 0 ? 'assembly' : 'part',
            productId: product.id,
            representation,
            shapeDefinitionRepresentations: representations,
            representationLinks: related,
            style: null,
            color: null
        })
        const sharings = productIndex.shapeTransferSharings
        if (representation && sharings?.has(product.definition?.id)) {
            // Walk product shapes and their directly assigned representations in graph order.
            // Each immediate relationship adds an occurrence, even if other occurrences share its topology.
            const occurrences = []
            for (const definitionShape of sharings.get(product.definition.id)) {
                for (const direct of sharings.get(definitionShape.id) ?? []) {
                    occurrences.push(direct, ...(sharings.get(direct.id) ?? []))
                }
            }
            if (occurrences.length > 1) {
                node.transferredShapeRepresentations = occurrences
                // A relationship contributes the opposite representation's own items.
                // Explore further relationships only for a directly assigned representation.
                node.shapeTransferLinks = new Map([[representation.id, [...new Set(occurrences)].filter((owner) => owner !== representation)]])
            }
        }
        nodeCache.set(productId, node)
        product.node = node

        // Mesh colors come from representation-level shape items, not nested face or edge styled items.
        const style = StepStyleResolution.resolveForRepresentationScope(
            product.representation,
            styleIndex.stylesByTargetId,
            productIndex.representationLinksBySourceId
        )
        if (style) {
            node.style = style
            node.color = style.color
        }

        const childLinks = productIndex.childrenByParentProductId.get(productId) ?? []
        for (const childLink of childLinks) {
            const childNode = childLink.relationshipTransfer
                ? buildTransferredRelationshipReference(childLink, productIndex.boundAssemblyRelationships)
                : StepSemanticNodes.buildProductNode(childLink.transferProductId ?? childLink.childProductId, productIndex, styleIndex, nodeCache)
            if (!childNode) {
                continue
            }

            // Each instance stores its own placement and shares the part definition.
            const instanceNode = new SemanticNode({
                id: childLink.id,
                entityId: childLink.entity?.id ?? childLink.id,
                name: childNode.name,
                kind: 'instance',
                productId: childNode.productId,
                instanceName: childLink.instanceName,
                placement: childLink.placement ?? StepSemanticNodes.#buildFallbackPlacement(childLink),
                reference: childNode,
                style: childNode.style,
                color: childNode.color,
                children: []
            })
            node.children.push(instanceNode)
        }

        // Assembly shape registration expands a product compound only when an unlocated immediate component
        // is itself bound to a product or shape representation. SRR-created compounds alone are mesh labels.
        if (node.children.length > 0 && node.children.every((child) => child.reference?.relationshipCompound) &&
            !(node.representation?.shapeBinding || node.representationLinks.some((representation) => representation.shapeBinding))) {
            node.unexpandedCompound = true
        }

        return node
    }

    /**
     * Creates a placeholder placement record when an instance has no resolved transformation.
     *
     * @param {object} childLink Assembly instance record.
     * @returns {object} Placement placeholder.
     * @private
     */
    static #buildFallbackPlacement(childLink) {
        return {
            id: childLink.id,
            name: childLink.instanceName,
            instanceName: childLink.instanceName,
            parentProductId: childLink.parentProductId,
            childProductId: childLink.childProductId,
            transform: null
        }
    }

    /**
     * Adds style ordering for an item listed inside a presentation representation.
     *
     * @param {object|null} style Candidate style entity.
     * @param {Map<number, number>} rootOrderByStyleId Mutable root-pass order.
     * @param {Map<number, number>} leafOrderByStyleId Mutable leaf-pass order.
     * @returns {void}
     * @private
     */
    static #addContainerStyleOrder(style, rootOrderByStyleId, leafOrderByStyleId) {
        if (style?.name !== 'STYLED_ITEM') {
            return
        }

        if (StepSemanticNodes.#isShapeRepresentationStyleTarget(style.linkedArgs?.[2])) {
            StepSemanticNodes.#addStyleOrder(rootOrderByStyleId, style.id)
        } else {
            StepSemanticNodes.#addStyleOrder(leafOrderByStyleId, style.id)
        }
    }

    /**
     * Adds style ordering for a standalone styled item entity.
     *
     * @param {object|null} style Candidate style entity.
     * @param {Map<number, number>} rootOrderByStyleId Mutable root-pass order.
     * @param {Map<number, number>} leafOrderByStyleId Mutable leaf-pass order.
     * @returns {void}
     * @private
     */
    static #addStandaloneStyleOrder(style, rootOrderByStyleId, leafOrderByStyleId) {
        if (style?.name !== 'STYLED_ITEM') {
            return
        }

        if (StepSemanticNodes.#isShapeRepresentationStyleTarget(style.linkedArgs?.[2]) && !rootOrderByStyleId.has(style.id)) {
            StepSemanticNodes.#addStyleOrder(rootOrderByStyleId, style.id)
            return
        }

        StepSemanticNodes.#addStyleOrder(leafOrderByStyleId, style.id)
    }

    /**
     * Adds one style to an insertion-order map if it has not already been indexed.
     *
     * @param {Map<number, number>} orderByStyleId Mutable order map.
     * @param {number|null|undefined} styleId Style entity id.
     * @returns {void}
     * @private
     */
    static #addStyleOrder(orderByStyleId, styleId) {
        if (styleId === undefined || styleId === null || orderByStyleId.has(styleId)) {
            return
        }

        orderByStyleId.set(styleId, orderByStyleId.size + 1)
    }

    /**
     * Reports whether one entity is a STEP presentation representation containing styled items.
     *
     * @param {object|null} entity Linked STEP entity.
     * @returns {boolean} `true` for style containers.
     * @private
     */
    static #isStyleContainerEntity(entity) {
        return entity?.name === 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION' || entity?.name === 'DRAUGHTING_MODEL'
    }

    /**
     * Reports whether a styled item target participates in the root style pass.
     *
     * @param {object|null} target Styled item target entity.
     * @returns {boolean} `true` when the target is a shape representation.
     * @private
     */
    static #isShapeRepresentationStyleTarget(target) {
        return typeof target?.name === 'string' && target.name.endsWith('SHAPE_REPRESENTATION')
    }

    /**
     * A representation whose geometric items all failed contributes no shape to the assembly.
     * @param {object} representation Input representation supplying `rejectedTransferItems`, `shapeBinding`.
     * @returns {boolean} Whether the input meets the representation result condition.
     */
    static #hasRepresentationResult(representation) {
        return !representation?.rejectedTransferItems || Boolean(representation.shapeBinding)
    }
}

/** Transfers unowned STEP shape representations into the document root list. */
export class FreeShapeRoots {
    /**
     * Adds roots for shape-definition representations (SDRs) without a transferable product owner.
     *
     * A shape definition representation can supply a root even when its PRODUCT_DEFINITION chain is incomplete.
     *
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP exchange with resolved entity arguments.
     * @param {import('../document-model.mjs').SemanticDocument} document Document whose roots and diagnostics are updated in place.
     * @param {{stylesByTargetId: Map<number, import('../document-model.mjs').SemanticStyle>}} styleIndex Resolved styles keyed by STEP target ID.
     * @param {import('../types.mjs').ShapeRecords} [records] Ordered SDRs and links for this transfer. Omit to scan the entire exchange.
     * @returns {void} Updates the given document.
     */
    static append(stepDocument, document, styleIndex, records) {
        const links = records?.links ?? indexShapeRepresentationLinks(stepDocument)
        const definitions = records?.definitions ?? stepDocument.entities
        const visitedNodes = new Set()
        const represented = new Set()
        const nodes = document.roots.slice()
        const freeRoots = []
        // Assembly occurrences can share a definition. Walk references as well as children
        // so a definition already reachable through an instance cannot become a free root.
        for (let index = 0; index < nodes.length; index += 1) {
            const node = nodes[index]
            if (!node || visitedNodes.has(node)) {
                continue
            }
            visitedNodes.add(node)
            FreeShapeRoots.#markReachable(node.representation, links, represented)
            LongLists.append(nodes, node.children ?? [])
            nodes.push(node.reference)
        }

        // The SDR list retains exchange order even when source labels are out of sequence.
        definitions.forEach((entity) => {
            if (entity.name !== 'SHAPE_DEFINITION_REPRESENTATION') {
                return
            }
            const args = entity.linkedArgs ?? []
            const definition = args[0]
            const representation = args[1]
            if (definition?.name !== 'PRODUCT_DEFINITION_SHAPE' || !FreeShapeRoots.#isShapeRepresentation(representation)) {
                return
            }
            if (represented.has(representation.id)) {
                return
            }
            const style = StepStyleResolution.resolveForRepresentationScope(representation, styleIndex.stylesByTargetId, links)
            const node = new SemanticNode({
                id: entity.id,
                entityId: entity.id,
                name: typeof representation.linkedArgs?.[0] === 'string' ? representation.linkedArgs[0] : '',
                representation,
                shapeDefinitionRepresentations: [representation],
                representationLinks: links.get(representation.id) ?? [],
                style,
                color: style?.color ?? null
            })
            const owner = definition.linkedArgs?.[2]
            freeRoots.push({ node, sourceId: owner?.name?.startsWith('PRODUCT_DEFINITION') ? owner.id : entity.id })
            document.diagnostics ??= []
            document.diagnostics.push({
                stage: 'semantic',
                entityId: entity.id,
                message: 'Transferred shape without a resolvable product owner'
            })
            FreeShapeRoots.#markReachable(representation, links, represented)
        })
        if (freeRoots.length > 0) {
            FreeShapeRoots.#insertInExchangeOrder(stepDocument, document, freeRoots)
        }
    }

    /**
     * Inserts free shape roots between the product roots.
     *
     * STEP root selection lists product definitions and shape definition
     * representations in the order of the exchange. The order of the product roots is kept.
     *
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP exchange.
     * @param {import('../document-model.mjs').SemanticDocument} document Document whose roots are updated in place.
     * @param {{node: SemanticNode, sourceId: number}[]} freeRoots Additional roots and source entity IDs in exchange order.
     * @returns {void} Updates the given document.
     */
    static #insertInExchangeOrder(stepDocument, document, freeRoots) {
        const ranks = new Map()
        stepDocument.entities.forEach((entity) => ranks.set(entity.id, ranks.size))
        for (const { node, sourceId } of freeRoots) {
            const rank = ranks.get(sourceId)
            const next = document.roots.findIndex((root) => ranks.get(document.products.get(root?.productId)?.definition?.id) > rank)
            document.roots.splice(next < 0 ? document.roots.length : next, 0, node)
        }
    }

    /**
     * Records every representation reachable through peer links or mapped items.
     *
     * The caller shares the visited set across the existing roots and each newly
     * transferred free shape. Marking IDs before following links also breaks cycles.
     *
     * @param {import('../../step/types.mjs').StepEntity|null|undefined} representation Starting representation, if resolved.
     * @param {Map<number, import('../../step/types.mjs').StepEntity[]>} links Bidirectional representation links keyed by STEP entity ID.
     * @param {Set<number>} represented Mutable set of IDs already reachable from a semantic root.
     * @returns {void} Adds reachable representation IDs to `represented`.
     */
    static #markReachable(representation, links, represented) {
        const pending = [representation]
        for (let index = 0; index < pending.length; index += 1) {
            const current = pending[index]
            if (!current || represented.has(current.id)) {
                continue
            }
            represented.add(current.id)
            pending.push(...(links.get(current.id) ?? []))
            // MAPPED_ITEM points to a REPRESENTATION_MAP in argument 1. Its own
            // argument 1 is the mapped representation, which may itself contain maps.
            for (const item of Array.isArray(current.linkedArgs?.[1]) ? current.linkedArgs[1] : []) {
                if (item?.name === 'MAPPED_ITEM') {
                    pending.push(item.linkedArgs?.[1]?.linkedArgs?.[1])
                }
            }
        }
    }

    /**
     * Checks that a linked entity has the inherited shape-representation name and item aggregate.
     *
     * @param {import('../../step/types.mjs').StepEntity|null|undefined} entity Candidate target of an SDR.
     * @returns {boolean} Whether the candidate supplies shape items through its second linked argument.
     */
    static #isShapeRepresentation(entity) {
        return typeof entity?.name === 'string' && entity.name.endsWith('SHAPE_REPRESENTATION') && Array.isArray(entity.linkedArgs?.[1])
    }
}
