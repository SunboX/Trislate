/** @import { StepEntity } from '../step/types.mjs' */
/** @import { SemanticProduct } from './document-model.mjs' */

/**
 * @typedef {Map<number, StepEntity>|StepEntity[]} EntityRecords The complete exchange or an ordered subset of its original records.
 *
 * @typedef {object} ShapeRecords Inputs shared by shape binding and free-root transfer.
 * @property {StepEntity[]} definitions All SHAPE_DEFINITION_REPRESENTATION records in exchange order.
 * @property {Map<number, StepEntity[]>} links Related STEP representations by source representation ID.
 */

/**
 * @typedef {object} ProductIndex Relationships collected for one semantic transfer.
 * @property {ShapeRecords} shapeRecords Shape definitions and representation links, including unowned definitions.
 * @property {Map<number, SemanticProduct>} productsById Semantic products keyed by source ID.
 * @property {Map<number, number>} formationToProductId Product ID by formation ID.
 * @property {Map<number, number>} definitionToProductId Product ID by product definition ID.
 * @property {Map<number, number>} pdsToProductId Product ID by definition shape ID.
 * @property {Map<number, StepEntity[]>} representationLinksBySourceId Directed product representation links.
 * @property {Map<number, StepEntity[]>} representationGraphLinksById Bidirectional product links.
 * @property {Map<number, StepEntity[]>} shapeTransferSharings Direct transfers by owner ID.
 * @property {Map<number, object[]>} childrenByParentProductId Ordered assembly occurrences by parent ID.
 * @property {Set<number>} childProductIds Products consumed as children of an assembly.
 * @property {Set<StepEntity>} relationshipEndpoints Representation endpoints reached through assembly relationships.
 * @property {Set<StepEntity>} boundAssemblyRelationships Relationships already transferred to a node.
 * @property {boolean} [rejectedShapeItems] Whether shape construction rejected any active item.
 */

export {}
