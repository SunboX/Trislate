import { StepMeshingScope } from '../../brep/transfer/private-step-meshing-scope.mjs'
import { WorkingSurfaceBounds } from '../bounds/working.mjs'
import { AuxiliaryRepresentationBounds } from '../bounds/auxiliary-representation.mjs'
import { PlacedTopologyBounds } from '../bounds/placed-topology.mjs'
import { PlacementTransform } from '../../brep/placement/placement-transform.mjs'
import { AffineTransform } from '../../brep/placement/transforms.mjs'
import { SurfaceSampler } from '../sampler/core.mjs'
import { MeshingBounds } from '../sampler/geometry/bounds/bounds.mjs'
import { MeshPlacement, PlacedBounds } from '../placement/placement-utils.mjs'
import { resolveFirstPlacedSharedEdgePointOverrides, unplacedEdgePolygonFaces } from './placed-shared-edge-settings.mjs'

/** Resolves placement-specific meshing budgets and settings for an occurrence. */
export class OccurrenceMeshingSettings {
    // Private to one synchronous root/document preparation pass. Face records and
    // scalar options remain stable while placement scopes are accumulated.
    static #activeFaceBoundsCache = null

    /**
     * Runs synchronous placement preparation with reusable source bounds and gaps.
     * @param {Function} callback Synchronous root/document scope preparation.
     * @returns {*} Callback result.
     */
    static withFaceGapCache(callback) {
        const previous = OccurrenceMeshingSettings.#activeFaceBoundsCache
        OccurrenceMeshingSettings.#activeFaceBoundsCache = new WeakMap()
        try {
            return callback()
        } finally {
            OccurrenceMeshingSettings.#activeFaceBoundsCache = previous
        }
    }

    /**
     * Uses the placed free-shape meshing budget for one semantic node.
     *
     * Mesh each root shape independently using its placed dimensions, topology and edge overrides.
     * Preserve document-wide settings for diagnostics.
     *
     * @param {object} documentSettings Document-scoped meshing settings.
     * @param {object|undefined} occurrenceSettings Placed free-shape settings for the current node.
     * @returns {object} Settings object for one semantic node.
     * @internal
     */
    static mergeOccurrenceMeshingSettings(documentSettings, occurrenceSettings) {
        if (!occurrenceSettings) {
            return documentSettings
        }

        return {
            ...occurrenceSettings,
            ...(documentSettings.includeSurfaceNormals ? { includeSurfaceNormals: true } : {}),
            documentLinearDeflection: documentSettings.linearDeflection,
            documentMinimumCurveLength: documentSettings.minimumCurveLength,
            documentAverageBoundingBoxSize: documentSettings.averageBoundingBoxSize,
            documentMaxBoundingBoxSize: documentSettings.maxBoundingBoxSize,
            documentBoundingBoxGap: documentSettings.boundingBoxGap,
            documentBoundingBoxCenter: documentSettings.shapeBoundingBoxCenter,
            occurrenceLinearDeflection: occurrenceSettings.linearDeflection,
            occurrenceMinimumCurveLength: occurrenceSettings.minimumCurveLength,
            occurrenceAverageBoundingBoxSize: occurrenceSettings.averageBoundingBoxSize,
            occurrenceMaxBoundingBoxSize: occurrenceSettings.maxBoundingBoxSize,
            occurrenceBoundingBoxGap: occurrenceSettings.boundingBoxGap,
            occurrenceBoundingBoxCenter: occurrenceSettings.shapeBoundingBoxCenter,
            shapeLinearDeflection: occurrenceSettings.linearDeflection,
            shapeMinimumCurveLength: occurrenceSettings.minimumCurveLength,
            shapeAverageBoundingBoxSize: occurrenceSettings.averageBoundingBoxSize,
            shapeMaxBoundingBoxSize: occurrenceSettings.maxBoundingBoxSize,
            shapeBoundingBoxGap: occurrenceSettings.boundingBoxGap,
            computedShapeBoundingBoxCenter: occurrenceSettings.shapeBoundingBoxCenter
        }
    }

    /**
     * Checks whether every renderable node has a usable root meshing scope.
     * The document budget needs topology maps only for nodes that fall back to it.
     * @param {object[]} nodes Semantic traversal, including referenced definitions.
     * @param {Map<number, object>} topologyCache Topology keyed by geometry node id.
     * @param {object[]} rootScopes Collected placed free shapes.
     * @returns {boolean} Whether document topology maps are unused.
     */
    static hasCompleteOccurrenceMeshingCoverage(nodes, topologyCache, rootScopes) {
        const coveredNodeIds = new Set()
        for (const scope of rootScopes ?? []) {
            if (OccurrenceMeshingSettings.#isUsableRootMeshingScope(scope)) {
                for (const nodeId of scope.nodeIds) {
                    coveredNodeIds.add(nodeId)
                }
            }
        }
        return nodes.every((node) => {
            if (node?.kind !== 'part' && node?.kind !== 'instance' && node?.kind !== 'assembly') {
                return true
            }
            const topology = topologyCache.get((node.reference ?? node).id)
            return !(topology?.groups?.length > 0) || coveredNodeIds.has(node.id)
        })
    }

    /**
     * Derive relative deflection from the transferred root shape's dimensions.
     * The source-coordinate estimate serves as a fallback for unsupported working geometry.
     * @param {object} scope Free-shape or aggregate document meshing scope.
     * @param {object|null} [workingBox] Transferred working extrema selected for this operation.
     * @returns {object|null} Full fallback box when the working extrema are unavailable.
     */
    static meshingScopeFallbackBox(scope, workingBox = scope.storedWorkingBox) {
        return OccurrenceMeshingSettings.#hasFiniteWorkingBox(workingBox) ? null : scope.box
    }

    /**
     * Builds the shape-wide meshing box used by assembly imports.
     *
     * Combine local representation bounds with placed occurrence bounds. Placement can then
     * affect the primary edge deflection without discarding the original edge ownership maps.
     *
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {object[]} rootScopes Precomputed placed free-shape scopes.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}|null} [options=null]
     * Optional caller-scoped tolerance cache.
     * @param {Map<number, object>|null} [localBoundsByGeometryId=null] Receives each representation's unplaced bounds during preparation.
     * @returns {{box: {min: number[], max: number[]}, gap: number}} Document-shape meshing scope.
     * @internal
     */
    static buildDocumentMeshingScope(topologyCache, rootScopes, options = null, localBoundsByGeometryId = null) {
        const scope = {
            box: {
                min: [Infinity, Infinity, Infinity],
                max: [-Infinity, -Infinity, -Infinity]
            },
            gap: 0
        }

        const localSources = OccurrenceMeshingSettings.#activeFaceBoundsCache && options?.deferPlacedSourceBounds ? [] : null
        let workingBoundsSupported = true
        const storedWorkingBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
        for (const [geometryId, topology] of topologyCache) {
            const workingBox = WorkingSurfaceBounds.resolveBounds(
                topology?.faces,
                Number(options?.workingLengthScale) || 1,
                undefined,
                options ?? {}
            )
            if (workingBox) {
                PlacedBounds.accumulateMeshingScopeBox(storedWorkingBox, workingBox)
            } else {
                workingBoundsSupported = false
            }
            const bounds = OccurrenceMeshingSettings.#resolveScopedFaceBounds(topology?.faces ?? [], options ?? {})
            if (localSources) {
                localBoundsByGeometryId?.set(geometryId, OccurrenceMeshingSettings.#deferSourceBox({ box: null, gap: bounds.gap, workingBox }, () => bounds.box))
                localSources.push(bounds)
            } else {
                localBoundsByGeometryId?.set(geometryId, { ...bounds, workingBox })
                OccurrenceMeshingSettings.#accumulateTopologyBounds(scope.box, topology, AffineTransform.identity(), bounds.box, options ?? {})
            }
            scope.gap = Math.max(scope.gap, bounds.gap)
        }

        // The union of unplaced topology boxes is the support box for their flattened
        // face list. Retain it before adding occurrence placements below.
        scope.localWorkingBox = workingBoundsSupported
            ? { ...storedWorkingBox, min: storedWorkingBox.min.slice(), max: storedWorkingBox.max.slice() }
            : null
        for (const rootScope of rootScopes ?? []) {
            if (rootScope.storedWorkingBox) {
                PlacedBounds.accumulateMeshingScopeBox(storedWorkingBox, rootScope.storedWorkingBox)
            } else {
                workingBoundsSupported = false
            }
            scope.gap = Math.max(scope.gap, rootScope.gap)
        }

        scope.storedWorkingBox = workingBoundsSupported ? storedWorkingBox : null
        /**
         * Adds the source roots.
         * @param {object} box Box used by the operation.
         * @returns {void}
         */
        const addSourceRoots = (box) => {
            if (localSources) {
                for (const source of localSources) {
                    OccurrenceMeshingSettings.#accumulateTopologyBounds(box, null, AffineTransform.identity(), source.box, options)
                }
            }
            for (const rootScope of rootScopes ?? []) {
                PlacedBounds.accumulateMeshingScopeBox(box, rootScope.box)
            }
        }
        OccurrenceMeshingSettings.#finishSourceBox(scope, addSourceRoots, options?.deferPlacedSourceBounds)
        return scope
    }

    /**
     * Unions the extrema collected for unplaced representations before applying any tolerance.
     * Shared edge tolerances depend on ownership order and the full document extent.
     * @param {object[]} faces All faces of the representations, in their original order.
     * @param {Map<number, object>} representationBounds Bounds evaluated over the same topology and projection scope.
     * @param {object} options Shape-level tolerance and projection inputs.
     * @param {object|null} workingBox Unplaced bounds in working units.
     * @param {boolean} [deferSource=false] Defer the importer's private source coordinate fallback until a consumer requests it.
     * @returns {object} Source extrema, document gap and working-unit bounds.
     */
    static resolveDocumentFaceBounds(faces, representationBounds, options, workingBox, deferSource = false) {
        if (representationBounds.size === 1) {
            return representationBounds.values().next().value
        }
        /**
         * Computes union for occurrence settings.
         * @returns {{ min: number[], max: number[] }} Value.
         */
        const union = () => {
            const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
            for (const part of representationBounds.values()) {
                for (let axis = 0; axis < 3; axis += 1) {
                    box.min[axis] = Math.min(box.min[axis], part.box.min[axis])
                    box.max[axis] = Math.max(box.max[axis], part.box.max[axis])
                }
            }
            return box
        }
        if (deferSource) {
            return OccurrenceMeshingSettings.#deferSourceBox({ box: null, gap: MeshingBounds.resolveFacesBoxGap(faces, options, null, false), workingBox }, union)
        }
        const box = union()
        return { box, gap: MeshingBounds.resolveFacesBoxGap(faces, options, box), workingBox }
    }

    /**
     * Attaches the transferred-shape budget without replacing the established document budget.
     *
     * Keep the topology settings for face sampling. Edge tessellation in an assembly can also
     * use the larger bounds of the transferred shape, so expose that deflection separately.
     *
     * @param {object} documentSettings Existing topology-cache meshing settings.
     * @param {object} documentUnitSettings Transferred-shape meshing settings.
     * @returns {object} Document settings with additional fields for the transferred shape.
     * @internal
     */
    static attachDocumentMeshingSettings(documentSettings, documentUnitSettings) {
        return {
            ...documentSettings,
            shapeLinearDeflection: documentUnitSettings.linearDeflection,
            shapeMinimumCurveLength: documentUnitSettings.minimumCurveLength,
            shapeAverageBoundingBoxSize: documentUnitSettings.averageBoundingBoxSize,
            shapeMaxBoundingBoxSize: documentUnitSettings.maxBoundingBoxSize,
            shapeBoundingBoxGap: documentUnitSettings.boundingBoxGap,
            computedShapeBoundingBoxCenter: documentUnitSettings.shapeBoundingBoxCenter
        }
    }

    /**
     * Builds placed free-shape meshing settings keyed by every semantic node in the scope.
     *
     * @param {object[]} roots Semantic free-shape roots.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}|null} [options=null]
     * Optional caller-scoped tolerance cache.
     * @param {boolean} [workingBoundsOnly=false] Visit each physical support in working units and omit the source estimate.
     * @returns {object[]} Precomputed placed free-shape scopes.
     * @internal
     */
    static collectRootMeshingScopes(roots, topologyCache, representationLinks, options = null, workingBoundsOnly = false) {
        return (roots ?? []).map((root) => OccurrenceMeshingSettings.#collectRootMeshingScope(root, topologyCache, representationLinks, options, workingBoundsOnly))
    }

    /**
     * Builds placed free-shape meshing settings keyed by every semantic node in the scope.
     *
     * @param {object[]} rootScopes Precomputed placed free-shape scopes.
     * @param {object|null} params Meshing parameters.
     * @param {object|null} lengthUnit Source document length unit.
     * @param {object|null} [meshingOptions=null] Bounding-box interpretation options.
     * @param {{byGeometryId: Map<number, object>, document: object}|null} [localBounds=null] Unplaced representation and document 3D bounding box results.
     * @returns {Map<number, object>} Meshing settings keyed by semantic node id.
     * @internal
     */
    static buildRootMeshingSettingsByNodeId(rootScopes, params, lengthUnit, meshingOptions = null, localBounds = null) {
        const settingsByNodeId = new Map()

        for (const scope of rootScopes ?? []) {
            if (!OccurrenceMeshingSettings.#isUsableRootMeshingScope(scope)) {
                continue
            }

            const sizeIndependent = scope.nonVoidForAbsoluteMeshing === true
            const placedSettings = SurfaceSampler.buildMeshingSettingsForBoundingBox(
                scope.faces,
                params,
                lengthUnit,
                sizeIndependent ? null : OccurrenceMeshingSettings.meshingScopeFallbackBox(scope),
                sizeIndependent ? undefined : scope.gap,
                {
                    ...meshingOptions,
                    workingBoundingBox: sizeIndependent ? null : scope.storedWorkingBox,
                    edgePolygonFaces: unplacedEdgePolygonFaces(scope)
                }
            )
            // The unlocated representation set determines support and owner tolerances.
            // Assemblies can contain that whole set under several occurrence locations.
            const localSettings = sizeIndependent ? placedSettings : OccurrenceMeshingSettings.#localMeshingSettings(scope, params, lengthUnit, meshingOptions, localBounds)
            const settings = OccurrenceMeshingSettings.#attachTopologyMeshingSettings(placedSettings, localSettings)
            const preparedEdgePointOverrides = new WeakMap()
            const triangulationLocations = new WeakMap()
            for (const nodeId of scope.nodeIds) {
                const supportTransform = scope.surfaceTransformsByNodeId.get(nodeId)
                const workingSurfaceTransform = scope.workingSurfaceTransformsByNodeId.get(nodeId)
                const topology = scope.topologiesByNodeId?.get(nodeId)
                // Deduplicate faces independently of their placements. The first owner determines
                // the coordinate frame of the stored triangulation.
                if (topology && workingSurfaceTransform && !triangulationLocations.has(topology)) {
                    triangulationLocations.set(topology, workingSurfaceTransform)
                }
                const edgePointOverrides =
                    topology && supportTransform
                        ? resolveFirstPlacedSharedEdgePointOverrides(
                              topology,
                              settings,
                              supportTransform,
                              workingSurfaceTransform,
                              preparedEdgePointOverrides
                          )
                        : settings.edgePointOverrides
                settingsByNodeId.set(
                    nodeId,
                    supportTransform
                        ? {
                              ...settings,
                              edgePointOverrides,
                              triangulationWorkingLocation: topology ? triangulationLocations.get(topology) : undefined,
                              occurrenceSurfaceTransform: supportTransform,
                              occurrenceWorkingSurfaceTransform: workingSurfaceTransform
                          }
                        : settings
                )
            }
        }

        return settingsByNodeId
    }

    /**
     * Reuses source bounds and their gap only for the identical face array and options object.
     * @param {object[]} faces Immutable face records during scope preparation.
     * @param {object} options Stable meshing options and operation-owned caches.
     * @returns {{box: {min: number[], max: number[]}, gap: number}} Source extrema and gap.
     */
    static #resolveScopedFaceBounds(faces, options) {
        if (!OccurrenceMeshingSettings.#activeFaceBoundsCache || !faces || !options) {
            return MeshingBounds.resolveFacesBoxAndGap(faces, options)
        }
        let byOptions = OccurrenceMeshingSettings.#activeFaceBoundsCache.get(faces)
        if (!byOptions) {
            byOptions = new WeakMap()
            OccurrenceMeshingSettings.#activeFaceBoundsCache.set(faces, byOptions)
        }
        if (byOptions.has(options)) {
            return byOptions.get(options)
        }
        const bounds = options.deferPlacedSourceBounds
            ? OccurrenceMeshingSettings.#deferSourceBox(
                  { box: null, gap: MeshingBounds.resolveFacesBoxGap(faces, options, null, false) },
                  () => MeshingBounds.resolveFacesBox(faces, options)
              )
            : MeshingBounds.resolveFacesBoxAndGap(faces, options)
        byOptions.set(options, bounds)
        return bounds
    }

    /**
     * Applies the same scope validity gate before coverage and owner-map construction.
     * @param {object} scope Collected free-shape scope.
     * @returns {boolean} Whether it contains faces and a finite or source box.
     * @private
     */
    static #isUsableRootMeshingScope(scope) {
        if (!scope.faces.length) {
            return false
        }
        return scope.nonVoidForAbsoluteMeshing === true || OccurrenceMeshingSettings.#hasFiniteWorkingBox(scope.storedWorkingBox) || Number.isFinite(scope.box.min[0])
    }

    /**
     * Matches the working selection in buildMeshingSettingsForBoundingBox, including void and partially finite boxes.
     * @param {object} workingBox Input working box supplying `min`.
     * @returns {boolean} Whether the input meets the finite working box condition.
     */
    static #hasFiniteWorkingBox(workingBox) {
        return Boolean(workingBox?.min?.every(Number.isFinite))
    }

    /**
     * Completes an unsupported scope during preparation. For a complete working scope, keep its
     * genuine source box available on first inspection, including when a later free shape needs it.
     * @param {object} scope Scope with its independently accumulated working box and source gap.
     * @param {Function} accumulate Adds the remaining source geometry in place.
     * @param {boolean} defer Whether the owning importer can defer the source fallback.
     * @returns {void}
     */
    static #finishSourceBox(scope, accumulate, defer) {
        const box = scope.box
        if (!defer || !OccurrenceMeshingSettings.#hasFiniteWorkingBox(scope.storedWorkingBox)) {
            accumulate(box)
            return
        }
        OccurrenceMeshingSettings.#deferSourceBox(scope, () => {
            accumulate(box)
            return box
        })
    }

    /**
     * Keeps the original-coordinate result available to a scope that also has a working 3D bounding box.
     * @param {object} record Bounds or meshing-scope record with an enumerable box field.
     * @param {Function} resolve Original support walk, including any occurrence transforms.
     * @returns {object} The same record. Reading box materializes its independent fallback once.
     */
    static #deferSourceBox(record, resolve) {
        Object.defineProperty(record, 'box', {
            configurable: true,
            enumerable: true,
            /**
             * Computes get for occurrence settings.
             * @returns {unknown} Value produced by the current operation.
             */
            get() {
                const box = resolve()
                Object.defineProperty(record, 'box', { configurable: true, enumerable: true, writable: true, value: box })
                return box
            }
        })
        return record
    }

    /**
     * Builds the unplaced representation or document budget when its actual bounds are requested.
     * @param {object} scope Input scope supplying `faces`, `geometryIds`, `workingLengthScale`.
     * @param {unknown} params Params used by the operation.
     * @param {unknown} lengthUnit Length unit used by the operation.
     * @param {object} meshingOptions Input meshing options supplying `workingLengthScale`.
     * @param {{ byGeometryId: Map<number, object>, document: object }|null} localBounds Local bounds used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #localMeshingSettings(scope, params, lengthUnit, meshingOptions, localBounds) {
        const prepared = OccurrenceMeshingSettings.#resolvePreparedTopologyBounds(scope.geometryIds, localBounds)
        const bounds = prepared ?? MeshingBounds.resolveFacesBoxAndGap(scope.faces, meshingOptions ?? {})
        const workingBoundingBox = prepared
            ? prepared.workingBox
            : WorkingSurfaceBounds.resolveBounds(
                  scope.faces,
                  Number(meshingOptions?.workingLengthScale) || Number(scope.workingLengthScale) || 1,
                  undefined,
                  meshingOptions ?? {}
              )
        const fallbackBox = OccurrenceMeshingSettings.meshingScopeFallbackBox(bounds, workingBoundingBox)
        return SurfaceSampler.buildMeshingSettingsForBoundingBox(scope.faces, params, lengthUnit, fallbackBox, bounds.gap, {
            ...meshingOptions,
            skipTopologyMaps: true,
            workingBoundingBox
        })
    }

    /**
     * Finds bounds from identical unplaced faces, retaining first-occurrence order for shared polygon edges.
     * @param {object} geometryIds Input geometry IDs supplying `size`.
     * @param {object} localBounds Input local bounds supplying `byGeometryId`, `document`.
     * @returns {unknown} Value produced by the current prepared topology bounds.
     */
    static #resolvePreparedTopologyBounds(geometryIds, localBounds) {
        if (!localBounds || !geometryIds?.size) {
            return null
        }
        if (geometryIds.size === 1) {
            return localBounds.byGeometryId.get(geometryIds.values().next().value)
        }
        if (geometryIds.size !== localBounds.byGeometryId.size) {
            return null
        }
        const documentIds = localBounds.byGeometryId.keys()
        for (const id of geometryIds) {
            if (id !== documentIds.next().value) {
                return null
            }
        }
        return localBounds.document
    }

    /**
     * Keeps the unplaced topology budget beside the placed free-shape budget.
     *
     * Analytic caps can use placed root bounds. Direct B-spline sampling uses the representation's
     * local topology box. Retain both so each sampler can select the appropriate deflection.
     *
     * @param {object} settings Placed free-shape settings.
     * @param {object} topologySettings Representation-local topology settings.
     * @returns {object} Settings with topology-scope scalar fields attached.
     * @private
     */
    static #attachTopologyMeshingSettings(settings, topologySettings) {
        return {
            ...settings,
            topologyLinearDeflection: topologySettings.linearDeflection,
            topologyMinimumCurveLength: topologySettings.minimumCurveLength,
            topologyAverageBoundingBoxSize: topologySettings.averageBoundingBoxSize,
            topologyMaxBoundingBoxSize: topologySettings.maxBoundingBoxSize,
            topologyBoundingBoxGap: topologySettings.boundingBoxGap,
            topologyBoundingBoxCenter: topologySettings.shapeBoundingBoxCenter
        }
    }

    /**
     * Collects the meshing scope for one placed free shape.
     *
     * @param {object} root Semantic free-shape root.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {object|null} [options=null] Optional caller-scoped tolerance cache.
     * @param {boolean} [workingBoundsOnly=false] Whether only the full physical working box is requested.
     * @returns {object} Meshing scope.
     * @private
     */
    static #collectRootMeshingScope(root, topologyCache, representationLinks, options = null, workingBoundsOnly = false) {
        const scope = {
            nodeIds: new Set(),
            surfaceTransformsByNodeId: new Map(),
            workingSurfaceTransformsByNodeId: new Map(),
            topologiesByNodeId: new Map(),
            geometryIds: new Set(),
            faces: [],
            box: {
                min: [Infinity, Infinity, Infinity],
                max: [-Infinity, -Infinity, -Infinity]
            },
            gap: 0,
            storedWorkingBox: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
            workingBoundsSupported: true,
            workingLengthScale: Number(options?.workingLengthScale) || 1
        }
        if (workingBoundsOnly) {
            scope.workingBoundsOnly = true
        } else if (options?.deferPlacedSourceBounds) {
            scope.pendingSourcePlacements = []
        }
        OccurrenceMeshingSettings.#visitMeshingScopeNode(scope, root, AffineTransform.identity(), AffineTransform.identity(), topologyCache, representationLinks, new Set(), options)

        for (const geometryId of scope.geometryIds) {
            scope.faces.push(...(topologyCache.get(geometryId)?.faces ?? []))
        }
        if (!scope.workingBoundsSupported) {
            scope.storedWorkingBox = null
        }
        if (workingBoundsOnly) {
            const box = scope.storedWorkingBox
            scope.nonVoidForAbsoluteMeshing = Boolean(scope.faces.length && box?.min.every(Number.isFinite) && box.max.every(Number.isFinite) &&
                box.min.every((value, axis) => value <= box.max[axis]))
        }
        if (scope.pendingSourcePlacements) {
            const placements = scope.pendingSourcePlacements
            delete scope.pendingSourcePlacements
            if (placements.length) {
                /**
                 * Adds the source placements.
                 * @param {object} box Box used by the operation.
                 * @returns {void}
                 */
                const addSourcePlacements = (box) => {
                    for (const { topology, matrix, bounds } of placements) {
                        OccurrenceMeshingSettings.#accumulateTopologyBounds(box, topology, matrix, bounds.box, options)
                    }
                }
                OccurrenceMeshingSettings.#finishSourceBox(scope, addSourcePlacements, true)
            }
        }
        return scope
    }

    /**
     * Keeps the scale of a Cartesian operator separate for the inverse location used by face mesh attachment.
     * @param {number[][]} parent Input parent supplying `uniformScale`, `homogeneousRotation`.
     * @param {number[][]} local Input local supplying `uniformScale`, `homogeneousRotation`.
     * @returns {number[][]} Value.
     */
    static #composeMeshingLocation(parent, local) {
        if (parent.uniformScale === undefined && local.uniformScale === undefined) {
            return AffineTransform.multiplyMatrix4(parent, local)
        }
        const left = { matrix: parent, form: PlacementTransform.inferPlacementForm(parent), uniformScale: parent.uniformScale, homogeneousRotation: parent.homogeneousRotation }
        const right = { matrix: local, form: PlacementTransform.inferPlacementForm(local), uniformScale: local.uniformScale, homogeneousRotation: local.homogeneousRotation }
        const location = PlacementTransform.multiplyPlacementTransforms(left, right)
        location.matrix.uniformScale = location.uniformScale
        location.matrix.homogeneousRotation = location.homogeneousRotation
        return location.matrix
    }

    /**
     * Visits one semantic node while collecting placed occurrence bounds and topology ownership scope.
     *
     * @param {{nodeIds: Set<number>, surfaceTransformsByNodeId: Map<number, number[][]>, workingSurfaceTransformsByNodeId: Map<number, number[][]>, geometryIds: Set<number>, box: {min: number[], max: number[]}, gap: number}} scope Meshing scope.
     * @param {object|null} node Semantic node to visit.
     * @param {number[][]} parentMatrix Placement inherited from the owning free shape.
     * @param {number[][]} parentWorkingMatrix Working placement inherited from the owning free shape.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @param {Map<number, object[]>} representationLinks Related representations keyed by source representation id.
     * @param {Set<object>} activeNodes Current recursion stack for cycle protection.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}|null} [options=null]
     * Optional caller-scoped tolerance cache.
     * @returns {void}
     * @private
     */
    static #visitMeshingScopeNode(
        scope,
        node,
        parentMatrix,
        parentWorkingMatrix,
        topologyCache,
        representationLinks,
        activeNodes,
        options = null
    ) {
        if (!node || activeNodes.has(node)) {
            return
        }

        activeNodes.add(node)
        scope.nodeIds.add(node.id)
        const localMatrix = node.placement?.transform?.matrix ?? AffineTransform.identity()
        const occurrenceMatrix = AffineTransform.multiplyMatrix4(parentMatrix, localMatrix)
        const workingUnitScale = Math.max(Math.abs(Number(options?.workingLengthScale) || 1), 1e-12)
        const localWorkingMatrix = MeshPlacement.buildWorkingMatrix(node.placement?.transform, workingUnitScale)
        const occurrenceWorkingMatrix = OccurrenceMeshingSettings.#composeMeshingLocation(parentWorkingMatrix, localWorkingMatrix)
        const topologyInfo = OccurrenceMeshingSettings.#resolveNodeTopologyInfo(node, topologyCache)
        const representationMatrix = topologyInfo
            ? MeshPlacement.resolveRepresentationMatrix(topologyInfo.geometryNode.representation)
            : AffineTransform.identity()
        const topologyMatrix = topologyInfo ? AffineTransform.multiplyMatrix4(occurrenceMatrix, representationMatrix) : occurrenceMatrix
        const topologyWorkingMatrix = topologyInfo
            ? OccurrenceMeshingSettings.#composeMeshingLocation(occurrenceWorkingMatrix, MeshPlacement.scaleAffineTranslation(representationMatrix, workingUnitScale))
            : occurrenceWorkingMatrix
        StepMeshingScope.registerLocation(topologyMatrix)
        StepMeshingScope.registerLocation(topologyWorkingMatrix)
        if (!scope.surfaceTransformsByNodeId.has(node.id)) {
            scope.surfaceTransformsByNodeId.set(node.id, topologyMatrix)
        }
        if (!scope.workingSurfaceTransformsByNodeId.has(node.id)) {
            scope.workingSurfaceTransformsByNodeId.set(node.id, topologyWorkingMatrix)
        }
        if (topologyInfo) {
            scope.topologiesByNodeId.set(node.id, topologyInfo.topology)
            scope.geometryIds.add(topologyInfo.geometryNode.id)
            const transferredLinks = topologyInfo.geometryNode.shapeTransferLinks ?? representationLinks
            if (scope.workingBoundsSupported) {
                const auxiliary = { box: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, gap: 0 }
                const supported = AuxiliaryRepresentationBounds.accumulateRepresentationAuxiliaryBounds(
                    auxiliary,
                    topologyInfo.geometryNode.representation,
                    occurrenceWorkingMatrix,
                    transferredLinks,
                    new Set(),
                    { workingLengthScale: workingUnitScale }
                )
                if (supported) {
                    PlacedBounds.accumulateMeshingScopeBox(scope.storedWorkingBox, auxiliary.box)
                } else {
                    scope.workingBoundsSupported = false
                    if (globalThis.process?.env?.TRACE_CAD_MESH_SCOPE_UNSUPPORTED === '1') {
                        console.error('TRACE_MESH_SCOPE_UNSUPPORTED_AUXILIARY', topologyInfo.geometryNode.representation?.id)
                    }
                }
            }
            if (!scope.workingBoundsOnly) {
                AuxiliaryRepresentationBounds.accumulateRepresentationAuxiliaryBounds(scope, topologyInfo.geometryNode.representation, occurrenceMatrix, transferredLinks)
            }
        }

        if (node.reference) {
            scope.nodeIds.add(node.reference.id)
            if (topologyInfo) {
                scope.topologiesByNodeId.set(node.reference.id, topologyInfo.topology)
            }
            if (!scope.surfaceTransformsByNodeId.has(node.reference.id)) {
                scope.surfaceTransformsByNodeId.set(node.reference.id, topologyMatrix)
            }
            if (!scope.workingSurfaceTransformsByNodeId.has(node.reference.id)) {
                scope.workingSurfaceTransformsByNodeId.set(node.reference.id, topologyWorkingMatrix)
            }
            if (topologyInfo && (topologyInfo.topology.groups?.length ?? 0) > 0) {
                OccurrenceMeshingSettings.#accumulateMeshingScopeOccurrence(
                    scope,
                    topologyInfo.topology,
                    topologyMatrix,
                    options,
                    node,
                    topologyInfo.geometryNode,
                    topologyWorkingMatrix
                )
            } else {
                for (const child of node.reference.children ?? []) {
                    OccurrenceMeshingSettings.#visitMeshingScopeNode(
                        scope,
                        child,
                        occurrenceMatrix,
                        occurrenceWorkingMatrix,
                        topologyCache,
                        representationLinks,
                        activeNodes,
                        options
                    )
                }
            }
            activeNodes.delete(node)
            return
        }

        if (topologyInfo) {
            OccurrenceMeshingSettings.#accumulateMeshingScopeOccurrence(
                scope,
                topologyInfo.topology,
                topologyMatrix,
                options,
                node,
                topologyInfo.geometryNode,
                topologyWorkingMatrix
            )
        }

        for (const child of node.children ?? []) {
            OccurrenceMeshingSettings.#visitMeshingScopeNode(
                scope,
                child,
                occurrenceMatrix,
                occurrenceWorkingMatrix,
                topologyCache,
                representationLinks,
                activeNodes,
                options
            )
        }

        activeNodes.delete(node)
    }

    /**
     * Resolves the geometry node and cached topology addressed by a semantic node.
     *
     * @param {object} node Semantic node.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @returns {{geometryNode: object, topology: object}|null} Resolved topology info.
     * @private
     */
    static #resolveNodeTopologyInfo(node, topologyCache) {
        const geometryNode = node?.reference ?? node
        const topology = topologyCache.get(geometryNode?.id)
        return topology ? { geometryNode, topology } : null
    }

    /**
     * Adds one placed geometry occurrence to a free-shape meshing scope.
     *
     * @param {{box: {min: number[], max: number[]}, gap: number}} scope Meshing scope.
     * @param {object} topology Cached topology.
     * @param {number[][]} matrix Placement matrix from geometry-local to free-shape coordinates.
     * @param {{toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>, projectionGapCache?: Map<string, number>}|null} [options=null]
     * Optional caller-scoped tolerance cache.
     * @param {null} [node=null] Input node supplying `id`, name, `kind`.
     * @param {null} [geometryNode=null] Input geometry node supplying `id`, name.
     * @param {number[][]} [storedWorkingMatrix] Working matrix used by the operation.
     * @returns {void}
     * @private
     */
    static #accumulateMeshingScopeOccurrence(
        scope,
        topology,
        matrix,
        options = null,
        node = null,
        geometryNode = null,
        storedWorkingMatrix = AffineTransform.identity()
    ) {
        if (scope.workingBoundsSupported) {
            const workingBox = WorkingSurfaceBounds.resolveBounds(
                topology?.faces,
                Number(options?.workingLengthScale) || 1,
                storedWorkingMatrix,
                options ?? {}
            )
            if (workingBox) {
                PlacedBounds.accumulateMeshingScopeBox(scope.storedWorkingBox, workingBox)
            } else {
                scope.workingBoundsSupported = false
                if (globalThis.process?.env?.TRACE_CAD_MESH_SCOPE_UNSUPPORTED === '1') {
                    console.error(
                        'TRACE_MESH_SCOPE_UNSUPPORTED_TOPOLOGY',
                        JSON.stringify({
                            nodeId: node?.id,
                            geometryNodeId: geometryNode?.id,
                            faces: topology?.faces?.map((f) => f.id),
                            storedWorkingMatrix,
                            scale: options?.workingLengthScale
                        })
                    )
                }
            }
        }
        // Absolute deflection still requires a nonempty placed support, even though its extrema
        // and maximum tolerance are unnecessary.
        if (scope.workingBoundsOnly) {
            return
        }
        const bounds = OccurrenceMeshingSettings.#resolveScopedFaceBounds(topology?.faces ?? [], options ?? {})
        if (globalThis.process?.env?.TRACE_CAD_MESH_SCOPE_OCCURRENCES === '1') {
            const occurrenceBox = {
                min: [Infinity, Infinity, Infinity],
                max: [-Infinity, -Infinity, -Infinity]
            }
            OccurrenceMeshingSettings.#accumulateTopologyBounds(occurrenceBox, topology, matrix, bounds.box, options ?? {})
            console.error(
                'TRACE_MESH_SCOPE_OCCURRENCE',
                JSON.stringify({
                    nodeId: node?.id,
                    nodeName: node?.name,
                    nodeKind: node?.kind,
                    geometryNodeId: geometryNode?.id,
                    geometryNodeName: geometryNode?.name,
                    box: occurrenceBox,
                    matrix
                })
            )
        }
        if (scope.pendingSourcePlacements && (OccurrenceMeshingSettings.#activeFaceBoundsCache || !MeshPlacement.isIdentity(matrix))) {
            scope.pendingSourcePlacements.push({ topology, matrix, bounds })
        } else {
            OccurrenceMeshingSettings.#accumulateTopologyBounds(scope.box, topology, matrix, bounds.box, options ?? {})
        }
        scope.gap = Math.max(scope.gap, bounds.gap)
    }

    /**
     * Accumulates one topology bounding box after applying a placement matrix.
     *
     * @param {{min: number[], max: number[]}} target Target aggregate box.
     * @param {object} topology Cached topology.
     * @param {number[][]} matrix Placement matrix.
     * @param {{min: number[], max: number[]}} sourceBox Unplaced extrema of this representation.
     * @param {{computedPointProjectionCache?: Map<string, number[]>}} [options={}] Caller-owned exact point-projection cache.
     * @returns {void}
     * @private
     */
    static #accumulateTopologyBounds(target, topology, matrix, sourceBox, options = {}) {
        if (!MeshPlacement.isIdentity(matrix) && PlacedTopologyBounds.shouldUsePlacedTopologyBounds(topology)) {
            const placedBox = PlacedTopologyBounds.resolvePlacedTopologyBounds(topology, matrix, options)
            if (Number.isFinite(placedBox.min[0])) {
                PlacedBounds.accumulateMeshingScopeBox(target, placedBox)
                return
            }
        }

        if (!Number.isFinite(sourceBox.min[0])) {
            return
        }

        for (const x of [sourceBox.min[0], sourceBox.max[0]]) {
            for (const y of [sourceBox.min[1], sourceBox.max[1]]) {
                for (const z of [sourceBox.min[2], sourceBox.max[2]]) {
                    PlacedBounds.accumulateBoundsPoint(target, AffineTransform.point([x, y, z], matrix))
                }
            }
        }
    }
}
