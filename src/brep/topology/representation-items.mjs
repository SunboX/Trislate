/**
 * Recursively collects all items reachable from a representation through relationship links.
 *
 * @param {object|null} representation Source representation.
 * @param {Map<number, object[]>} representationLinks Linked representations by source id.
 * @param {Set<number>} [visited] Cycle guard.
 * @param {null} [stepDocument=null] Input STEP document supplying `entities`.
 * @returns {{item: object, representationId: number}[]} Representation items and their transfer owner.
 * @private
 */
export function collectRepresentationItems(representation, representationLinks, visited = new Set(), stepDocument = null) {
    if (!representation || visited.has(representation.id)) {
        return []
    }

    visited.add(representation.id)
    const items = []
    for (const item of representation.linkedArgs?.[1] ?? []) {
        if (representation.rejectedTransferItems?.has(item)) {
            continue
        }
        items.push({ item, representationId: representation.id })
        if (item?.name === 'MAPPED_ITEM') {
            const target = item.linkedArgs?.[2]
            const knownTypes = [
                'AXIS2_PLACEMENT_3D',
                'CARTESIAN_TRANSFORMATION_OPERATOR_3D',
                'CARTESIAN_TRANSFORMATION_OPERATOR_3DNON_UNIFORM'
            ]
            const recognized = knownTypes.includes(target?.name) || target?.parts?.some((part) => knownTypes.includes(part.name))
            const mapped = item.linkedArgs?.[1]?.linkedArgs?.[1]
            // Transfer of a STEP mapped item keeps the mapped shape and ignores
            // an unrecognized location. Owned parts use semantic child nodes;
            // an unowned mapped representation must remain in this shape transfer.
            if (
                !recognized &&
                mapped &&
                ![...(stepDocument?.entities?.values() ?? [])].some(
                    (entity) => entity.name === 'SHAPE_DEFINITION_REPRESENTATION' && entity.linkedArgs?.[1] === mapped
                )
            ) {
                items.push(...collectRepresentationItems(mapped, representationLinks, visited, stepDocument))
            }
        }
    }
    if (representation.directShapeTransfer) {
        return items
    }
    for (const relatedRepresentation of representationLinks.get(representation.id) ?? []) {
        items.push(...collectRepresentationItems(relatedRepresentation, representationLinks, visited, stepDocument))
    }
    return items
}

/**
 * Identifies direct mesh owners for representation placement and assembly result labels.
 * @param {object|null} item Linked representation item.
 * @returns {boolean} Whether the representation item can own renderable face geometry.
 */
export function isDirectRenderableRepresentationItem(item) {
    return (
        item?.name === 'MANIFOLD_SOLID_BREP' ||
        item?.name === 'FACETED_BREP' ||
        item?.name === 'SHELL_BASED_SURFACE_MODEL' ||
        item?.name === 'OPEN_SHELL' ||
        item?.name === 'CLOSED_SHELL' ||
        item?.name === 'CONNECTED_FACE_SET' ||
        item?.name === 'ADVANCED_FACE' ||
        item?.expandedOrientedFace != null ||
        item?.name === 'GEOMETRIC_SET' ||
        item?.name === 'CURVE_BOUNDED_SURFACE'
    )
}
