import { StepMeshingScope } from '../../brep/transfer/private-step-meshing-scope.mjs'
import { MeshGroupWriter } from '../serialization/group.mjs'
import { FaceMeshBuilder } from '../sampler/face-sampling.mjs'
import { PlacementTransform } from '../../brep/placement/placement-transform.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { OccurrenceMeshingSettings } from '../settings/occurrence-settings.mjs'
import { MeshPlacement } from '../placement/placement-utils.mjs'
import { hasComposedFreeBoundary } from '../sampler/wires/composed-free-boundaries.mjs'
import { withMeshEvaluationScope } from '../mesh-evaluation-scope.mjs'

/** Prepares and resolves mesh jobs for transferred occurrence nodes. */
export class OccurrenceMeshJobs {
    /**
     * Builds one or more mesh payloads for a semantic node.
     *
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object} node Semantic node.
     * @param {number} positionScale Scale factor from document units to the requested output unit.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {object} meshingSettings Shared document-scoped meshing settings.
     * @param {{completeFace?: function(object): void}|null} [progressReporter=null] Mesh progress reporter.
     * @param {boolean} [deferOccurrenceAttributes=false] Export coordinates and normals at the final hierarchy location.
     * @returns {object[]} Mesh payloads for the node.
     * @internal
     */
    static buildMeshes(
        semanticDocument,
        node,
        positionScale,
        topologyCache,
        representationLinks,
        meshingSettings,
        progressReporter = null,
        deferOccurrenceAttributes = false
    ) {
        if (node?.kind !== 'part' && node?.kind !== 'instance' && node?.kind !== 'assembly') {
            return []
        }

        const geometryNode = node.reference ?? node
        const topology = topologyCache.get(geometryNode.id)
        if (!topology) {
            return []
        }

        if ((topology.groups?.length ?? 0) === 0) {
            return []
        }

        const directStyleScope = OccurrenceMeshJobs.#resolveDirectRepresentationStyleScope(geometryNode.representation, semanticDocument?.styles)
        const representationItemStyleScopes = OccurrenceMeshJobs.#resolveRepresentationItemStyleScopes(
            geometryNode.representation,
            geometryNode.shapeTransferLinks ?? representationLinks,
            semanticDocument?.styles
        )
        const representationMatrix = MeshPlacement.resolveRepresentationMatrix(geometryNode.representation)
        const nodeMatrix = node.placement?.transform?.matrix ?? AffineTransform.identity()
        const meshMatrix = AffineTransform.multiplyMatrix4(nodeMatrix, representationMatrix)
        const placementTransform = OccurrenceMeshJobs.#resolveNodeMeshTransform(node, representationMatrix, positionScale)
        StepMeshingScope.registerLocation(meshMatrix)
        const meshes = []
        for (const group of topology.groups) {
            const mesh = FaceMeshBuilder.build(group.faces, {
                name: OccurrenceMeshJobs.#resolveMeshName(node, geometryNode, group, topology.groups),
                color: MeshGroupWriter.toLinearColor(
                    OccurrenceMeshJobs.#resolveMeshColor(group, topology.groups.length, directStyleScope, representationItemStyleScopes, node, geometryNode)
                ),
                matrix: meshMatrix,
                retainTriangulation: true,
                retainEmptyShape: group.emptyShape === true,
                computedSolidShell: group.computedSolidShell === true,
                deferExport: true,
                deferOccurrenceAttributes,
                placementTransformForm: placementTransform.form,
                ...(placementTransform.uniformScale !== undefined ? { scaledLocation: placementTransform } : {}),
                storedWorkingMatrix: placementTransform.matrix,
                meshingSettings,
                positionScale,
                progressReporter
            })
            if (mesh) {
                mesh.sourceRepresentationId = group.representationId
                const hasFreeBoundary = group.hasFreeBoundary || hasComposedFreeBoundary(group.faces, meshingSettings)
                mesh.name = OccurrenceMeshJobs.#resolveMeshName(node, geometryNode, { ...group, hasFreeBoundary }, topology.groups)
                mesh.sourceHasFreeBoundary = hasFreeBoundary
                mesh.sourceShapeId = group.item?.id
                mesh.sourceShapeKind = group.kind
                mesh.sourceHasMeshRootLabel =
                    group.representationAssembly ||
                    (group.representationShapeType !== 'COMPOUND' &&
                        topology.groups.filter((owner) => owner.representationId === group.representationId).length === 1)
                meshes.push(mesh)
            }
        }

        return meshes
    }

    /**
     * Resolves an optional mesh job runner from importer options.
     *
     * @param {object|null} options Runtime mesh options.
     * @returns {function(object[], function(object): Promise<object>): Promise<object[]>|object[]|null} Async mesh runner or `null`.
     * @internal
     */
    static resolveMeshJobRunner(options) {
        return typeof options?.parallelMesh?.runMeshJobs === 'function' ? options.parallelMesh.runMeshJobs : null
    }

    /**
     * Collects deterministic mesh jobs for every renderable semantic node.
     *
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object[]} nodes Stable semantic traversal.
     * @param {number} positionScale Scale factor from document units to the requested output unit.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {object} documentMeshingSettings Shared document-scoped meshing settings.
     * @param {Map<number, object>} occurrenceMeshingSettingsByNodeId Placed free-shape meshing settings by node id.
     * @returns {object[]} Ordered mesh build jobs.
     * @internal
     */
    static collect(
        semanticDocument,
        nodes,
        positionScale,
        topologyCache,
        representationLinks,
        documentMeshingSettings,
        occurrenceMeshingSettingsByNodeId
    ) {
        const jobs = []
        let order = 0
        for (let nodeOrder = 0; nodeOrder < nodes.length; nodeOrder += 1) {
            const node = nodes[nodeOrder]
            const meshingSettings = OccurrenceMeshingSettings.mergeOccurrenceMeshingSettings(documentMeshingSettings, occurrenceMeshingSettingsByNodeId.get(node.id))
            for (const job of OccurrenceMeshJobs.#collectNodeMeshBuildJobs(
                semanticDocument,
                node,
                positionScale,
                topologyCache,
                representationLinks,
                meshingSettings,
                nodeOrder
            )) {
                jobs.push({
                    ...job,
                    order
                })
                order += 1
            }
        }
        return jobs
    }

    /**
     * Runs collected mesh jobs through an injected runner.
     *
     * @param {object[]} jobs Ordered mesh build jobs.
     * @param {function(object[], function(object): Promise<object>): Promise<object[]>|object[]} meshJobRunner Async mesh runner.
     * @param {{completeFace?: function(object): void}|null} progressReporter Mesh progress reporter.
     * @returns {Promise<object[]>} Mesh job results.
     * @internal
     */
    static async run(jobs, meshJobRunner, progressReporter) {
        if (jobs.length === 0) {
            return []
        }

        const results = await Promise.all(
            await meshJobRunner(jobs, async (job) => OccurrenceMeshJobs.buildResult(job, progressReporter), {
                /**
                 * Reports the face complete.
                 * @param {object} face Transferred face or face occurrence being processed.
                 * @returns {void|undefined} Value, or undefined when unavailable.
                 */
                reportFaceComplete: (face) => progressReporter?.completeFace?.(face)
            })
        )
        if (results.length !== jobs.length) {
            throw new Error('parallelMesh.runMeshJobs must return one result per mesh job')
        }
        return results
    }

    /**
     * Builds one mesh job result using the existing face sampler and serializer.
     *
     * @param {object} job Mesh build job.
     * @param {{completeFace?: function(object): void}|null} progressReporter Mesh progress reporter.
     * @returns {object} Mesh job result.
     * @internal
     */
    static buildResult(job, progressReporter = null) {
        return withMeshEvaluationScope(() => OccurrenceMeshJobs.#buildMeshJobResultInScope(job, progressReporter), job.options?.meshingSettings?.lengthUnitScale)
    }

    /**
     * Reassembles asynchronously resolved mesh job results into the public lookup shape.
     *
     * @param {object[]} results Mesh job results returned by the runner.
     * @returns {Map<number, object[]>} Mesh arrays keyed by semantic node id.
     * @internal
     */
    static assembleMeshLookupFromJobResults(results) {
        const meshLookup = new Map()
        const orderedResults = results.slice().sort((left, right) => left.order - right.order)
        for (const result of orderedResults) {
            if (!result?.mesh) {
                continue
            }

            if (!meshLookup.has(result.nodeId)) {
                meshLookup.set(result.nodeId, [])
            }
            meshLookup.get(result.nodeId).push(result.mesh)
        }
        return meshLookup
    }

    /**
     * Collects deterministic mesh jobs for one semantic node.
     *
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object} node Semantic node.
     * @param {number} positionScale Scale factor from document units to the requested output unit.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {object} meshingSettings Node-level meshing settings.
     * @param {number} nodeOrder Stable node traversal index.
     * @returns {object[]} Ordered mesh build jobs for the node.
     * @private
     */
    static #collectNodeMeshBuildJobs(semanticDocument, node, positionScale, topologyCache, representationLinks, meshingSettings, nodeOrder) {
        if (node?.kind !== 'part' && node?.kind !== 'instance' && node?.kind !== 'assembly') {
            return []
        }

        const geometryNode = node.reference ?? node
        const topology = topologyCache.get(geometryNode.id)
        if (!topology || (topology.groups?.length ?? 0) === 0) {
            return []
        }

        const directStyleScope = OccurrenceMeshJobs.#resolveDirectRepresentationStyleScope(geometryNode.representation, semanticDocument?.styles)
        const representationItemStyleScopes = OccurrenceMeshJobs.#resolveRepresentationItemStyleScopes(
            geometryNode.representation,
            geometryNode.shapeTransferLinks ?? representationLinks,
            semanticDocument?.styles
        )
        const representationMatrix = MeshPlacement.resolveRepresentationMatrix(geometryNode.representation)
        const nodeMatrix = node.placement?.transform?.matrix ?? AffineTransform.identity()
        const meshMatrix = AffineTransform.multiplyMatrix4(nodeMatrix, representationMatrix)
        const placementTransform = OccurrenceMeshJobs.#resolveNodeMeshTransform(node, representationMatrix, positionScale)
        return topology.groups.map((group, groupOrder) => ({
            nodeId: node.id,
            nodeOrder,
            groupOrder,
            sourceRepresentationId: group.representationId,
            sourceHasFreeBoundary: group.hasFreeBoundary,
            sourceShapeId: group.item?.id,
            sourceShapeKind: group.kind,
            sourceMeshNameFromShapeKind: group.representationAssembly === true,
            sourceHasMeshRootLabel:
                group.representationAssembly ||
                (group.representationShapeType !== 'COMPOUND' &&
                    topology.groups.filter((owner) => owner.representationId === group.representationId).length === 1),
            faces: group.faces,
            options: {
                name: OccurrenceMeshJobs.#resolveMeshName(node, geometryNode, group, topology.groups),
                color: MeshGroupWriter.toLinearColor(
                    OccurrenceMeshJobs.#resolveMeshColor(group, topology.groups.length, directStyleScope, representationItemStyleScopes, node, geometryNode)
                ),
                matrix: meshMatrix,
                retainTriangulation: true,
                retainEmptyShape: group.emptyShape === true,
                computedSolidShell: group.computedSolidShell === true,
                // Custom runners can inspect the returned mesh before final hierarchy
                // serialization. Preserve their placed-normal contract; immutable
                // local normals still support the single final export.
                deferExport: false,
                placementTransformForm: placementTransform.form,
                ...(placementTransform.uniformScale !== undefined ? { scaledLocation: placementTransform } : {}),
                storedWorkingMatrix: placementTransform.matrix,
                meshingSettings,
                positionScale
            }
        }))
    }

    /**
     * Retains the transform's construction history for normal export. A representation or item-defined
     * placement can still be a compound transform when its rotation is the identity. Normalize transformed
     * directions in that case, even if the matrix appears to contain only a translation.
     * @param {object} node Semantic occurrence.
     * @param {number[][]} representationMatrix Representation-local placement.
     * @param {number} scale Working units per source unit.
     * @returns {{matrix: number[][], form: 0|2|7}} Composed location.
     */
    static #resolveNodeMeshTransform(node, representationMatrix, scale) {
        const matrix = MeshPlacement.scaleAffineTranslation(representationMatrix, scale)
        return PlacementTransform.multiplyPlacementTransforms(MeshPlacement.buildWorkingTransform(node.placement?.transform, scale), {
            matrix,
            form: PlacementTransform.inferPlacementForm(matrix) === 0 ? 0 : 7
        })
    }

    /**
     * Runs one worker job with its own synchronous pcurve lifetime.
     * @param {object} job Input job supplying `faces`, `options`, `sourceShapeKind`.
     * @param {{ completeFace?: (arg0: object) => void }|null} progressReporter Progress reporter used by the operation.
     * @returns {{ nodeId: unknown, nodeOrder: unknown, groupOrder: unknown, order: unknown, mesh: unknown }} Mesh job result in scope.
     */
    static #buildMeshJobResultInScope(job, progressReporter) {
        const mesh = FaceMeshBuilder.build(job.faces, {
            ...job.options,
            progressReporter
        })
        if (mesh) {
            mesh.sourceRepresentationId = job.sourceRepresentationId
            mesh.sourceHasFreeBoundary = job.sourceHasFreeBoundary || hasComposedFreeBoundary(job.faces, job.options.meshingSettings)
            if (job.sourceMeshNameFromShapeKind && job.sourceShapeKind === 'solid' && mesh.sourceHasFreeBoundary) {
                mesh.name = 'SHELL'
            }
            mesh.sourceShapeId = job.sourceShapeId
            mesh.sourceShapeKind = job.sourceShapeKind
            mesh.sourceHasMeshRootLabel = job.sourceHasMeshRootLabel
        }
        return {
            nodeId: job.nodeId,
            nodeOrder: job.nodeOrder,
            groupOrder: job.groupOrder,
            order: job.order,
            mesh
        }
    }

    /**
     * Resolves the mesh label for a topology group.
     *
     * A compound part has one product label. Without subshape names its solids and shells
     * have empty mesh labels. A single body retains the product name.
     *
     * @param {object} node Semantic node that owns the emitted mesh.
     * @param {object} geometryNode Geometry node used for topology.
     * @param {{item?: object|null}} group Topology group being emitted.
     * @param {object[]} groups All topological bodies owned by the transferred product shape.
     * @returns {string} Mesh display name.
     * @private
     */
    static #resolveMeshName(node, geometryNode, group, groups) {
        // Standalone face meshes have no label even when the product or surface has a name.
        if (group.kind === 'standalone-face' || group.kind === 'geometric-set') {
            return ''
        }

        if (group.representationAssembly) {
            return group.kind === 'solid' && !group.hasFreeBoundary ? 'SOLID' : 'SHELL'
        }
        if (group.representationShapeType === 'COMPOUND') {
            return ''
        }

        if (node?.kind === 'assembly') {
            const itemName = group?.item?.linkedArgs?.[0]
            if (typeof itemName === 'string' && itemName.trim()) {
                return itemName.trim()
            }
        }

        // Look up labels per emitted body. The product label belongs to the compound as a whole.
        if (groups.length > 1) {
            return ''
        }

        return node.name ?? geometryNode.name ?? ''
    }

    /**
     * Resolves the direct style scope attached to one representation and its top-level items.
     *
     * @param {object|null} representation Shape representation owned by the current semantic node.
     * @param {Map<number, object>|null|undefined} stylesByTargetId Semantic styles keyed by target id.
     * @returns {{representationStyle: object|null, itemStylesById: Map<number, object>}} Direct representation color scope.
     * @private
     */
    static #resolveDirectRepresentationStyleScope(representation, stylesByTargetId) {
        const itemStylesById = new Map()
        if (!representation || !(stylesByTargetId instanceof Map)) {
            return {
                representationStyle: null,
                itemStylesById
            }
        }

        for (const item of representation.linkedArgs?.[1] ?? []) {
            const style = stylesByTargetId.get(item?.id)
            if (style) {
                itemStylesById.set(item.id, style)
            }
        }

        return {
            representationStyle: stylesByTargetId.get(representation.id) ?? null,
            itemStylesById
        }
    }

    /**
     * Indexes the direct style scope of every representation item reachable through representation links.
     *
     * A related boundary representation supplies a subshape label. Its representation-level
     * color takes precedence over the solid item's own style.
     *
     * @param {object|null} representation Shape representation owned by the current semantic node.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {Map<number, object>|null|undefined} stylesByTargetId Semantic styles keyed by target id.
     * @returns {Map<number, {representationStyle: object|null, itemStyle: object|null}>} Style scopes keyed by item id.
     * @private
     */
    static #resolveRepresentationItemStyleScopes(representation, representationLinks, stylesByTargetId) {
        const itemStyleScopesById = new Map()
        if (!representation || !(stylesByTargetId instanceof Map)) {
            return itemStyleScopesById
        }

        const visitedRepresentations = new Set()
        OccurrenceMeshJobs.#visitRepresentationItemStyleScope(representation, representationLinks, stylesByTargetId, itemStyleScopesById, visitedRepresentations)
        return itemStyleScopesById
    }

    /**
     * Visits one representation and records style precedence for its direct items.
     *
     * @param {object|null} representation Representation to visit.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {Map<number, object>} stylesByTargetId Semantic styles keyed by target id.
     * @param {Map<number, {representationStyle: object|null, itemStyle: object|null}>} itemStyleScopesById Mutable index.
     * @param {Set<number>} visitedRepresentations Cycle guard.
     * @returns {void}
     * @private
     */
    static #visitRepresentationItemStyleScope(
        representation,
        representationLinks,
        stylesByTargetId,
        itemStyleScopesById,
        visitedRepresentations
    ) {
        if (!representation || visitedRepresentations.has(representation.id)) {
            return
        }

        visitedRepresentations.add(representation.id)
        const representationStyle = stylesByTargetId.get(representation.id) ?? null
        for (const item of representation.linkedArgs?.[1] ?? []) {
            if (item?.id === undefined || item?.id === null || itemStyleScopesById.has(item.id)) {
                continue
            }

            itemStyleScopesById.set(item.id, {
                representationStyle,
                itemStyle: stylesByTargetId.get(item.id) ?? null
            })
            // ShellBasedSurfaceModel transfers its connected face sets as shell
            // shapes. Preserve styles assigned to those actual mesh owners as well
            // as to the representation item that wraps them.
            if (item.name === 'SHELL_BASED_SURFACE_MODEL') {
                const shells = item.linkedArgs?.[1] ?? []
                for (const shell of shells) {
                    const shellStyle = stylesByTargetId.get(shell.id) ?? null
                    itemStyleScopesById.set(shell.id, {
                        representationStyle,
                        itemStyle: shells.length === 1 ? OccurrenceMeshJobs.#selectLaterLeafStyle(stylesByTargetId.get(item.id), shellStyle) : shellStyle
                    })
                }
            }
        }

        for (const relatedRepresentation of representationLinks?.get(representation.id) ?? []) {
            OccurrenceMeshJobs.#visitRepresentationItemStyleScope(
                relatedRepresentation,
                representationLinks,
                stylesByTargetId,
                itemStyleScopesById,
                visitedRepresentations
            )
        }
    }

    /**
     * Resolves the base color for one emitted mesh group using direct item styles before node-level fallbacks.
     *
     * @param {{item: object|null}} group Topology mesh group.
     * @param {number} groupCount Number of emitted mesh groups for the current node.
     * @param {{representationStyle: object|null, itemStylesById: Map<number, object>}} directStyleScope Direct representation style scope.
     * @param {Map<number, {representationStyle: object|null, itemStyle: object|null}>} representationItemStyleScopes
     * Style scopes keyed by item id.
     * @param {object} node Current semantic node.
     * @param {object} geometryNode Shared part node.
     * @returns {object|null} Semantic color record or `null`.
     * @private
     */
    static #resolveMeshColor(group, groupCount, directStyleScope, representationItemStyleScopes, node, geometryNode) {
        // A related representation contributes its own transferred shape label.
        // A style on the main compound cannot color that independent mesh owner.
        const representationStyle = group.representationId === geometryNode.representation?.id ? directStyleScope.representationStyle : null
        const itemStyle =
            directStyleScope.itemStylesById.get(group.item?.id) ??
            OccurrenceMeshJobs.#resolveTopologyGroupItemStyle(group, groupCount, representationItemStyleScopes)
        // Assembly import applies root styles before the leaf pass. Color values
        // and the presence of matching face overrides do not change that order.
        const directItemStyle = OccurrenceMeshJobs.#resolveOrderedStyleScope({
            representationStyle,
            itemStyle
        })

        if (directItemStyle?.color) {
            return directItemStyle.color
        }

        if (representationStyle?.color) {
            return representationStyle.color
        }

        if (groupCount > 1) {
            return null
        }

        // The semantic product's display style can originate in auxiliary geometry.
        // Shape color lookup searches the emitted body label; it does not inherit a color
        // from a different transferred item simply because only one body is meshed.
        const fallbackStyle = node.style ?? geometryNode.style
        if (fallbackStyle?.targetId != null && fallbackStyle.targetId !== group.item?.id && fallbackStyle.targetId !== group.representationId) {
            return null
        }
        return node.color ?? geometryNode.color ?? null
    }

    /**
     * Resolves a style assigned directly to the renderable B-Rep item that produced one topology group.
     *
     * Related B-Rep representations retain their own transferred labels. Their styles
     * are resolved per owner; the number of meshes in other representations cannot
     * decide whether this shape's label has a color.
     *
     * @param {{item: object|null}} group Topology mesh group.
     * @param {number} groupCount Number of emitted mesh groups for the current node.
     * @param {Map<number, {representationStyle: object|null, itemStyle: object|null}>} representationItemStyleScopes
     * Style scopes keyed by item id.
     * @returns {object|null} Direct group-item style.
     * @private
     */
    static #resolveTopologyGroupItemStyle(group, groupCount, representationItemStyleScopes) {
        if (!(representationItemStyleScopes instanceof Map) || !group?.item?.id) {
            return null
        }

        const itemStyleScope = representationItemStyleScopes.get(group.item.id)
        return OccurrenceMeshJobs.#resolveOrderedStyleScope(itemStyleScope)
    }

    /**
     * Resolves the final style for one representation item scope.
     *
     * Apply root representation styles before item styles. A representation style can overwrite
     * the item color if it appears again later in the item pass.
     *
     * @param {{representationStyle: object|null, itemStyle: object|null}|null|undefined} itemStyleScope Style scope.
     * @returns {object|null} Final style after root and leaf style passes.
     * @private
     */
    static #resolveOrderedStyleScope(itemStyleScope) {
        const representationStyle = itemStyleScope?.representationStyle?.color ? itemStyleScope.representationStyle : null
        const itemStyle = itemStyleScope?.itemStyle?.color ? itemStyleScope.itemStyle : null
        let selectedStyle = representationStyle

        selectedStyle = OccurrenceMeshJobs.#selectLaterLeafStyle(selectedStyle, itemStyle)
        if (OccurrenceMeshJobs.#hasLeafOrder(representationStyle)) {
            selectedStyle = OccurrenceMeshJobs.#selectLaterLeafStyle(selectedStyle, representationStyle)
        }

        return selectedStyle
    }

    /**
     * Selects the style that would be applied last in the ordinary style pass.
     *
     * @param {object|null} currentStyle Currently selected style.
     * @param {object|null} candidateStyle Candidate style from the leaf pass.
     * @returns {object|null} Later style.
     * @private
     */
    static #selectLaterLeafStyle(currentStyle, candidateStyle) {
        if (!candidateStyle?.color) {
            return currentStyle
        }

        if (!currentStyle?.color) {
            return candidateStyle
        }

        const candidateLeafOrder = OccurrenceMeshJobs.#leafOrder(candidateStyle)
        const currentLeafOrder = OccurrenceMeshJobs.#leafOrder(currentStyle)
        if (candidateLeafOrder === null) {
            return currentLeafOrder === null ? candidateStyle : currentStyle
        }

        if (currentLeafOrder === null || candidateLeafOrder >= currentLeafOrder) {
            return candidateStyle
        }

        return currentStyle
    }

    /**
     * Reports whether a style participates in the ordinary style pass.
     *
     * @param {object|null} style Semantic style.
     * @returns {boolean} `true` when a leaf-pass order is available.
     * @private
     */
    static #hasLeafOrder(style) {
        return OccurrenceMeshJobs.#leafOrder(style) !== null
    }

    /**
     * Resolves the leaf-pass order for one style.
     *
     * @param {object|null} style Semantic style.
     * @returns {number|null} One-based leaf order or `null`.
     * @private
     */
    static #leafOrder(style) {
        return Number.isFinite(style?.leafOrder) ? style.leafOrder : null
    }
}
