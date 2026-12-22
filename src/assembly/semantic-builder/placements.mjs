import { PlacementFrames, StepValues } from './shared-utils.mjs'
import { Vector3 } from '../../brep/placement/vector3-utils.mjs'
import { StepUnits } from './units.mjs'
import { cartesianOperatorPlacement } from '../../brep/placement/cartesian-placement.mjs'

/** Reads geometric placement and instance transformation records from STEP. */
export class StepPlacements {
    /**
     * Finds the representation from definition shape.
     * @param {object} definitionShape Input definition shape supplying `linkedArgs`.
     * @returns {unknown} Value produced by the current representation from definition shape.
     */
    static findRepresentationFromDefinitionShape(definitionShape) {
        const representation = definitionShape?.linkedArgs?.[1]
        return representation && typeof representation === 'object' && Array.isArray(representation.linkedArgs) ? representation : null
    }

    /**
     * Extracts a context-dependent shape representation record from a plain or complex entity.
     *
     * @param {object|null} entity STEP entity.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {object|null} Context-dependent shape representation record.
     * @internal
     */
    static extractContextDependentShapeRepresentation(entity, entities) {
        if (!entity) {
            return null
        }

        if (entity.name === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') {
            const relationship = StepValues.resolveValue(entity.linkedArgs?.[0] ?? entity.args?.[0], entities)
            const pdsEntity = StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities)
            if (relationship && pdsEntity) {
                return {
                    id: entity.id,
                    entity,
                    relationship,
                    pdsEntity
                }
            }
        }

        if (entity.type === 'complex_entity') {
            const part = StepValues.getComplexPart(entity, 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')
            if (part) {
                const relationship = StepValues.resolveValue(part.args?.[0], entities)
                const pdsEntity = StepValues.resolveValue(part.args?.[1], entities)
                if (relationship && pdsEntity) {
                    return {
                        id: entity.id,
                        entity,
                        relationship,
                        pdsEntity
                    }
                }
            }
        }

        return null
    }

    /**
     * Builds the assembly placement payload for an instance relationship.
     *
     * @param {object} cdsr Context-dependent shape representation record.
     * @param {object} instanceRecord Assembly instance record.
     * @param {Map<number, object>} entities Linked entity map.
     * @param {Map<number, object>} [productsById=new Map()] Products keyed by product id.
     * @param {boolean|undefined} reversed Whether to invert the representation transform, when specified.
     * @returns {object} Placement payload.
     * @internal
     */
    static buildInstancePlacement(cdsr, instanceRecord, entities, productsById = new Map(), reversed) {
        const relationshipInfo = StepPlacements.extractRepresentationRelationship(cdsr.relationship, entities)
        const parent = productsById.get(instanceRecord.parentProductId)
        const child = productsById.get(instanceRecord.childProductId)
        if (reversed === undefined && relationshipInfo?.itemDefinedTransformation?.name === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D') {
            reversed = child?.shapeDefinitionRepresentations?.includes(relationshipInfo.targetRepresentation) ||
                parent?.shapeDefinitionRepresentations?.includes(relationshipInfo.sourceRepresentation) || false
        }
        const transform = relationshipInfo?.itemDefinedTransformation
            ? StepPlacements.#buildTransformFromItemDefinedTransformation(relationshipInfo.itemDefinedTransformation, relationshipInfo, entities, {
                  parentRepresentation: parent?.representation ?? null,
                  childRepresentation: child?.representation ?? null,
                  reversed
              })
            : reversed === undefined ? StepPlacements.identityPlacementTransform() : null

        return {
            id: cdsr.id,
            name: instanceRecord.instanceName,
            instanceName: instanceRecord.instanceName,
            parentProductId: instanceRecord.parentProductId,
            childProductId: instanceRecord.childProductId,
            pdsId: instanceRecord.pdsId,
            relationship: {
                id: relationshipInfo?.relationshipEntity?.id ?? cdsr.relationship?.id ?? null,
                sourceRepresentationId: relationshipInfo?.sourceRepresentation?.id ?? null,
                targetRepresentationId: relationshipInfo?.targetRepresentation?.id ?? null,
                transformationId: relationshipInfo?.itemDefinedTransformation?.id ?? null
            },
            transform
        }
    }

    /**
     * Resolves the source representation, target representation, units, and optional transformation for a relationship.
     *
     * @param {object|null} relationshipEntity Relationship entity.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {object|null} Relationship details.
     * @internal
     */
    static extractRepresentationRelationship(relationshipEntity, entities) {
        if (!relationshipEntity) {
            return null
        }

        if (relationshipEntity.name === 'REPRESENTATION_RELATIONSHIP' || relationshipEntity.name === 'SHAPE_REPRESENTATION_RELATIONSHIP') {
            const sourceRepresentation = StepValues.resolveValue(relationshipEntity.linkedArgs?.[2] ?? relationshipEntity.args?.[2], entities)
            const targetRepresentation = StepValues.resolveValue(relationshipEntity.linkedArgs?.[3] ?? relationshipEntity.args?.[3], entities)
            return {
                relationshipEntity,
                sourceRepresentation,
                targetRepresentation,
                sourceLengthUnit: StepUnits.resolveRepresentationLength(sourceRepresentation, entities),
                targetLengthUnit: StepUnits.resolveRepresentationLength(targetRepresentation, entities),
                itemDefinedTransformation: null
            }
        }

        if (relationshipEntity.type === 'complex_entity') {
            const relationshipPart = StepValues.getComplexPart(relationshipEntity, 'REPRESENTATION_RELATIONSHIP')
            const transformPart = StepValues.getComplexPart(relationshipEntity, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION')
            if (!relationshipPart && !transformPart) {
                return null
            }

            const baseRelationship = StepValues.resolveValue(relationshipPart?.args ?? [], entities)
            const itemDefinedTransformation = StepValues.resolveValue(transformPart?.args?.[0], entities)
            const sourceRepresentation = Array.isArray(baseRelationship) ? baseRelationship[2] : null
            const targetRepresentation = Array.isArray(baseRelationship) ? baseRelationship[3] : null
            return {
                relationshipEntity,
                sourceRepresentation,
                targetRepresentation,
                sourceLengthUnit: StepUnits.resolveRepresentationLength(sourceRepresentation, entities),
                targetLengthUnit: StepUnits.resolveRepresentationLength(targetRepresentation, entities),
                itemDefinedTransformation
            }
        }

        return null
    }

    /**
     * Builds a placement transform from an `ITEM_DEFINED_TRANSFORMATION`.
     *
     * @param {object} itemDefinedTransformation Transformation entity.
     * @param {object|null} relationshipInfo Relationship metadata.
     * @param {Map<number, object>} entities Linked entity map.
     * @param {{parentRepresentation?: object|null, childRepresentation?: object|null}} [context={}] Relationship direction context.
     * @returns {object} Placement transform.
     * @private
     */
    static #buildTransformFromItemDefinedTransformation(itemDefinedTransformation, relationshipInfo, entities, context = {}) {
        if (context.reversed !== undefined && itemDefinedTransformation.name === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D') {
            const [, , , axis1, axis2, point, scale, axis3] = itemDefinedTransformation.linkedArgs
            if (point?.name !== 'CARTESIAN_POINT') {
                return null
            }
            // Normalize the STEP direction ratios before constructing the 3D frame.
            /**
             * Computes direction for placements.
             * @param {unknown} axis Axis used by the operation.
             * @param {number[]} fallback Fallback used by the operation.
             * @returns {number[]} Value.
             */
            const direction = (axis, fallback) => StepPlacements.#normalizeDirection(StepPlacements.#normalizeDirection(PlacementFrames.directionValue(axis, fallback)))
            const x = direction(axis1, [1, 0, 0])
            const y = direction(axis2, [0, 1, 0])
            const z = axis3 ? direction(axis3, [0, 0, 1]) : StepPlacements.#normalizeDirection(Vector3.cross(x, y))
            const frameX = StepPlacements.#normalizeDirection(StepPlacements.#crossCross3(z, x, z))
            const operator = { axes: [frameX, StepPlacements.#normalizeDirection(Vector3.cross(z, frameX)), z], origin: PlacementFrames.pointValue(point),
                scale: typeof scale === 'number' ? scale : 1, reversed: context.reversed }
            return { id: itemDefinedTransformation.id, cartesianOperator: operator, targetLengthUnit: relationshipInfo.targetLengthUnit,
                matrix: cartesianOperatorPlacement(operator, 1).matrix }
        }
        let origin = StepValues.resolveValue(itemDefinedTransformation.linkedArgs?.[2] ?? itemDefinedTransformation.args?.[2], entities)
        let target = StepValues.resolveValue(itemDefinedTransformation.linkedArgs?.[3] ?? itemDefinedTransformation.args?.[3], entities)
        if (context.reversed !== undefined) {
            if (origin?.name !== 'AXIS2_PLACEMENT_3D' || target?.name !== 'AXIS2_PLACEMENT_3D') {
                return null
            }
            // Resolve swapped transformation axes by checking which representation owns each axis.
            const fromItems = relationshipInfo.sourceRepresentation?.linkedArgs?.[1] ?? []
            const toItems = relationshipInfo.targetRepresentation?.linkedArgs?.[1] ?? []
            if ((!fromItems.includes(origin) || !toItems.includes(target)) && fromItems.includes(target) && toItems.includes(origin)) {
                const original = origin
                origin = target
                target = original
            }
        }
        const sourcePlacement = StepPlacements.resolveAxisPlacement(origin, entities)
        const targetPlacement = StepPlacements.resolveAxisPlacement(target, entities)
        const placementComposition = StepPlacements.#resolveInstancePlacementComposition(sourcePlacement, targetPlacement, relationshipInfo, context)
        const delta = placementComposition.delta

        return {
            id: itemDefinedTransformation.id,
            sourcePlacement,
            targetPlacement,
            sourceLengthUnit: relationshipInfo?.sourceLengthUnit ?? null,
            targetLengthUnit: relationshipInfo?.targetLengthUnit ?? relationshipInfo?.sourceLengthUnit ?? null,
            compositionDirection: placementComposition.direction,
            translation: delta.translation,
            rotation: delta.rotation,
            matrix: delta.matrix
        }
    }

    /**
     * Resolves an `AXIS2_PLACEMENT_3D` into an orthonormal placement frame.
     *
     * @param {object|null} entity Axis placement entity.
     * @param {Map<number, object>} entities Linked entity map.
     * @returns {object} Placement frame.
     * @internal
     */
    static resolveAxisPlacement(entity, entities) {
        if (!entity || entity.name !== 'AXIS2_PLACEMENT_3D') {
            return StepPlacements.#identityAxisPlacement()
        }

        const originPoint = StepValues.resolveValue(entity.linkedArgs?.[1] ?? entity.args?.[1], entities)
        const zDirection = StepValues.resolveValue(entity.linkedArgs?.[2] ?? entity.args?.[2], entities)
        const xDirection = StepValues.resolveValue(entity.linkedArgs?.[3] ?? entity.args?.[3], entities)

        const origin = PlacementFrames.pointValue(originPoint)
        // Normalize the STEP ratios when reading the direction and again when building the frame.
        // Both passes affect the low bits of the resulting placement.
        const zAxis = StepPlacements.#normalizeDirection(StepPlacements.#normalizeDirection(PlacementFrames.directionValue(zDirection, [0, 0, 1])))
        const xReference = StepPlacements.#normalizeDirection(StepPlacements.#normalizeDirection(PlacementFrames.directionValue(xDirection, [1, 0, 0])))
        let xAxis = StepPlacements.#normalizeDirection(StepPlacements.#crossCross3(zAxis, xReference, zAxis))
        let yAxis = StepPlacements.#normalizeDirection(Vector3.cross(zAxis, xAxis))
        if (PlacementFrames.isZeroVector3(yAxis)) {
            xAxis = Vector3.normalize(Vector3.cross([0, 1, 0], zAxis))
            yAxis = StepPlacements.#normalizeDirection(Vector3.cross(zAxis, xAxis))
        }

        // Rebuild a right-handed frame from the stored Z and X axes. This second normalization
        // affects rounding when the placement is applied to sampled points.
        xAxis = StepPlacements.#normalizeDirection(StepPlacements.#crossCross3(zAxis, xAxis, zAxis))
        yAxis = StepPlacements.#normalizeDirection(Vector3.cross(zAxis, xAxis))
        const rotation = [
            [xAxis[0], yAxis[0], zAxis[0]],
            [xAxis[1], yAxis[1], zAxis[1]],
            [xAxis[2], yAxis[2], zAxis[2]]
        ]

        return {
            id: entity.id,
            origin,
            xAxis,
            yAxis,
            zAxis,
            rotation,
            matrix: PlacementFrames.matrix4FromFrame(origin, rotation)
        }
    }

    /**
     * Creates an identity axis placement.
     *
     * @returns {object} Identity placement frame.
     * @private
     */
    static #identityAxisPlacement() {
        return StepPlacements.resolveAxisPlacement(
            {
                id: null,
                name: 'AXIS2_PLACEMENT_3D',
                args: ['', { type: 'entity_ref', id: null }, { type: 'entity_ref', id: null }, { type: 'entity_ref', id: null }]
            },
            new Map()
        )
    }

    /**
     * Creates an identity placement transform.
     *
     * @returns {object} Identity transform.
     * @internal
     */
    static identityPlacementTransform() {
        const frame = {
            id: null,
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            rotation: [
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1]
            ],
            matrix: PlacementFrames.matrix4FromFrame(
                [0, 0, 0],
                [
                    [1, 0, 0],
                    [0, 1, 0],
                    [0, 0, 1]
                ]
            )
        }

        return {
            id: null,
            sourcePlacement: frame,
            targetPlacement: frame,
            translation: [0, 0, 0],
            rotation: frame.rotation,
            matrix: frame.matrix
        }
    }

    /**
     * Resolves the child-to-parent transform direction for one representation relationship.
     *
     * AP203 files can list a child representation or its parent context first.
     * Use the product representation IDs to determine the child-to-parent transform.
     *
     * @param {object} sourcePlacement Placement attached to the relationship source side.
     * @param {object} targetPlacement Placement attached to the relationship target side.
     * @param {object|null} relationshipInfo Relationship metadata.
     * @param {{parentRepresentation?: object|null, childRepresentation?: object|null}} context Product representation context.
     * @returns {{direction: 'source_to_target'|'target_to_source', delta: {rotation: number[][], translation: number[], matrix: number[][]}}} Child-to-parent placement transform.
     * @private
     */
    static #resolveInstancePlacementComposition(sourcePlacement, targetPlacement, relationshipInfo, context) {
        const sourceRepresentationId = relationshipInfo?.sourceRepresentation?.id ?? null
        const targetRepresentationId = relationshipInfo?.targetRepresentation?.id ?? null
        const parentRepresentationId = context?.parentRepresentation?.id ?? null
        const childRepresentationId = context?.childRepresentation?.id ?? null

        const inverse = context.reversed ?? (
            sourceRepresentationId === parentRepresentationId &&
            targetRepresentationId === childRepresentationId &&
            !StepPlacements.#isIdentityAxisPlacement(sourcePlacement) &&
            StepPlacements.#isIdentityAxisPlacement(targetPlacement)
        )
        if (inverse) {
            return {
                direction: 'target_to_source',
                delta: PlacementFrames.composePlacementTransform(targetPlacement, sourcePlacement)
            }
        }

        return {
            direction: 'source_to_target',
            delta: PlacementFrames.composePlacementTransform(sourcePlacement, targetPlacement)
        }
    }

    /**
     * Reports whether an axis placement is the default identity frame.
     *
     * @param {object|null} placement Axis placement descriptor.
     * @returns {boolean} `true` when the placement has no effective transform.
     * @private
     */
    static #isIdentityAxisPlacement(placement) {
        const origin = placement?.origin ?? [0, 0, 0]
        const rotation = placement?.rotation ?? [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1]
        ]
        return (
            origin.every((value) => Math.abs(value) <= 1e-9) &&
            Math.abs((rotation[0]?.[0] ?? 0) - 1) <= 1e-9 &&
            Math.abs(rotation[0]?.[1] ?? 0) <= 1e-9 &&
            Math.abs(rotation[0]?.[2] ?? 0) <= 1e-9 &&
            Math.abs(rotation[1]?.[0] ?? 0) <= 1e-9 &&
            Math.abs((rotation[1]?.[1] ?? 0) - 1) <= 1e-9 &&
            Math.abs(rotation[1]?.[2] ?? 0) <= 1e-9 &&
            Math.abs(rotation[2]?.[0] ?? 0) <= 1e-9 &&
            Math.abs(rotation[2]?.[1] ?? 0) <= 1e-9 &&
            Math.abs((rotation[2]?.[2] ?? 0) - 1) <= 1e-9
        )
    }

    /**
     * Converts one placement direction into a unit vector.
     *
     * @param {number[]} vector Source direction vector.
     * @returns {number[]} Unit-length direction or zero vector.
     * @private
     */
    static #normalizeDirection(vector) {
        const squareLength = vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]
        if (squareLength === 0) {
            return [0, 0, 0]
        }
        if (squareLength === 1) {
            return vector.slice(0, 3)
        }

        const length = Math.sqrt(squareLength)
        return [vector[0] / length, vector[1] / length, vector[2] / length]
    }

    /**
     * Computes vector triple product, `this x (first x second)`.
     *
     * @param {number[]} vector Base vector.
     * @param {number[]} first First cross operand.
     * @param {number[]} second Second cross operand.
     * @returns {number[]} Cross-cross product.
     * @private
     */
    static #crossCross3(vector, first, second) {
        const crossX = first[1] * second[2] - first[2] * second[1]
        const crossY = first[2] * second[0] - first[0] * second[2]
        const crossZ = first[0] * second[1] - first[1] * second[0]
        return [vector[1] * crossZ - vector[2] * crossY, vector[2] * crossX - vector[0] * crossZ, vector[0] * crossY - vector[1] * crossX]
    }
}
