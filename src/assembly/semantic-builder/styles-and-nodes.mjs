import { StepStyleResolution } from './style-resolution.mjs'
import { StepValues } from './shared-utils.mjs'
import { SemanticColor, SemanticNode, SemanticStyle } from '../document-model.mjs'
import { buildTransferredRelationshipReference } from './assembly-relationship-transfer.mjs'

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
