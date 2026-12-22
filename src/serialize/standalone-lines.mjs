import { MeshGroupWriter } from '../mesh/serialization/group.mjs'
import { StandaloneCurveSampling } from '../mesh/sampler/standalone-curve-sampler.mjs'
import { AffineTransform } from '../brep/placement/transforms.mjs'
import { StepPlacements } from '../assembly/semantic-builder/placements.mjs'
import { MeshPlacement } from '../mesh/placement/placement-utils.mjs'
import { StepUnits } from '../assembly/semantic-builder/units.mjs'
import { collectRepresentationItems } from '../brep/topology/representation-items.mjs'
import { LengthUnitUtils } from '../mesh/settings/length-unit-utils.mjs'
import { indexShapeRepresentationLinks } from '../assembly/shape-representation-links.mjs'

/** Collects standalone line geometry in the result hierarchy. */
export class StandaloneLineWriter {
    /**
     * Samples curves explicitly included in STEP geometric sets or wireframe models and places each shared part occurrence.
     * A geometric set can contain edges or wires that belong to no face.
     * Export these as line primitives alongside the triangle meshes.
     * @param {object} step Linked STEP document.
     * @param {object} document Semantic product and occurrence hierarchy.
     * @param {object} parameters Normalized meshing parameters and output unit.
     * @param {Map<number, object[]>} [meshLookup] Transferred surfaces and the representations that own them.
     * @returns {object[]} Indexed line segments in final model coordinates and output units.
     */
    static collect(step, document, parameters, meshLookup = new Map()) {
        const transformationAxes = new Set()
        let hasLineOwners = false
        // Map#forEach keeps exchange order without allocating an iterator result per entity.
        step.entities.forEach((entity) => {
            if (StandaloneLineWriter.#canOwnStandaloneLines(entity)) {
                hasLineOwners = true
            } else if (entity.name === 'ITEM_DEFINED_TRANSFORMATION') {
                transformationAxes.add(entity.linkedArgs?.[2])
                transformationAxes.add(entity.linkedArgs?.[3])
            }
        })
        if (!hasLineOwners) {
            return []
        }

        const links = indexShapeRepresentationLinks(step)
        const documentScale = LengthUnitUtils.transferUnitScale(document.units.length, parameters.linearUnit)
        const sampled = new Map()
        const lines = []
        const active = new Set()

        /**
         * Traverses occurrence paths separately so shared definitions may appear at several locations.
         * @param {object} node Input node supplying `reference`, placement.
         * @param {number[][]} parentMatrix Parent matrix used by the operation.
         * @param {boolean} isRoot Whether to root.
         * @returns {void}
         */
        function visit(node, parentMatrix, isRoot) {
            const definition = node.reference ?? node
            if (active.has(definition)) {
                return
            }
            active.add(definition)
            const placement = node.placement?.transform?.matrix
            const matrix = placement ? AffineTransform.multiplyMatrix4(parentMatrix, MeshPlacement.scaleAffineTranslation(placement, documentScale)) : parentMatrix
            const representation = definition.representation
            const transfer = definition.shapeTransferLinks ?? links
            const cacheKey = definition.shapeTransferLinks ?? representation
            if (representation && !sampled.has(cacheKey)) {
                const items = collectRepresentationItems(representation, transfer, new Set(), step)
                sampled.set(cacheKey, StandaloneLineWriter.#sampleRepresentationLines(items, step, document, parameters, transformationAxes))
            }
            const localLines = sampled.get(cacheKey) ?? []
            const shadedOwners = localLines.length ? StandaloneLineWriter.#getSolidRepresentationOwners(definition, meshLookup.get(definition.id) ?? []) : null
            for (const line of localLines) {
                // A child already inherits its placement from the assembly occurrence.
                // Only an independent root needs its standalone representation frame.
                const located = isRoot ? AffineTransform.multiplyMatrix4(matrix, line.frame) : matrix
                const positions = []
                for (const point of line.points) {
                    positions.push(...AffineTransform.point(point, located))
                }
                lines.push({
                    name: line.name,
                    ...(shadedOwners && !shadedOwners.has(line.representationId) ? { auxiliary: true } : {}),
                    attributes: { position: { array: positions } },
                    index: { array: [...line.indices] },
                    ...(line.color ? { color: [...line.color] } : {})
                })
            }
            for (const child of definition.children) {
                visit(child, matrix, false)
            }
            active.delete(definition)
        }
        for (const root of document.roots) {
            visit(root, AffineTransform.identity(), true)
        }
        return lines
    }

    /**
     * A product can link an auxiliary curve representation to its solid. A shaded
     * view uses the directly assigned representations and any related representation
     * that contributes triangles. Preserve independently assigned and mixed-mode
     * geometry, including all wires when the product supplies no solid mesh.
     * @param {object} definition Product definition owning this occurrence.
     * @param {object[]} meshes Meshes transferred for the definition.
     * @returns {Set<number>|null} Owners participating in the solid display, or null for a wire/surface product.
     */
    static #getSolidRepresentationOwners(definition, meshes) {
        const surfaces = meshes.filter((mesh) => mesh.index?.array?.length)
        if (!surfaces.some((mesh) => mesh.sourceShapeKind === 'solid')) {
            return null
        }
        const owners = new Set(definition.shapeDefinitionRepresentations.map((representation) => representation.id))
        owners.add(definition.representation.id)
        for (const mesh of surfaces) {
            owners.add(mesh.sourceRepresentationId)
        }
        return owners
    }

    /**
     * Resolves curve ownership only through the set membership aggregate. Traversing arbitrary
     * references here would publish supporting geometry of faces, including untrimmed basis curves.
     * @param {object[]} items Representation items and the ids of their owning representations.
     * @param {object} step Linked STEP document.
     * @param {object} document Semantic styles and fallback units.
     * @param {object} parameters Normalized meshing parameters.
     * @param {Set<object>} transformationAxes Axis placements used to position occurrences.
     * @returns {object[]} Local line geometry reusable for each occurrence.
     */
    static #sampleRepresentationLines(items, step, document, parameters, transformationAxes) {
        const result = []
        const seenByOwner = new Map()
        for (const { item, representationId } of items) {
            if (!StandaloneLineWriter.#canOwnStandaloneLines(item) || !Array.isArray(item.linkedArgs?.[1])) {
                continue
            }
            const owner = step.entities.get(representationId)
            const lengthUnit = StepUnits.resolveRepresentationLength(owner, step.entities) ?? document.units.length
            const scale = LengthUnitUtils.transferUnitScale(lengthUnit, parameters.linearUnit)
            const settings = {
                ...parameters,
                lengthUnitScale: scale,
                angleUnitScale: StepUnits.resolveRepresentationPlaneAngleScale(owner, step.entities),
                linearDeflection:
                    parameters.linearDeflectionType === 'absolute_value' ? parameters.linearDeflection / scale : parameters.linearDeflection
            }
            const frame = StandaloneLineWriter.#resolveStandaloneFrame(owner, scale, transformationAxes)
            const setColor = document.styles.get(item.id)?.color ?? document.styles.get(representationId)?.color
            const seen = seenByOwner.get(owner) ?? new Set()
            seenByOwner.set(owner, seen)
            for (const { curve, occurrence, container } of StandaloneLineWriter.#standaloneMembers(item)) {
                if (seen.has(curve)) {
                    continue
                }
                seen.add(curve)
                const points = []
                const indices = []
                const chains = item.name === 'EDGE_BASED_WIREFRAME_MODEL'
                    ? StandaloneCurveSampling.sampleEdge(curve, occurrence.name !== 'ORIENTED_EDGE' || occurrence.linkedArgs[4] !== '.F.', settings)
                    : StandaloneCurveSampling.sampleCurve(curve, settings)
                for (const chain of chains) {
                    if (chain.length < 2) {
                        continue
                    }
                    const first = points.length
                    for (const point of chain) {
                        points.push(point.map((value) => value * scale))
                    }
                    for (let i = first + 1; i < points.length; i++) {
                        indices.push(i - 1, i)
                    }
                }
                if (!indices.length) {
                    continue
                }
                const label =
                    curve.type === 'complex_entity'
                        ? curve.linkedArgs?.find((part) => part.name === 'REPRESENTATION_ITEM')?.linkedArgs?.[0]
                        : curve.linkedArgs?.[0]
                result.push({
                    name: typeof label === 'string' ? label : '',
                    representationId,
                    points,
                    indices,
                    frame,
                    color: MeshGroupWriter.toLinearColor(
                        document.styles.get(occurrence.id)?.color ?? document.styles.get(curve.id)?.color ??
                        document.styles.get(container.id)?.color ?? setColor
                    )
                })
            }
        }
        return result
    }

    /**
     * Identifies representation items that transfer independent finite wires or edges.
     * @param {object} entity Input entity supplying name.
     * @returns {boolean} Whether the input meets the own standalone lines condition.
     */
    static #canOwnStandaloneLines(entity) {
        return entity?.name === 'GEOMETRIC_SET' || entity?.name === 'GEOMETRIC_CURVE_SET' || entity?.name === 'EDGE_BASED_WIREFRAME_MODEL'
    }

    /**
     * Yields explicitly owned members. A connected edge set owns topological edges, each
     * with its own vertex limits, even when several edges reuse one supporting curve.
     * @param {object} item Geometric set or edge-based wireframe model.
     * @yields {{curve: object, occurrence: object, container: object}} Geometric member or topological edge and its styled owners.
     */
    static *#standaloneMembers(item) {
        if (item.name !== 'EDGE_BASED_WIREFRAME_MODEL') {
            for (const curve of item.linkedArgs[1]) {
                if (curve) {
                    yield { curve, occurrence: curve, container: item }
                }
            }
            return
        }
        for (const container of item.linkedArgs[1]) {
            if (container?.name !== 'CONNECTED_EDGE_SET' || !Array.isArray(container.linkedArgs?.[1])) {
                continue
            }
            for (const occurrence of container.linkedArgs[1]) {
                const curve = occurrence?.name === 'ORIENTED_EDGE' ? occurrence.linkedArgs?.[3] : occurrence
                if (curve?.name === 'EDGE_CURVE') {
                    yield { curve, occurrence, container }
                }
            }
        }
    }

    /**
     * Selects the root representation frame. Exclude frames used by an item-defined transformation
     * because the assembly already applies them. The last remaining nonidentity frame places this
     * shape in the representation's length unit.
     * @param {object} representation Owning STEP representation.
     * @param {number} scale Output units per representation unit.
     * @param {Set<object>} transformationAxes Frames already used by assembly transformations.
     * @returns {number[][]} Local-to-product matrix in output units.
     */
    static #resolveStandaloneFrame(representation, scale, transformationAxes) {
        let matrix = AffineTransform.identity()
        if (representation.directShapeTransfer) {
            return matrix
        }
        for (const item of representation.linkedArgs[1]) {
            if (item?.name !== 'AXIS2_PLACEMENT_3D' || transformationAxes.has(item)) {
                continue
            }
            const frame = MeshPlacement.scaleAffineTranslation(StepPlacements.resolveAxisPlacement(item, null).matrix, scale)
            if (!MeshPlacement.isIdentity(frame)) {
                matrix = frame
            }
        }
        return matrix
    }
}
