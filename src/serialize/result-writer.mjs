import { PlacementTransform } from '../brep/placement/placement-transform.mjs'
import { AffineTransform } from '../brep/placement/transforms.mjs'
import { StepPlacements } from '../assembly/semantic-builder/placements.mjs'
import { MeshPlacement } from '../mesh/placement/placement-utils.mjs'
import { isDirectRenderableRepresentationItem } from '../brep/topology/representation-items.mjs'
import { enumerateUnlabelledCompoundMeshes } from './unlabelled-compound-meshes.mjs'
import { cloneMeshesWithTransform } from './mesh-transforms.mjs'

/** Emits the complete public import hierarchy and mesh payload. */
export class ImportResultWriter {
    /**
     * Serializes the semantic STEP document into the public result contract.
     *
     * @param {?object} semanticDocument Semantic root produced by the assembly builder.
     * @param {Map<number, object[]>} [meshLookup=new Map()] Meshes keyed by semantic node id.
     * @param {{positionScale?: number, voidFreeShapeIds?: Set<number>|null, openShellEntities?: Map<number, object>}} [options={}] Output conversion,
     * free-shape meshing results, and the linked entities when source open-shell flags were requested.
     * @returns {{success: boolean, root: object, meshes: object[]}} Public import result.
     */
    static write(semanticDocument, meshLookup = new Map(), options = {}) {
        const state = {
            meshes: [],
            openShellEntities: options.openShellEntities
        }
        const roots = semanticDocument?.roots ?? []
        const transferredRoots = options.voidFreeShapeIds?.size ? roots.filter((root) => !options.voidFreeShapeIds.has(root.id)) : roots

        return {
            success: true,
            root: {
                name: '',
                meshes: [],
                children: ImportResultWriter.#serializeNodes(transferredRoots, state, meshLookup, AffineTransform.identity(), options)
            },
            meshes: state.meshes
        }
    }

    /**
     * Serializes a list of semantic nodes.
     *
     * @private
     * @param {object[]} nodes Semantic nodes to serialize.
     * @param {{meshes: object[]}} state Shared serialization state.
     * @param {Map<number, object[]>} meshLookup Meshes keyed by semantic node id.
     * @param {number[][]} parentMatrix Transform inherited from ancestor occurrences.
     * @param {{positionScale?: number}} options Output-unit conversion options.
     * @param {{ matrix: number[][], form: number }} [parentTransform] Parent transform used by the operation.
     * @returns {object[]} Serialized hierarchy nodes.
     */
    static #serializeNodes(nodes, state, meshLookup, parentMatrix, options, parentTransform = { matrix: AffineTransform.identity(), form: 0 }) {
        return (nodes ?? []).map((node) => ImportResultWriter.#serializeNode(node, state, meshLookup, parentMatrix, options, parentTransform)).filter((node) => node !== null)
    }

    /**
     * Serializes one semantic node and appends any renderable meshes in preorder.
     *
     * @private
     * @param {?object} node Semantic node to serialize.
     * @param {{meshes: object[]}} state Shared serialization state.
     * @param {Map<number, object[]>} meshLookup Meshes keyed by semantic node id.
     * @param {number[][]} parentMatrix Transform inherited from ancestor occurrences.
     * @param {{positionScale?: number}} options Output-unit conversion options.
     * @param {{ matrix: number[][], form: number }} parentTransform Parent transform used by the operation.
     * @returns {?object} Serialized hierarchy node.
     */
    static #serializeNode(node, state, meshLookup, parentMatrix, options, parentTransform) {
        if (!node) {
            return null
        }
        // A PRODUCT without any transferred representation creates no assembly shape
        // label. PMI specification products still belong in the semantic document,
        // but cannot appear as empty public geometry roots.
        const definition = node.reference ?? node
        if (node.productId != null && !node.representation && !definition.representation && (definition.children?.length ?? 0) === 0) {
            return null
        }
        const localMatrix = node.placement?.transform?.matrix ?? AffineTransform.identity()
        const occurrenceMatrix = AffineTransform.multiplyMatrix4(parentMatrix, localMatrix)
        const occurrenceTransform = PlacementTransform.multiplyPlacementTransforms(
            parentTransform,
            MeshPlacement.buildWorkingTransform(node.placement?.transform, options?.positionScale ?? 1)
        )
        const meshIndices = []
        if (node.unexpandedCompound) {
            const meshes = ImportResultWriter.#flattenReferenceMeshes(node, meshLookup, occurrenceMatrix, options, false, occurrenceTransform)
            ImportResultWriter.#appendMeshesForNode(state, enumerateUnlabelledCompoundMeshes(meshes), meshIndices)
            return { name: node.name, meshes: meshIndices, children: [] }
        }
        let serializedName = node.name ?? ''
        const directShapeOutput =
            node.kind === 'assembly'
                ? { name: serializedName, meshes: [] }
                : ImportResultWriter.#normalizeLocatedShapeOutput(node, ImportResultWriter.#resolveMeshesForNode(node, meshLookup, parentMatrix, occurrenceMatrix, options, parentTransform, occurrenceTransform))
        serializedName = directShapeOutput.name
        const directMeshes = directShapeOutput.meshes
        let transferredMeshes = directMeshes
        const directMeshGroups = ImportResultWriter.#buildDirectMeshChildGroups(node, directMeshes)
        const directMeshChildren = directMeshGroups.length > 0 ? ImportResultWriter.#appendDirectMeshGroups(state, directMeshGroups) : []
        const representationChildIds = new Set(directMeshGroups.map((group) => group.sourceRepresentationId).filter((id) => id != null))
        if (directMeshGroups.length === 0) {
            ImportResultWriter.#appendMeshesForNode(state, directMeshes, meshIndices)
        }
        const children = node.kind === 'instance' ? [] : ImportResultWriter.#serializeNodes(node.children ?? [], state, meshLookup, occurrenceMatrix, options, occurrenceTransform)
        if (node.kind === 'assembly') {
            const assemblyShapeOutput = ImportResultWriter.#normalizeLocatedShapeOutput(
                node,
                ImportResultWriter.#resolveMeshesForNode(node, meshLookup, parentMatrix, occurrenceMatrix, options, parentTransform, occurrenceTransform)
            )
            serializedName = assemblyShapeOutput.name
            const meshes = assemblyShapeOutput.meshes
            transferredMeshes = meshes
            const assemblyMeshGroups = ImportResultWriter.#buildDirectMeshChildGroups(node, meshes)
            if (assemblyMeshGroups.length > 0) {
                for (const group of assemblyMeshGroups) {
                    if (group.sourceRepresentationId != null) {
                        representationChildIds.add(group.sourceRepresentationId)
                    }
                }
                children.push(...ImportResultWriter.#appendDirectMeshGroups(state, assemblyMeshGroups))
                meshIndices.length = 0
            } else {
                ImportResultWriter.#appendMeshesForNode(state, meshes, meshIndices)
            }
        } else if (directMeshChildren.length > 0) {
            children.push(...directMeshChildren)
            meshIndices.length = 0
        }
        ImportResultWriter.#appendEmptyRepresentationChildren(node, children, transferredMeshes, representationChildIds)

        return {
            name: serializedName,
            meshes: meshIndices,
            children
        }
    }

    /**
     * Resolves the labels visible when following a placed shape reference.
     *
     * The occurrence carries the product name. Following its reference reaches the unplaced
     * shape, whose default name comes from its topology. A nonidentity placement can therefore
     * expose SOLID, SHELL or COMPOUND as the displayed label.
     *
     * @private
     * @param {object} node Semantic node that owns the transferred representation.
     * @param {object[]} meshes Direct mesh payloads for the transferred shape.
     * @returns {{name: string, meshes: object[]}} Displayed node name and labelled meshes.
     */
    static #normalizeLocatedShapeOutput(node, meshes) {
        const autoName = ImportResultWriter.#resolveLocatedShapeAutoName(node, meshes)
        if (autoName === null) {
            return {
                name: node?.name ?? '',
                meshes
            }
        }

        return {
            name: autoName,
            meshes:
                autoName === ''
                    ? meshes
                    : (meshes ?? []).map((mesh) => ({
                          ...mesh,
                          name: autoName === 'COMPOUND' ? '' : autoName
                      }))
        }
    }

    /**
     * Resolves the auto-name visible through a non-identity representation placement.
     *
     * @private
     * @param {object} node Semantic node that owns the transferred representation.
     * @param {object[]} meshes Direct mesh payloads for the transferred shape.
     * @returns {string|null} topology label, or `null` when the product label remains visible.
     */
    static #resolveLocatedShapeAutoName(node, meshes) {
        if ((meshes?.length ?? 0) === 0) {
            return null
        }

        if (node?.kind === 'instance') {
            if (!ImportResultWriter.#shouldUseUnlabeledReferenceAutoNames(node)) {
                return null
            }
            if ((node.reference?.children?.length ?? 0) > 0) {
                return ''
            }

            return ImportResultWriter.#resolveRepresentationAutoName(node.reference?.representation, meshes)
        }

        if (!ImportResultWriter.#hasNonIdentityRepresentationPlacement(node?.representation)) {
            return null
        }

        return ImportResultWriter.#resolveRepresentationAutoName(node.representation, meshes)
    }

    /**
     * Reports whether a mapped instance lacks the product definition label that would supply its name.
     *
     * A product name requires a PRODUCT_DEFINITION_SHAPE on the representation relationship.
     * Without that link, the referenced shape retains its default topology name.
     *
     * @private
     * @param {?object} node Semantic occurrence node.
     * @returns {boolean} Whether referenced topology auto-names remain visible.
     */
    static #shouldUseUnlabeledReferenceAutoNames(node) {
        if (node?.kind !== 'instance' || node?.placement?.pdsId != null) {
            return false
        }

        // A mapped AP203 occurrence can still take its name from the representation.
        // Only an unnamed representation leaves the default topology name visible.
        const representationName = node.reference?.representation?.linkedArgs?.[0] ?? node.reference?.representation?.args?.[0]
        return String(representationName ?? '').trim() === ''
    }

    /**
     * Resolves a representation's default name from its topology.
     *
     * @private
     * @param {?object} representation STEP representation entity.
     * @param {object[]} meshes Mesh payloads belonging to the representation.
     * @returns {string|null} Topology label, or `null` when no auto-name applies.
     */
    static #resolveRepresentationAutoName(representation, meshes) {
        const renderableItems = ImportResultWriter.#collectRenderableRepresentationItems(representation)

        if (renderableItems.length === 0) {
            return null
        }
        if ((meshes?.length ?? 0) > 1 || renderableItems.length > 1) {
            return 'COMPOUND'
        }

        switch (renderableItems[0]?.name) {
            case 'MANIFOLD_SOLID_BREP':
            case 'FACETED_BREP':
                return 'SOLID'
            case 'OPEN_SHELL':
            case 'CLOSED_SHELL':
                return 'SHELL'
            case 'ADVANCED_FACE':
            case 'ORIENTED_FACE':
            case 'CURVE_BOUNDED_SURFACE':
                return 'FACE'
            default:
                return meshes.length > 1 ? 'COMPOUND' : null
        }
    }

    /**
     * Reports whether a representation placement requires a reference to the underlying shape.
     *
     * @private
     * @param {?object} representation STEP representation entity.
     * @returns {boolean} `true` when the resolved placement is not the identity transform.
     */
    static #hasNonIdentityRepresentationPlacement(representation) {
        const placement = (representation?.linkedArgs?.[1] ?? []).find((item) => item?.name === 'AXIS2_PLACEMENT_3D')
        if (!placement) {
            return false
        }

        return !ImportResultWriter.#isIdentityTransform(StepPlacements.resolveAxisPlacement(placement, new Map()).matrix)
    }

    /**
     * Tests a resolved 4x4 matrix against the exact identity-location condition.
     *
     * @private
     * @param {number[][]} matrix Resolved placement matrix.
     * @returns {boolean} `true` when the matrix is exactly identity, allowing signed zero.
     */
    static #isIdentityTransform(matrix) {
        if (!Array.isArray(matrix) || matrix.length !== 4) {
            return false
        }

        for (let row = 0; row < 4; row += 1) {
            if (!Array.isArray(matrix[row]) || matrix[row].length !== 4) {
                return false
            }
            for (let column = 0; column < 4; column += 1) {
                const expected = row === column ? 1 : 0
                if (matrix[row][column] !== expected) {
                    return false
                }
            }
        }

        return true
    }

    /**
     * Appends mesh payloads to the serialized mesh list while collecting their indices.
     *
     * @private
     * @param {{meshes: object[]}} state Shared serialization state.
     * @param {object[]} meshes Mesh payloads to append.
     * @param {number[]} meshIndices Output mesh index list.
     * @returns {void}
     */
    static #appendMeshesForNode(state, meshes, meshIndices) {
        // Preserve the preorder mesh numbering used by the public JS interface.
        for (const mesh of meshes) {
            meshIndices.push(state.meshes.length)
            // Transfer ownership is internal bookkeeping, not part of the public mesh contract.
            const { sourceRepresentationId, sourceHasFreeBoundary, sourceHasMeshRootLabel, sourceShapeId, sourceShapeKind, sourceTriangulation, ...serializedMesh } =
                mesh
            if (state.openShellEntities?.get(sourceShapeId)?.name === 'OPEN_SHELL') {
                serializedMesh.openShell = true
            }
            state.meshes.push(serializedMesh)
        }
    }

    /**
     * Builds the child labels used for direct meshes exposed through related representations.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} meshes Direct mesh payloads for the node.
     * @returns {{name: string, meshes: object[]}[]} Child groups, or an empty list when meshes belong directly to the node.
     */
    static #buildDirectMeshChildGroups(node, meshes) {
        if (node.transferredShapeRepresentations && node.kind !== 'instance') {
            const byOwner = new Map()
            for (const mesh of meshes) {
                const group = byOwner.get(mesh.sourceRepresentationId) ?? []
                group.push(mesh)
                byOwner.set(mesh.sourceRepresentationId, group)
            }
            const owners = node.transferredShapeRepresentations.filter((representation) => representation.shapeBinding || byOwner.has(representation.id))
            if (owners.length > 1 || (owners.length && node.kind === 'assembly' && node.children.length)) {
                return owners.map((representation) => {
                    const group = byOwner.get(representation.id) ?? []
                    const name = ImportResultWriter.#resolveRepresentationChildName(representation, group)
                    return { name, meshes: ImportResultWriter.#normalizeDirectChildMeshes(group, name, representation) }
                })
            }
            const binding = owners[0]?.shapeBinding
            return binding?.assembly ? binding.children.map((shape) => ImportResultWriter.#buildShapeChildGroup(shape, meshes)) : []
        }
        if (!ImportResultWriter.#shouldNestDirectMeshesUnderRepresentationChild(node, meshes)) {
            const binding = ImportResultWriter.#resolveRootShapeBinding(node)
            if (node.kind !== 'instance' && binding?.assembly) {
                return binding.children.map((shape) => ImportResultWriter.#buildShapeChildGroup(shape, meshes))
            }
            return []
        }

        const splitGroups = ImportResultWriter.#buildSplitRepresentationMeshGroups(node, meshes)
        if (splitGroups.length > 0) {
            return splitGroups
        }

        const name = ImportResultWriter.#resolveDirectMeshChildName(node, meshes)
        return [
            {
                name,
                meshes: ImportResultWriter.#normalizeDirectChildMeshes(meshes, name)
            }
        ]
    }

    /**
     * Appends direct-mesh child groups and returns their serialized child nodes.
     *
     * @private
     * @param {{meshes: object[]}} state Shared serialization state.
     * @param {{name: string, meshes: object[]}[]} groups Child mesh groups.
     * @returns {object[]} Serialized child nodes.
     */
    static #appendDirectMeshGroups(state, groups) {
        return groups.map((group) => {
            const meshIndices = []
            ImportResultWriter.#appendMeshesForNode(state, group.meshes, meshIndices)
            return {
                name: group.name,
                meshes: meshIndices,
                children: ImportResultWriter.#appendDirectMeshGroups(state, group.children ?? [])
            }
        })
    }

    /**
     * Groups direct meshes by related representation when each renderable representation has a separate child label.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} meshes Direct mesh payloads for the node.
     * @returns {{name: string, meshes: object[]}[]} Split mesh groups, or an empty list when meshes stay grouped.
     */
    static #buildSplitRepresentationMeshGroups(node, meshes) {
        const representations = [node.representation, ...(node.representationLinks ?? [])].filter(Boolean)
        const representationById = new Map(representations.map((representation) => [representation.id, representation]))
        const meshesByRepresentationId = new Map()
        if ((meshes ?? []).every((mesh) => representationById.has(mesh.sourceRepresentationId))) {
            for (const mesh of meshes) {
                const group = meshesByRepresentationId.get(mesh.sourceRepresentationId) ?? []
                group.push(mesh)
                meshesByRepresentationId.set(mesh.sourceRepresentationId, group)
            }

            // Each STEP transfer binder contributes one child shape, regardless of how many
            // mesh buckets the wrapper extracts from its solids, shells, or geometric set.
            return [...representationById.values()].flatMap((representation) => {
                const groupMeshes = meshesByRepresentationId.get(representation.id)
                // Related representation transfer appends every non-null shape binder in
                // relation order, including geometric compounds without triangles.
                if (!groupMeshes && !representation.shapeBinding) {
                    return []
                }
                const name = ImportResultWriter.#resolveRepresentationChildName(representation, groupMeshes ?? [])
                return [
                    {
                        name,
                        meshes: ImportResultWriter.#normalizeDirectChildMeshes(groupMeshes ?? [], name, representation),
                        sourceRepresentationId: representation.id
                    }
                ]
            })
        }

        const renderableRepresentations = (node.representationLinks ?? []).filter((representation) =>
            ImportResultWriter.#isRenderableRepresentation(representation)
        )
        if (renderableRepresentations.length <= 1 || renderableRepresentations.length !== (meshes?.length ?? 0)) {
            return []
        }

        return renderableRepresentations.map((representation, index) => {
            const name = ImportResultWriter.#resolveRepresentationChildName(representation, [meshes[index]])
            return {
                name,
                meshes: ImportResultWriter.#normalizeDirectChildMeshes([meshes[index]], name, representation)
            }
        })
    }

    /**
     * Reports whether a node's direct shape needs its own child label.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} meshes Direct mesh payloads for the node.
     * @returns {boolean} `true` when direct meshes should be moved under a representation child.
     */
    static #shouldNestDirectMeshesUnderRepresentationChild(node, meshes) {
        if ((meshes?.length ?? 0) === 0 || node?.kind === 'instance') {
            return false
        }

        const representationLinks = node.representationLinks ?? []
        if (node.kind === 'assembly') {
            return (node.children?.length ?? 0) > 0
        }

        if (ImportResultWriter.#shouldNestDirectMeshesForRelatedNonRenderableRepresentation(node, meshes)) {
            return true
        }

        return representationLinks.length > 1 && ImportResultWriter.#hasRenderableRelatedRepresentation(representationLinks)
    }

    /**
     * Reports whether direct meshes should be wrapped beside a related non-renderable representation label.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} meshes Direct mesh payloads for the node.
     * @returns {boolean} Whether a compound representation child owns the direct meshes.
     */
    static #shouldNestDirectMeshesForRelatedNonRenderableRepresentation(node, meshes) {
        const representedIds = new Set((meshes ?? []).map((mesh) => mesh.sourceRepresentationId).filter((id) => id != null))
        return (
            // Keep related shapes as assembly children even when only one contributes geometry.
            (meshes?.length ?? 0) > 0 &&
            ImportResultWriter.#isRenderableRepresentation(node?.representation) &&
            (node?.representationLinks ?? []).some((representation) =>
                representedIds.size > 0 ? !representedIds.has(representation.id) : !ImportResultWriter.#isRenderableRepresentation(representation)
            )
        )
    }

    /**
     * Resolves the label for one direct representation child.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} meshes Direct mesh payloads for the node.
     * @returns {string} Child label.
     */
    static #resolveDirectMeshChildName(node, meshes) {
        if ((meshes?.length ?? 0) > 1) {
            return 'COMPOUND'
        }

        const renderableRepresentation = (node.representationLinks ?? []).find((representation) => ImportResultWriter.#isRenderableRepresentation(representation))
        return ImportResultWriter.#resolveRepresentationChildName(renderableRepresentation, meshes) || meshes?.[0]?.name || node.name || ''
    }

    /**
     * Resolves the child label for one related renderable representation.
     *
     * @private
     * @param {?object} renderableRepresentation Related representation.
     * @param {object[]} meshes Mesh payloads owned by the representation.
     * @returns {string} Child label.
     */
    static #resolveRepresentationChildName(renderableRepresentation, meshes) {
        if (renderableRepresentation?.shapeBinding?.assembly) {
            return ''
        }
        if (['COMPOUND', 'SHELL'].includes(renderableRepresentation?.shapeBinding?.type)) {
            return renderableRepresentation.shapeBinding.type
        }
        const renderableItems = ImportResultWriter.#collectRenderableRepresentationItems(renderableRepresentation)
        if (renderableItems.length > 1 || (meshes?.length ?? 0) > 1) {
            return 'COMPOUND'
        }
        if (renderableItems.some((item) => item?.name === 'GEOMETRIC_SET')) {
            return 'COMPOUND'
        }
        if (renderableItems.some((item) => item?.name === 'MANIFOLD_SOLID_BREP' || item?.name === 'FACETED_BREP')) {
            return meshes?.some((mesh) => mesh.sourceHasFreeBoundary) || ImportResultWriter.#hasFreeSolidBoundary(renderableItems[0]) ? 'SHELL' : 'SOLID'
        }
        if (renderableItems.some((item) => ['OPEN_SHELL', 'CLOSED_SHELL', 'CONNECTED_FACE_SET'].includes(item?.name))) {
            return 'SHELL'
        }
        if (renderableItems.some((item) => item?.name === 'SHELL_BASED_SURFACE_MODEL')) {
            return (renderableItems[0].linkedArgs?.[1]?.length ?? 0) === 1 ? 'SHELL' : 'COMPOUND'
        }

        return meshes?.[0]?.name || ''
    }

    /**
     * Clones wrapped direct meshes with the labels used by representation child nodes.
     *
     * @private
     * @param {object[]} meshes Direct mesh payloads.
     * @param {string} childName Child label.
     * @param {object} representation Input representation supplying `shapeBinding`.
     * @returns {object[]} Mesh payloads with the displayed names.
     */
    static #normalizeDirectChildMeshes(meshes, childName, representation) {
        return (meshes ?? []).map((mesh) => ({
            ...mesh,
            name: representation?.shapeBinding?.assembly
                ? mesh.sourceShapeKind === 'solid' && !mesh.sourceHasFreeBoundary
                    ? 'SOLID'
                    : 'SHELL'
                : childName === 'COMPOUND'
                  ? ''
                  : childName || mesh.name
        }))
    }

    /**
     * Builds a labelled child and its descendants for a direct assembly root.
     * @param {object} shape Shape with assembly membership and child records.
     * @param {object[]} meshes Candidate meshes for this shape and its descendants.
     * @returns {{ name: unknown, meshes: unknown[], children: unknown }} Shape child group.
     */
    static #buildShapeChildGroup(shape, meshes) {
        const ids = new Set()
        /**
         * Collects the source topology identities belonging to this transferred shape.
         * @param {object} entry Entry selected from the current index or cache with `sourceId`, `children`.
         * @returns {void}
         */
        const collect = (entry) => {
            if (entry.sourceId != null) {
                ids.add(entry.sourceId)
            }
            for (const child of entry.children) {
                collect(child)
            }
        }
        collect(shape)
        const group = meshes.filter((mesh) => ids.has(mesh.sourceShapeId))
        const name = shape.assembly ? '' : shape.type
        return {
            name,
            meshes: shape.assembly ? [] : ImportResultWriter.#normalizeDirectChildMeshes(group, name),
            children: shape.assembly ? shape.children.map((child) => ImportResultWriter.#buildShapeChildGroup(child, group)) : []
        }
    }

    /**
     * Resolves the sole related shape when the primary representation has no shape binding.
     * @param {object} node Input node supplying `representation`, `representationLinks`.
     * @returns {unknown} Value produced by the current root shape binding.
     */
    static #resolveRootShapeBinding(node) {
        if (node.representation?.shapeBinding) {
            return node.representation.shapeBinding
        }
        const bindings = [
            ...new Map(
                (node.representationLinks ?? [])
                    .map((representation) => representation.shapeBinding)
                    .filter(Boolean)
                    .map((shape) => [shape.key, shape])
            ).values()
        ]
        return bindings.length === 1 ? bindings[0] : null
    }

    /**
     * Adds empty child labels for related non-renderable shape representations.
     *
     * @private
     * @param {object} node Semantic node.
     * @param {object[]} children Serialized child nodes to extend.
     * @param {object[]} meshes Transferred meshes with internal representation ownership.
     * @param {Set<number>} representationChildIds Already serialized shape binders.
     * @returns {void}
     */
    static #appendEmptyRepresentationChildren(node, children, meshes, representationChildIds = new Set()) {
        if (node.transferredShapeRepresentations) {
            return
        }
        const representationLinks = node.representationLinks ?? []
        const hasRenderableRepresentationContext =
            ImportResultWriter.#isRenderableRepresentation(node.representation) || ImportResultWriter.#hasRenderableRelatedRepresentation(representationLinks)
        if (representationLinks.length === 0 || !hasRenderableRepresentationContext) {
            return
        }

        const representedIds = new Set((meshes ?? []).map((mesh) => mesh.sourceRepresentationId).filter((id) => id != null))
        for (const representation of representationLinks) {
            if (representationChildIds.has(representation.id)) {
                continue
            }
            if (representedIds.size > 0 ? representedIds.has(representation.id) : ImportResultWriter.#isRenderableRepresentation(representation)) {
                continue
            }

            children.push({
                name: 'COMPOUND',
                meshes: [],
                children: []
            })
        }
    }

    /**
     * Reports whether any related representation carries renderable topology.
     *
     * @private
     * @param {object[]} representations Related representation entities.
     * @returns {boolean} `true` when one relation owns B-Rep or face-set geometry.
     */
    static #hasRenderableRelatedRepresentation(representations) {
        return (representations ?? []).some((representation) => ImportResultWriter.#isRenderableRepresentation(representation))
    }

    /**
     * Reports whether a representation carries renderable topology items.
     *
     * @private
     * @param {?object} representation STEP representation entity.
     * @returns {boolean} `true` when the representation contains generated meshable topology.
     */
    static #isRenderableRepresentation(representation) {
        return ImportResultWriter.#collectRenderableRepresentationItems(representation).length > 0
    }

    /**
     * Detects a declared solid whose original shell already has free topological edges.
     *
     * A shell with a free boundary cannot enclose a solid. This test covers free edges in the source topology.
     * Any free edges introduced later by repair must be addressed during that repair.
     *
     * @param {object} solid STEP solid whose outer shell is inspected.
     * @returns {boolean} Whether the shell contains an edge used by only one face.
     * @private
     */
    static #hasFreeSolidBoundary(solid) {
        const useCounts = new Map()
        for (const occurrence of solid?.linkedArgs?.[1]?.linkedArgs?.[1] ?? []) {
            const face = occurrence?.expandedOrientedFace?.element ?? occurrence
            const bounds = face?.linkedArgs?.[1]
            if (!Array.isArray(bounds)) {
                continue
            }
            for (const bound of bounds) {
                const loop = bound?.linkedArgs?.[1]
                const members = loop?.linkedArgs?.[1] ?? []
                if (!Array.isArray(members)) {
                    continue
                }
                if (loop.name === 'EDGE_LOOP') {
                    for (const edge of members) {
                        const key = edge?.linkedArgs?.[3]?.id
                        if (key != null) {
                            useCounts.set(key, (useCounts.get(key) ?? 0) + 1)
                        }
                    }
                } else if (loop.name === 'POLY_LOOP') {
                    for (let index = 0; index < members.length; index += 1) {
                        const first = members[index]?.id
                        const second = members[(index + 1) % members.length]?.id
                        const key = first < second ? `${first}:${second}` : `${second}:${first}`
                        useCounts.set(key, (useCounts.get(key) ?? 0) + 1)
                    }
                }
            }
        }
        return [...useCounts.values()].some((count) => count === 1)
    }

    /**
     * Collects direct renderable topology items from one representation.
     *
     * @private
     * @param {?object} representation STEP representation entity.
     * @returns {object[]} Renderable representation items.
     */
    static #collectRenderableRepresentationItems(representation) {
        return (representation?.linkedArgs?.[1] ?? []).filter(isDirectRenderableRepresentationItem)
    }

    /**
     * Resolves the meshes that belong to one semantic node occurrence.
     *
     * @private
     * @param {object} node Semantic node being serialized.
     * @param {Map<number, object[]>} meshLookup Meshes keyed by semantic node id.
     * @param {number[][]} parentMatrix Transform inherited from ancestors, excluding the node's local placement.
     * @param {number[][]} occurrenceMatrix Full transform including the node's local placement.
     * @param {{positionScale?: number, linearDeflectionType?: string}} options Output-unit conversion and deflection options.
     * @param {unknown} parentTransform Parent transform used by the operation.
     * @param {{ matrix: number[][], form: 0|2|7 }} occurrenceTransform Occurrence transform used by the operation.
     * @returns {object[]} Mesh payloads for this serialized node.
     */
    static #resolveMeshesForNode(node, meshLookup, parentMatrix, occurrenceMatrix, options, parentTransform, occurrenceTransform) {
        const directMeshes = ImportResultWriter.#normalizeLocatedMeshColors(
            node,
            cloneMeshesWithTransform(meshLookup.get(node.id) ?? [], parentMatrix, options, parentTransform),
            occurrenceMatrix
        )
        if (directMeshes.length > 0) {
            return node.reference
                ? ImportResultWriter.#normalizeReferencedMeshNames(node.reference, directMeshes, ImportResultWriter.#shouldUseUnlabeledReferenceAutoNames(node))
                : directMeshes
        }

        if (node.reference) {
            const flattenedMeshes = ImportResultWriter.#flattenReferenceMeshes(
                node.reference,
                meshLookup,
                occurrenceMatrix,
                options,
                ImportResultWriter.#shouldUseUnlabeledReferenceAutoNames(node),
                occurrenceTransform
            )
            if (flattenedMeshes.length > 0) {
                return ImportResultWriter.#normalizeLocatedMeshColors(node, flattenedMeshes, occurrenceMatrix)
            }
        }

        return []
    }

    /**
     * Applies the default mesh color for a placed compound. An internal solid with no root label
     * has no occurrence label from which to inherit a default. Explicit face styles remain attached
     * to their STEP face IDs through placement.
     * @param {object} node Serialized occurrence.
     * @param {object[]} meshes Transformed meshes before public serialization.
     * @param {number[][]} occurrenceMatrix Accumulated occurrence placement.
     * @returns {object[]} Meshes with their face overrides and label-scoped default colors.
     * @private
     */
    static #normalizeLocatedMeshColors(node, meshes, occurrenceMatrix) {
        const geometryNode = node.reference ?? node
        const matrix = AffineTransform.multiplyMatrix4(occurrenceMatrix, MeshPlacement.resolveRepresentationMatrix(geometryNode.representation))
        // A transform between identical frames still creates an occurrence. Its matrix can equal
        // the identity even though the occurrence and the unplaced part have distinct shape keys.
        const hasOccurrenceDatum = Boolean(node.placement?.transform)
        if (!hasOccurrenceDatum && MeshPlacement.isIdentity(matrix)) {
            return meshes
        }
        // Several mesh owners inside one located part are internal subshapes of
        // its compound reference, including owners reached through related reps.
        const compound = meshes.length > 1 || ImportResultWriter.#resolveRepresentationAutoName(geometryNode.representation, meshes) === 'COMPOUND'
        if (!compound) {
            return meshes
        }
        return meshes.map((mesh) => {
            if (mesh.sourceHasMeshRootLabel === true) {
                return mesh
            }
            const { color, ...result } = mesh
            return result
        })
    }

    /**
     * Flattens all renderable descendant meshes reachable through a shared reference node.
     *
     * @private
     * @param {?object} referenceNode Shared product/reference target.
     * @param {Map<number, object[]>} meshLookup Meshes keyed by semantic node id.
     * @param {number[][]} parentMatrix Transform inherited from the owning instance occurrence.
     * @param {{positionScale?: number, linearDeflectionType?: string}} options Output-unit conversion and deflection options.
     * @param {boolean} useReferenceAutoNames Whether unlabeled mapped shapes retain topology auto-names.
     * @param {null} [parentTransform=null] Parent transform used by the operation.
     * @returns {object[]} Flattened meshes in deterministic traversal order.
     */
    static #flattenReferenceMeshes(referenceNode, meshLookup, parentMatrix, options, useReferenceAutoNames, parentTransform = null) {
        if (!referenceNode) {
            return []
        }

        if ((referenceNode.children?.length ?? 0) === 0) {
            const meshes = cloneMeshesWithTransform(meshLookup.get(referenceNode.id) ?? [], parentMatrix, options, parentTransform)
            return ImportResultWriter.#normalizeReferencedMeshNames(referenceNode, meshes, useReferenceAutoNames)
        }

        const meshes = []
        for (const child of referenceNode.children ?? []) {
            const localMatrix = child.placement?.transform?.matrix ?? AffineTransform.identity()
            const occurrenceMatrix = AffineTransform.multiplyMatrix4(parentMatrix, localMatrix)
            const occurrenceTransform = parentTransform
                ? PlacementTransform.multiplyPlacementTransforms(parentTransform, MeshPlacement.buildWorkingTransform(child.placement?.transform, options?.positionScale ?? 1))
                : null
            const childMeshes = cloneMeshesWithTransform(meshLookup.get(child.id) ?? [], parentMatrix, options, parentTransform)
            if (childMeshes.length > 0) {
                meshes.push(...ImportResultWriter.#normalizeReferencedMeshNames(child.reference, childMeshes, useReferenceAutoNames))
                continue
            }

            if (child.reference) {
                const flattenedChildMeshes = ImportResultWriter.#flattenReferenceMeshes(
                    child.reference,
                    meshLookup,
                    occurrenceMatrix,
                    options,
                    useReferenceAutoNames,
                    occurrenceTransform
                )
                if (flattenedChildMeshes.length > 0) {
                    meshes.push(...flattenedChildMeshes)
                    continue
                }
            }
        }
        return meshes
    }

    /**
     * Resolves mesh labels for parts reached through a mapped reference.
     *
     * A representation containing several renderable shape items becomes an assembly compound. Its child
     * mesh labels stay empty even when the mapped occurrence itself has a product name. Unlabeled
     * references additionally expose transferred topology auto-names for single-shape representations.
     *
     * @private
     * @param {?object} referenceNode Referenced semantic part node.
     * @param {object[]} meshes Meshes emitted for the mapped occurrence.
     * @param {boolean} useReferenceAutoNames Whether unlabeled mapped shapes retain topology auto-names.
     * @returns {object[]} Meshes carrying the visible topology name.
     */
    static #normalizeReferencedMeshNames(referenceNode, meshes, useReferenceAutoNames) {
        if (!referenceNode || (referenceNode.children?.length ?? 0) > 0) {
            return meshes
        }

        // The wrapper flattens occurrence children, but each transferred representation still
        // supplies its own mesh label. Auxiliary wire/plane representations cannot erase the
        // SOLID/SHELL labels of another representation that actually emitted these meshes.
        const representationGroups = ImportResultWriter.#buildDirectMeshChildGroups(referenceNode, meshes)
        if (representationGroups.length > 0) {
            return representationGroups.flatMap((group) => group.meshes)
        }

        if (ImportResultWriter.#hasMultipleRenderableRepresentationItems(referenceNode)) {
            return meshes.map((mesh) => ({
                ...mesh,
                name: ''
            }))
        }
        if (!useReferenceAutoNames) {
            return meshes
        }

        const autoName = ImportResultWriter.#resolveRepresentationAutoName(referenceNode.representation, meshes)
        if (autoName === null || autoName === 'COMPOUND') {
            return meshes
        }

        return meshes.map((mesh) => ({
            ...mesh,
            name: autoName
        }))
    }

    /**
     * Reports whether a semantic part combines several renderable items into one compound.
     *
     * Placement-only `SHAPE_REPRESENTATION` nodes carry their geometry through related B-Rep
     * representations, so all linked representations participate in the shape item count.
     *
     * @param {object} referenceNode Referenced semantic part node.
     * @returns {boolean} Whether more than one distinct renderable representation item is present.
     * @private
     */
    static #hasMultipleRenderableRepresentationItems(referenceNode) {
        const itemKeys = new Set()
        for (const representation of [referenceNode?.representation, ...(referenceNode?.representationLinks ?? [])]) {
            for (const item of ImportResultWriter.#collectRenderableRepresentationItems(representation)) {
                itemKeys.add(item?.id ?? item)
            }
        }
        return itemKeys.size > 1
    }
}
