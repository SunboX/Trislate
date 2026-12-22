import { indexShapeRepresentationLinks } from '../shape-representation-links.mjs'
import { StepSemanticNodes } from './styles-and-nodes.mjs'
import { StepPlacements } from './placements.mjs'
import { PlacementFrames, StepProducts, StepValues } from './shared-utils.mjs'
import { SemanticPlacement, StepUnits } from './units.mjs'
import { SemanticProduct, createSemanticDocument } from '../document-model.mjs'
import { retainRepresentationShapeBindings } from '../representation-shape-bindings.mjs'
import { FreeShapeRoots } from './free-shape-roots.mjs'
import { resolveAssemblyRelationshipTransfers } from './assembly-relationship-transfer.mjs'

/** Transfers STEP products, instances, and style bindings into the semantic document. */
export class SemanticDocumentBuilder {
    /**
     * Builds assembly nodes and shape bindings in the requested geometric transfer unit.
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP document whose shapes and angle scales are annotated.
     * @param {string} [linearUnit] Working unit for geometry, defaulting to millimetres.
     * @returns {import('../document-model.mjs').SemanticDocument} Indexed semantic document.
     * @throws {TypeError} If the linked document or its entity map is missing.
     */
    static build(stepDocument, linearUnit) {
        if (!stepDocument || !stepDocument.entities) {
            throw new TypeError('buildSemanticDocument expects a linked STEP document')
        }

        const document = createSemanticDocument()
        const productIndex = SemanticDocumentBuilder.#indexProducts(stepDocument)
        productIndex.rejectedShapeItems = retainRepresentationShapeBindings(
            stepDocument,
            productIndex.relationshipEndpoints,
            linearUnit,
            productIndex.shapeRecords
        )
        const styleIndex = StepSemanticNodes.indexStyles(stepDocument)

        for (const [id, style] of styleIndex.stylesByTargetId.entries()) {
            document.styles.set(id, style)
        }
        for (const [id, color] of styleIndex.colorsById.entries()) {
            document.colors.set(id, color)
        }
        for (const [id, product] of productIndex.productsById.entries()) {
            document.products.set(id, product)
        }

        const rootProductIds = []
        for (const [id, product] of productIndex.productsById.entries()) {
            // Products that are never referenced by an assembly usage occurrence become document roots.
            if (!productIndex.childProductIds.has(id)) {
                rootProductIds.push(id)
            }
        }

        const nodeCache = new Map()
        for (const rootId of rootProductIds) {
            const node = StepSemanticNodes.buildProductNode(rootId, productIndex, styleIndex, nodeCache)
            if (node) {
                document.roots.push(node)
            }
        }

        FreeShapeRoots.append(stepDocument, document, styleIndex, productIndex.shapeRecords)
        StepUnits.transfer(stepDocument, document, linearUnit)
        SemanticPlacement.normalizeDocumentPlacements(document)
        SemanticPlacement.indexNodes(document.nodes, document.roots)

        return document
    }

    /**
     * Indexes products, product definitions, assembly instances, and representation links.
     *
     * @param {import('../../step/types.mjs').StepDocument} stepDocument Linked STEP document in exchange order.
     * @returns {import('../types.mjs').ProductIndex} Product, assembly and representation indexes for this transfer.
     * @private
     */
    static #indexProducts(stepDocument) {
        // Preserve the model order of STEP root selection. The shape
        // graph also needs the relative order of SDR and SRR records, including unowned SDRs.
        const relationships = []
        const shapeDefinitions = []
        const placementContexts = []
        const productsById = new Map()
        const formationToProductId = new Map()
        const definitionToProductId = new Map()
        const pdsToProductId = new Map()
        const representationLinksBySourceId = new Map()
        const representationGraphLinksById = new Map()
        const shapeTransferSharings = new Map()
        const instanceRecordsByNauoId = new Map()
        const instanceRecordsByPdsId = new Map()
        const pendingDefinitionShapesByNauoId = new Map()
        const childrenByParentProductId = new Map()
        const childProductIds = new Set()
        const registeredChildInstanceKeys = new Set()

        // The index passes read the entity map without changing it. Map#forEach visits it in
        // exchange order, as values() does, without allocating an iterator result per entity.
        stepDocument.entities.forEach((entity) => {
            if (entity.name === 'PRODUCT') {
                // Use the STEP PRODUCT name as the label. Fall back to the product ID only for a blank name.
                const productName = StepValues.stringValue(entity.linkedArgs?.[1]) || StepValues.stringValue(entity.linkedArgs?.[0]) || ''
                const product = new SemanticProduct({
                    id: entity.id,
                    name: productName,
                    description: StepValues.stringValue(entity.linkedArgs?.[2]) || '',
                    entity
                })
                productsById.set(entity.id, product)
            }
            if (entity.name === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION' || entity.type === 'complex_entity') {
                // Complex records may carry CONTEXT_DEPENDENT_SHAPE_REPRESENTATION as one part.
                placementContexts.push(entity)
            }
        })

        stepDocument.entities.forEach((entity) => {
            switch (entity.name) {
                case 'PRODUCT_DEFINITION_FORMATION':
                case 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE': {
                    const productEntity = entity.linkedArgs?.[2]
                    if (productEntity?.name === 'PRODUCT') {
                        formationToProductId.set(entity.id, productEntity.id)
                    }
                    break
                }
                case 'PRODUCT_DEFINITION': {
                    const formationEntity = entity.linkedArgs?.[2]
                    if (formationEntity) {
                        const productId = StepProducts.resolveIdFromFormation(formationEntity, formationToProductId)
                        if (productId !== null) {
                            definitionToProductId.set(entity.id, productId)
                            const product = productsById.get(productId)
                            if (product) {
                                product.definition = entity
                            }
                        }
                    }
                    break
                }
                case 'PRODUCT_DEFINITION_SHAPE': {
                    const definitionEntity = entity.linkedArgs?.[2]
                    if (definitionEntity) {
                        if (definitionEntity.name === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
                            const instanceRecord = instanceRecordsByNauoId.get(definitionEntity.id)
                            if (instanceRecord) {
                                SemanticDocumentBuilder.#attachDefinitionShapeToInstanceRecord(instanceRecord, entity, instanceRecordsByPdsId)
                            } else {
                                pendingDefinitionShapesByNauoId.set(definitionEntity.id, entity)
                            }
                        } else {
                            const productId =
                                definitionToProductId.get(definitionEntity.id) ??
                                StepProducts.resolveIdFromDefinition(definitionEntity, formationToProductId)
                            if (productId !== null) {
                                pdsToProductId.set(entity.id, productId)
                                const product = productsById.get(productId)
                                if (product) {
                                    product.definitionShape = entity
                                    SemanticDocumentBuilder.#addRepresentationLink(shapeTransferSharings, definitionEntity, entity)
                                }
                            }
                        }
                    }
                    break
                }
                case 'SHAPE_DEFINITION_REPRESENTATION': {
                    relationships.push(entity)
                    shapeDefinitions.push(entity)
                    const pdsEntity = entity.linkedArgs?.[0]
                    const representationEntity = entity.linkedArgs?.[1]
                    if (pdsEntity) {
                        const productId =
                            pdsToProductId.get(pdsEntity.id) ?? StepProducts.resolveIdFromPds(pdsEntity, definitionToProductId, formationToProductId)
                        if (productId !== null) {
                            pdsToProductId.set(pdsEntity.id, productId)
                            const product = productsById.get(productId)
                            if (product) {
                                if (representationEntity) {
                                    SemanticDocumentBuilder.#addRepresentationLink(shapeTransferSharings, pdsEntity, representationEntity)
                                }
                                if (representationEntity && !product.shapeDefinitionRepresentations.some((entry) => entry.id === representationEntity.id)) {
                                    product.shapeDefinitionRepresentations.push(representationEntity)
                                }
                                if (product.representation && representationEntity) {
                                    SemanticDocumentBuilder.#addRepresentationLink(representationLinksBySourceId, product.representation, representationEntity)
                                    SemanticDocumentBuilder.#addRepresentationLink(representationGraphLinksById, product.representation, representationEntity)
                                    SemanticDocumentBuilder.#addRepresentationLink(representationGraphLinksById, representationEntity, product.representation)
                                } else {
                                    product.representation = representationEntity ?? null
                                }
                            }
                        }
                    }
                    break
                }
                case 'SHAPE_REPRESENTATION_RELATIONSHIP': {
                    relationships.push(entity)
                    const sourceRepresentation = entity.linkedArgs?.[2]
                    const targetRepresentation = entity.linkedArgs?.[3]
                    if (sourceRepresentation && targetRepresentation) {
                        SemanticDocumentBuilder.#addRepresentationLink(shapeTransferSharings, sourceRepresentation, targetRepresentation)
                        SemanticDocumentBuilder.#addRepresentationLink(shapeTransferSharings, targetRepresentation, sourceRepresentation)
                        SemanticDocumentBuilder.#addRepresentationLink(representationLinksBySourceId, sourceRepresentation, targetRepresentation)
                        SemanticDocumentBuilder.#addRepresentationLink(representationGraphLinksById, sourceRepresentation, targetRepresentation)
                        SemanticDocumentBuilder.#addRepresentationLink(representationGraphLinksById, targetRepresentation, sourceRepresentation)
                    }
                    break
                }
                case 'NEXT_ASSEMBLY_USAGE_OCCURRENCE': {
                    const instanceName = StepValues.stringValue(entity.linkedArgs?.[2]) || ''
                    const parentDefinition = entity.linkedArgs?.[3]
                    const childDefinition = entity.linkedArgs?.[4]
                    const parentProductId = parentDefinition ? StepProducts.resolveIdFromDefinition(parentDefinition, formationToProductId) : null
                    const childProductId = childDefinition ? StepProducts.resolveIdFromDefinition(childDefinition, formationToProductId) : null
                    if (parentProductId !== null && childProductId !== null) {
                        const instanceRecord = {
                            id: entity.id,
                            instanceName,
                            parentProductId,
                            childProductId,
                            entity,
                            pdsId: null,
                            definitionShape: null,
                            placement: null
                        }
                        SemanticDocumentBuilder.#registerChildInstanceRecord(
                            instanceRecord,
                            productsById,
                            childrenByParentProductId,
                            childProductIds,
                            registeredChildInstanceKeys
                        )
                        instanceRecordsByNauoId.set(entity.id, instanceRecord)
                        const pendingDefinitionShape = pendingDefinitionShapesByNauoId.get(entity.id)
                        if (pendingDefinitionShape) {
                            SemanticDocumentBuilder.#attachDefinitionShapeToInstanceRecord(instanceRecord, pendingDefinitionShape, instanceRecordsByPdsId)
                        }
                    }
                    break
                }
                default:
                    break
            }
        })

        for (const [productId, product] of productsById.entries()) {
            if (!product.name) {
                product.name = StepProducts.resolveProductFallbackName(product)
            }
            if (!product.representation && product.definitionShape) {
                const representation = StepPlacements.findRepresentationFromDefinitionShape(product.definitionShape)
                if (representation) {
                    product.representation = representation
                }
            }
        }

        SemanticDocumentBuilder.#inferMappedItemAssemblyInstances(
            stepDocument.entities,
            productsById,
            childrenByParentProductId,
            childProductIds,
            registeredChildInstanceKeys
        )

        const missingProductContexts = new Map()
        placementContexts.forEach((entity) => {
            const cdsr = StepPlacements.extractContextDependentShapeRepresentation(entity, stepDocument.entities)
            if (!cdsr) {
                return
            }

            const instanceRecord = instanceRecordsByPdsId.get(cdsr.pdsEntity.id)
            if (!instanceRecord) {
                return
            }

            if (!productsById.get(instanceRecord.parentProductId)?.shapeDefinitionRepresentations.length ||
                !productsById.get(instanceRecord.childProductId)?.shapeDefinitionRepresentations.length) {
                const contexts = missingProductContexts.get(instanceRecord) ?? []
                contexts.push(cdsr)
                missingProductContexts.set(instanceRecord, contexts)
            } else {
                instanceRecord.placement = StepPlacements.buildInstancePlacement(cdsr, instanceRecord, stepDocument.entities, productsById)
            }
        })

        return {
            // The binder and free-root traversal read the same links without mutating them.
            shapeRecords: { definitions: shapeDefinitions, links: indexShapeRepresentationLinks(stepDocument, relationships) },
            productsById,
            formationToProductId,
            definitionToProductId,
            pdsToProductId,
            representationLinksBySourceId,
            representationGraphLinksById,
            shapeTransferSharings,
            childrenByParentProductId,
            childProductIds,
            relationshipEndpoints: resolveAssemblyRelationshipTransfers(stepDocument.entities, missingProductContexts, productsById),
            boundAssemblyRelationships: new Set()
        }
    }

    /**
     * Collects mapped-item child instances referenced by one parent product representation.
     *
     * @param {SemanticProduct} parentProduct Parent product candidate.
     * @param {Map<number, object>} entities Linked STEP entity map.
     * @param {Map<number, number>} productIdByRepresentationId Product ids keyed by representation id.
     * @returns {object[]} Synthetic instance records for mapped child products.
     * @private
     */
    static #collectMappedItemAssemblyChildren(parentProduct, entities, productIdByRepresentationId) {
        const children = []
        for (const item of parentProduct?.representation?.linkedArgs?.[1] ?? []) {
            if (item?.name !== 'MAPPED_ITEM') {
                continue
            }

            const representationMap = StepValues.resolveValue(item.linkedArgs?.[1] ?? item.args?.[1], entities)
            const childRepresentation = StepValues.resolveValue(representationMap?.linkedArgs?.[1] ?? representationMap?.args?.[1], entities)
            const childProductId = productIdByRepresentationId.get(childRepresentation?.id)
            if (childProductId === null || childProductId === undefined || childProductId === parentProduct.id) {
                continue
            }

            children.push({
                id: item.id,
                instanceName: StepValues.stringValue(item.linkedArgs?.[0] ?? item.args?.[0]) || '',
                parentProductId: parentProduct.id,
                childProductId,
                entity: item,
                pdsId: null,
                definitionShape: null,
                placement: SemanticDocumentBuilder.#buildMappedItemPlacement(
                    item,
                    representationMap,
                    parentProduct.representation,
                    childRepresentation,
                    parentProduct.id,
                    childProductId,
                    entities
                )
            })
        }

        return children
    }

    /**
     * Builds a placement payload for one mapped-item child occurrence.
     *
     * @param {object} mappedItem `MAPPED_ITEM` entity.
     * @param {object|null} representationMap Owning `REPRESENTATION_MAP`.
     * @param {object|null} parentRepresentation Parent representation that owns the mapped item.
     * @param {object|null} childRepresentation Representation reached through the representation map.
     * @param {number} parentProductId Parent product id.
     * @param {number} childProductId Child product id.
     * @param {Map<number, object>} entities Linked STEP entity map.
     * @returns {object} Placement payload compatible with ordinary assembly occurrences.
     * @private
     */
    static #buildMappedItemPlacement(
        mappedItem,
        representationMap,
        parentRepresentation,
        childRepresentation,
        parentProductId,
        childProductId,
        entities
    ) {
        const sourcePlacement = StepPlacements.resolveAxisPlacement(
            StepValues.resolveValue(representationMap?.linkedArgs?.[0] ?? representationMap?.args?.[0], entities),
            entities
        )
        const targetPlacement = StepPlacements.resolveAxisPlacement(StepValues.resolveValue(mappedItem.linkedArgs?.[2] ?? mappedItem.args?.[2], entities), entities)
        const sourceLengthUnit = StepUnits.resolveRepresentationLength(childRepresentation, entities)
        const targetLengthUnit = StepUnits.resolveRepresentationLength(parentRepresentation, entities)
        const delta = PlacementFrames.composePlacementTransform(sourcePlacement, targetPlacement)
        const instanceName = StepValues.stringValue(mappedItem.linkedArgs?.[0] ?? mappedItem.args?.[0]) || ''

        return {
            id: mappedItem.id,
            name: instanceName,
            instanceName,
            parentProductId,
            childProductId,
            pdsId: null,
            relationship: {
                id: representationMap?.id ?? null,
                sourceRepresentationId: childRepresentation?.id ?? null,
                targetRepresentationId: parentRepresentation?.id ?? null,
                transformationId: mappedItem.id
            },
            transform: {
                id: mappedItem.id,
                sourcePlacement,
                targetPlacement,
                sourceLengthUnit,
                targetLengthUnit,
                translation: delta.translation,
                rotation: delta.rotation,
                matrix: delta.matrix
            }
        }
    }

    /**
     * Attaches one product-definition shape to its assembly occurrence record.
     *
     * Some AP214 exporters emit `PRODUCT_DEFINITION_SHAPE` before the matching
     * `NEXT_ASSEMBLY_USAGE_OCCURRENCE`. Keeping the attachment in one helper lets the
     * indexer handle either STEP entity order while preserving the same occurrence record.
     *
     * @param {object} instanceRecord Assembly occurrence record.
     * @param {object} definitionShape Product-definition shape entity for the occurrence.
     * @param {Map<number, object>} instanceRecordsByPdsId Occurrences keyed by PDS id.
     * @returns {void}
     * @private
     */
    static #attachDefinitionShapeToInstanceRecord(instanceRecord, definitionShape, instanceRecordsByPdsId) {
        instanceRecord.pdsId = definitionShape.id
        instanceRecord.definitionShape = definitionShape
        instanceRecordsByPdsId.set(definitionShape.id, instanceRecord)
    }

    /**
     * Registers one child instance record and updates the owning product relationships.
     *
     * @param {object} instanceRecord Child instance metadata.
     * @param {Map<number, SemanticProduct>} productsById Products indexed by id.
     * @param {Map<number, object[]>} childrenByParentProductId Parent-to-children index.
     * @param {Set<number>} childProductIds Product ids that are consumed by an assembly parent.
     * @param {Set<string>} registeredChildInstanceKeys Duplicate guard.
     * @returns {void}
     * @private
     */
    static #registerChildInstanceRecord(
        instanceRecord,
        productsById,
        childrenByParentProductId,
        childProductIds,
        registeredChildInstanceKeys
    ) {
        const duplicateKey = `${instanceRecord.parentProductId}:${instanceRecord.id}`
        if (registeredChildInstanceKeys.has(duplicateKey)) {
            return
        }

        registeredChildInstanceKeys.add(duplicateKey)
        childProductIds.add(instanceRecord.childProductId)

        const children = childrenByParentProductId.get(instanceRecord.parentProductId) ?? []
        children.push(instanceRecord)
        childrenByParentProductId.set(instanceRecord.parentProductId, children)

        const parentProduct = productsById.get(instanceRecord.parentProductId)
        const childProduct = productsById.get(instanceRecord.childProductId)
        if (parentProduct) {
            parentProduct.childIds.add(instanceRecord.childProductId)
        }
        if (childProduct) {
            childProduct.parentIds.add(instanceRecord.parentProductId)
        }
    }

    /**
     * Infers assembly child instances from direct mapped-item references in shape representations.
     *
     * Some STEP files encode the assembly through MAPPED_ITEM and REPRESENTATION_MAP alone.
     * Create an instance for each mapped child when NEXT_ASSEMBLY_USAGE_OCCURRENCE records are absent.
     *
     * @param {Map<number, object>} entities Linked STEP entity map.
     * @param {Map<number, SemanticProduct>} productsById Products indexed by id.
     * @param {Map<number, object[]>} childrenByParentProductId Parent-to-children index.
     * @param {Set<number>} childProductIds Product ids that are consumed by an assembly parent.
     * @param {Set<string>} registeredChildInstanceKeys Duplicate guard.
     * @returns {void}
     * @private
     */
    static #inferMappedItemAssemblyInstances(
        entities,
        productsById,
        childrenByParentProductId,
        childProductIds,
        registeredChildInstanceKeys
    ) {
        const productIdByRepresentationId = new Map()
        for (const product of productsById.values()) {
            if (product.representation?.id !== undefined && product.representation?.id !== null) {
                productIdByRepresentationId.set(product.representation.id, product.id)
            }
        }

        for (const parentProduct of productsById.values()) {
            const mappedChildren = SemanticDocumentBuilder.#collectMappedItemAssemblyChildren(parentProduct, entities, productIdByRepresentationId)
            const unresolvedOccurrencesByChildId = SemanticDocumentBuilder.#indexUnresolvedStructuredOccurrences(parentProduct.id, childrenByParentProductId)
            for (const instanceRecord of mappedChildren) {
                const structuredOccurrence = SemanticDocumentBuilder.#resolveStructuredOccurrenceForMappedItem(instanceRecord, unresolvedOccurrencesByChildId)
                if (structuredOccurrence) {
                    SemanticDocumentBuilder.#mergeMappedItemPlacementIntoStructuredOccurrence(structuredOccurrence, instanceRecord)
                    continue
                }

                SemanticDocumentBuilder.#registerChildInstanceRecord(
                    instanceRecord,
                    productsById,
                    childrenByParentProductId,
                    childProductIds,
                    registeredChildInstanceKeys
                )
            }
        }
    }

    /**
     * Adds one representation relationship edge to an index.
     *
     * STEP exporters use relationship direction inconsistently for placement-only product labels and
     * concrete B-Rep labels. Keep the directed index for style inheritance, but expose a graph index for
     * ordered hierarchy serialization.
     *
     * @param {Map<number, object[]>} links Representation relation index.
     * @param {object} source Source representation.
     * @param {object} target Target representation.
     * @returns {void}
     * @private
     */
    static #addRepresentationLink(links, source, target) {
        const relations = links.get(source.id) ?? []
        relations.push(target)
        links.set(source.id, relations)
    }

    /**
     * Indexes product-structure occurrences whose placement must be supplied by mapped representation items.
     *
     * AP203 assemblies can describe a child through both NEXT_ASSEMBLY_USAGE_OCCURRENCE and a mapped item.
     * Retain one child from the product structure and apply the mapped item's placement to that child.
     *
     * @param {number} parentProductId Parent product id.
     * @param {Map<number, object[]>} childrenByParentProductId Parent-to-child occurrence index.
     * @returns {Map<number, object[]>} Unplaced structured occurrences grouped by child product id.
     * @private
     */
    static #indexUnresolvedStructuredOccurrences(parentProductId, childrenByParentProductId) {
        const unresolvedOccurrencesByChildId = new Map()
        for (const occurrence of childrenByParentProductId.get(parentProductId) ?? []) {
            if (occurrence.entity?.name !== 'NEXT_ASSEMBLY_USAGE_OCCURRENCE' || occurrence.placement) {
                continue
            }

            const occurrences = unresolvedOccurrencesByChildId.get(occurrence.childProductId) ?? []
            occurrences.push(occurrence)
            unresolvedOccurrencesByChildId.set(occurrence.childProductId, occurrences)
        }

        return unresolvedOccurrencesByChildId
    }

    /**
     * Finds the next product-structure occurrence matched by one mapped-item child record.
     *
     * @param {object} mappedItemRecord Synthetic mapped-item child record.
     * @param {Map<number, object[]>} unresolvedOccurrencesByChildId Unplaced occurrences grouped by child id.
     * @returns {object|null} Matching structured occurrence, or `null` when the mapped item is the only structure.
     * @private
     */
    static #resolveStructuredOccurrenceForMappedItem(mappedItemRecord, unresolvedOccurrencesByChildId) {
        const occurrences = unresolvedOccurrencesByChildId.get(mappedItemRecord.childProductId)
        if (!occurrences || occurrences.length === 0) {
            return null
        }

        return occurrences.shift() ?? null
    }

    /**
     * Copies mapped-item placement metadata onto an existing product-structure occurrence.
     *
     * @param {object} structuredOccurrence Existing `NEXT_ASSEMBLY_USAGE_OCCURRENCE` child record.
     * @param {object} mappedItemRecord Synthetic mapped-item child record carrying placement data.
     * @returns {void}
     * @private
     */
    static #mergeMappedItemPlacementIntoStructuredOccurrence(structuredOccurrence, mappedItemRecord) {
        structuredOccurrence.placement = mappedItemRecord.placement
        if (!structuredOccurrence.instanceName && mappedItemRecord.instanceName) {
            structuredOccurrence.instanceName = mappedItemRecord.instanceName
        }
    }
}
