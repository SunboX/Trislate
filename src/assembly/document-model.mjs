/**
 * Container for the semantic STEP assembly view used by the compatibility writer.
 */
export class SemanticDocument {
    /** Creates an empty semantic document with default millimeter units. */
    constructor() {
        this.units = {
            length: {
                name: 'millimeter',
                scale: 1
            },
            angle: {
                name: 'radian',
                scale: 1
            }
        }
        this.roots = []
        this.products = new Map()
        this.styles = new Map()
        this.colors = new Map()
        this.nodes = new Map()
    }
}

/** Represents one logical STEP product definition. */
export class SemanticProduct {
    /**
     * Builds a semantic product record.
     *
     * @param {object} [options={}] Product metadata.
     */
    constructor(options = {}) {
        this.id = options.id ?? null
        this.name = options.name ?? ''
        this.description = options.description ?? ''
        this.entity = options.entity ?? null
        this.definition = options.definition ?? null
        this.definitionShape = options.definitionShape ?? null
        this.representation = options.representation ?? null
        this.shapeDefinitionRepresentations = options.shapeDefinitionRepresentations ?? []
        this.parentIds = new Set(options.parentIds ?? [])
        this.childIds = new Set(options.childIds ?? [])
        this.node = options.node ?? null
    }
}

/** Associates a semantic target with a resolved display style. */
export class SemanticStyle {
    /**
     * Builds a semantic style record.
     *
     * @param {object} [options={}] Style metadata.
     */
    constructor(options = {}) {
        this.id = options.id ?? null
        this.targetId = options.targetId ?? null
        this.name = options.name ?? ''
        this.color = options.color ?? null
        this.source = options.source ?? null
        this.rootOrder = options.rootOrder ?? null
        this.leafOrder = options.leafOrder ?? null
    }
}

/** Stores an sRGB color as extracted from STEP presentation entities. */
export class SemanticColor {
    /**
     * Builds a semantic color record.
     *
     * @param {object} [options={}] Color metadata.
     */
    constructor(options = {}) {
        this.id = options.id ?? null
        this.name = options.name ?? ''
        this.red = options.red ?? 0
        this.green = options.green ?? 0
        this.blue = options.blue ?? 0
        this.source = options.source ?? null
    }
}

/** Represents an assembly, part, or instance node in the semantic hierarchy. */
export class SemanticNode {
    /**
     * Builds a semantic hierarchy node.
     *
     * @param {object} [options={}] Node metadata.
     */
    constructor(options = {}) {
        this.id = options.id ?? null
        this.entityId = options.entityId ?? this.id
        this.name = options.name ?? ''
        this.kind = options.kind ?? 'part'
        this.productId = options.productId ?? null
        this.instanceName = options.instanceName ?? ''
        this.placement = options.placement ?? null
        this.representation = options.representation ?? null
        this.shapeDefinitionRepresentations = options.shapeDefinitionRepresentations ?? []
        this.representationLinks = Array.isArray(options.representationLinks) ? options.representationLinks : []
        this.reference = options.reference ?? null
        this.style = options.style ?? null
        this.color = options.color ?? null
        this.children = Array.isArray(options.children) ? options.children : []
    }
}

/**
 * Creates a fresh semantic document.
 *
 * @returns {SemanticDocument} Empty semantic document.
 */
export function createSemanticDocument() {
    return new SemanticDocument()
}
