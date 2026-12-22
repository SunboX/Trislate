import { StepStyleResolution } from './style-resolution.mjs'
import { SemanticNode } from '../document-model.mjs'
import { indexShapeRepresentationLinks } from '../shape-representation-links.mjs'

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
            nodes.push(...(node.children ?? []), node.reference)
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
