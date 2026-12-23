import { BsplineCurveConstruction, CircleConstruction } from '../brep/curves/curve-transfer.mjs'
import { StepUnits } from './semantic-builder/units.mjs'
import { LengthUnitUtils } from '../mesh/settings/length-unit-utils.mjs'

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

const GEOMETRIC_TOLERANCE_TYPES = new Set([
    'GEOMETRIC_TOLERANCE', 'ANGULARITY_TOLERANCE', 'CIRCULAR_RUNOUT_TOLERANCE', 'COAXIALITY_TOLERANCE',
    'CONCENTRICITY_TOLERANCE', 'CYLINDRICITY_TOLERANCE', 'FLATNESS_TOLERANCE', 'LINE_PROFILE_TOLERANCE',
    'PARALLELISM_TOLERANCE', 'PERPENDICULARITY_TOLERANCE', 'POSITION_TOLERANCE', 'ROUNDNESS_TOLERANCE',
    'STRAIGHTNESS_TOLERANCE', 'SURFACE_PROFILE_TOLERANCE', 'SYMMETRY_TOLERANCE', 'TOTAL_RUNOUT_TOLERANCE'
])

/**
 * Records the identities of transferred shapes, including validation properties reached through SHAPE_ASPECT.
 * An aspect may reuse items already present in the product compound. Keep its representation in the shape
 * map even when those items are omitted. Assembly detection uses this map to distinguish a product hierarchy
 * from an unlabelled group of shapes.
 * @param {import('../step/types.mjs').StepDocument} stepDocument Linked STEP entities whose transferred bindings are updated.
 * @param {Set<import('../step/types.mjs').StepEntity>} [directRepresentations=new Set()] NAUO fallback representations.
 * @param {string} [linearUnit] Working unit selected before geometry transfer, defaulting to millimetres.
 * @param {import('./types.mjs').ShapeRecords} [records] Ordered SDRs and links from this transfer. Omit to scan the entire exchange.
 * @returns {boolean} Whether an active geometric item raised a construction failure.
 */
export function retainRepresentationShapeBindings(stepDocument, directRepresentations = new Set(), linearUnit, records) {
    const entities = stepDocument.entities
    const links = records?.links ?? indexShapeRepresentationLinks(stepDocument)
    const definitions = records?.definitions ?? entities
    const geometricAspects = new Set()
    let hasConstructionFailure = false
    // Neither pass changes the entity map, so visiting it live matches iterating a snapshot of its values.
    // Map#forEach keeps exchange order without allocating an iterator result per entity.
    entities.forEach((entity) => {
        hasConstructionFailure ||= mayFailConstruction(entity)
        if (!GEOMETRIC_TOLERANCE_TYPES.has(entity.name) && !entity.parts?.some((part) => GEOMETRIC_TOLERANCE_TYPES.has(part.name))) {
            return
        }
        for (const value of entity.linkedArgs ?? []) {
            if (value?.name === 'SHAPE_ASPECT') {
                geometricAspects.add(value.id)
            }
        }
    })
    const active = new Map()
    const pending = []
    definitions.forEach((entity) => {
        if (entity.name !== 'SHAPE_DEFINITION_REPRESENTATION') {
            return
        }
        const args = entity.linkedArgs ?? []
        const definition = args[0]
        const representation = args[1]
        if (definition?.name === 'PRODUCT_DEFINITION_SHAPE') {
            pending.push(representation)
        } else if (definition?.name === 'PROPERTY_DEFINITION') {
            const aspect = definition.linkedArgs?.[2]
            if (aspect?.name === 'SHAPE_ASPECT' && !geometricAspects.has(aspect.id) && aspect.linkedArgs?.[2]?.name === 'PRODUCT_DEFINITION_SHAPE') {
                pending.push(representation)
            }
        }
    })
    for (let index = 0; index < pending.length; index += 1) {
        const representation = pending[index]
        if (!representation || active.has(representation.id)) {
            continue
        }
        active.set(representation.id, representation)
        pending.push(...(links.get(representation.id) ?? []))
        for (const item of representationItems(representation)) {
            if (item?.name === 'MAPPED_ITEM') {
                pending.push(item.linkedArgs?.[1]?.linkedArgs?.[1])
            }
        }
    }
    for (const representation of directRepresentations) {
        if (representation.name?.endsWith('SHAPE_REPRESENTATION') || representation.name === 'SHAPE_REPRESENTATION_WITH_PARAMETERS' ||
            representation.parts?.some((part) => part.name === 'SHAPE_REPRESENTATION')) {
            active.set(representation.id, representation)
        }
    }
    const bindings = new Map()
    let rejectedShapeItems = false
    for (const representation of active.values()) {
        const items = representationItems(representation)
        let transferredItems = items
        if (hasConstructionFailure) {
            const lengthUnit = StepUnits.resolveRepresentationLength(representation, stepDocument.entities)
            const scale = LengthUnitUtils.transferUnitScale(lengthUnit, linearUnit)
            const planeAngleUnitScale = StepUnits.resolveRepresentationPlaneAngleScale(representation, stepDocument.entities)
            const rejected = items.filter((item) => CircleConstruction.hasShapeItemConstructionFailure(item, scale, planeAngleUnitScale))
            if (rejected.length) {
                rejectedShapeItems = true
                representation.rejectedTransferItems = new Set(rejected)
                transferredItems = items.filter((item) => !representation.rejectedTransferItems.has(item))
            } else {
                delete representation.rejectedTransferItems
            }
        } else if (representation.rejectedTransferItems) {
            delete representation.rejectedTransferItems
        }
        const children = transferredItems.map(itemShape).filter(Boolean)
        const unique = [...new Map(children.map((child) => [child.key, child])).values()]
        // A representation containing only coordinate frames or other non-shape items remains unbound.
        if (unique.length === 0) {
            continue
        }
        const shape = unique.length === 1 ? unique[0] : { key: `representation:${representation.id}`, type: 'COMPOUND', children: unique }
        bindings.set(representation.id, shape)
    }
    const transferred = new Set([...bindings.values()].map((shape) => shape.key))
    for (const representation of active.values()) {
        const shape = bindings.get(representation.id)
        representation.shapeBinding = shape ? retainShapeTree(shape, transferred) : null
    }
    return rejectedShapeItems
}

/**
 * Finds the entities whose transfer can throw, so that an ordinary exchange skips the walk through all its shells.
 * @param {object} entity Linked STEP entity.
 * @returns {boolean} Whether the entity is a negative circle, a spline without a valid construction, a faceted solid without a
 *     closed shell, or an edge without both vertices.
 */
function mayFailConstruction(entity) {
    switch (entity.name) {
        case 'CIRCLE':
            return typeof entity.linkedArgs?.[2] === 'number' && entity.linkedArgs[2] < 0
        case 'FACETED_BREP':
            return CircleConstruction.hasShapeItemConstructionFailure(entity, 1)
        case 'EDGE_CURVE':
            return CircleConstruction.hasUntransferredVertex(entity)
        case 'B_SPLINE_CURVE_WITH_KNOTS':
        case 'BEZIER_CURVE':
        case 'UNIFORM_CURVE':
        case 'QUASI_UNIFORM_CURVE':
            return BsplineCurveConstruction.constructionError(entity) === 'failure'
        default:
            return entity.type === 'complex_entity' && BsplineCurveConstruction.constructionError(entity) === 'failure'
    }
}

/**
 * Reads inherited Representation.Items from simple or complex STEP instances.
 * @param {object} representation Input representation supplying `linkedArgs`.
 * @returns {unknown} Value produced by the current operation.
 */
function representationItems(representation) {
    // Treat a complex entity containing DEFINITIONAL_REPRESENTATION as a definition.
    // Its SHAPE_REPRESENTATION component does not supply a separate set of shape items.
    if (representation?.type === 'complex_entity' && representation.linkedArgs?.some((part) => part.name === 'DEFINITIONAL_REPRESENTATION')) {
        return []
    }
    const attributes = representation?.type === 'complex_entity'
        ? representation.linkedArgs?.find((part) => part.name === 'REPRESENTATION')?.linkedArgs
        : representation?.linkedArgs
    return Array.isArray(attributes?.[1]) ? attributes[1] : []
}

/**
 * Resolves the shape identity of a directly transferred representation, including single-shell aliases.
 * @param {object} item Representation item.
 * @returns {object|null} Transferred shape or unsupported non-geometric item.
 */
function itemShape(item) {
    if (!item) {
        return null
    }
    if (item.name === 'ORIENTED_FACE') {
        return item.expandedOrientedFace ? { key: `item:${item.id}`, sourceId: item.id, type: 'FACE', children: [] } : null
    }
    if (item.name === 'SHELL_BASED_SURFACE_MODEL') {
        const shells = (item.linkedArgs?.[1] ?? []).map(itemShape).filter(Boolean)
        return shells.length === 1 ? shells[0] : { key: `item:${item.id}`, type: 'COMPOUND', children: shells }
    }
    const type = ['MANIFOLD_SOLID_BREP', 'FACETED_BREP', 'BREP_WITH_VOIDS'].includes(item.name)
        ? 'SOLID'
        : ['OPEN_SHELL', 'CLOSED_SHELL', 'CONNECTED_FACE_SET'].includes(item.name)
          ? 'SHELL'
          : ['GEOMETRIC_SET', 'GEOMETRIC_CURVE_SET', 'SHELL_BASED_WIREFRAME_MODEL', 'EDGE_BASED_WIREFRAME_MODEL'].includes(item.name)
            ? 'COMPOUND'
            : ['ADVANCED_FACE', 'FACE_SURFACE'].includes(item.name) ? 'FACE' : null
    return type ? { key: `item:${item.id}`, sourceId: item.id, type, children: [] } : null
}

/**
 * Tests recursively for an assembly without changing the identity of its topological shapes.
 * @param {object} shape Input shape supplying `children`.
 * @param {Set<unknown>} transferred Transferred used by the operation.
 * @returns {object} Value.
 */
function retainShapeTree(shape, transferred) {
    return {
        ...shape,
        children: shape.children.map((child) => retainShapeTree(child, transferred)),
        assembly: shape.type === 'COMPOUND' && shape.children.some((child) => transferred.has(child.key))
    }
}
