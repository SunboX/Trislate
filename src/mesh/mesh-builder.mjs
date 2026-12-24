import { hasDiagnosticFlag } from '../runtime/data-utils.mjs'
import { WorkingSurfaceBounds } from './bounds/working.mjs'
import { PlanarTopology } from '../brep/topology/index.mjs'
import { CompositeWireVertices } from '../brep/topology/wires/wire-vertices.mjs'
import { AuxiliaryRepresentationBounds } from './bounds/placed-topology.mjs'
import { MeshingProgress } from '../brep/transfer/step-meshing-scope.mjs'
import { PlanarToleranceCache } from './sampler/planar/transferred-tolerances.mjs'
import { ValidatedCylinderFace, prepareCylinderAdjacentWireTolerances } from './sampler/cylinder/validated-face.mjs'
import { SurfaceSampler } from './sampler/core.mjs'
import { OccurrenceMeshingSettings } from './settings/occurrence-settings.mjs'
import { OccurrenceMeshJobs } from './jobs/node-jobs.mjs'
import { withMeshEvaluationScope } from './evaluation-scopes.mjs'
import { LengthUnitUtils, validateStepMeshingParameters } from './settings/length-unit-utils.mjs'

/**
 * Tells the callback of an import how much of the mesh construction is done.
 *
 * Every phase covers a fixed share of the construction. Within a phase, the completed work units decide how much of this share is
 * done. The progress therefore never decreases, and a phase with more work than expected waits at its end.
 */
class MeshProgressReporter {
    // Twenty reports per second look like a steady movement, and they take no measurable time.
    static #REPORT_INTERVAL_MS = 50
    // Share of the construction that is over at the end of each phase, measured with 117 component models from circuit boards.
    // See docs/plans/2026-12-24-import-progress-1.3.0.md.
    static #PHASES = {
        topology: { end: 0.37, message: 'Transferring faces' },
        repair: { end: 0.39, message: 'Repairing wires' },
        bounds: { end: 0.48, message: 'Measuring shapes' },
        settings: { end: 0.58, message: 'Preparing mesh settings' },
        sampling: { end: 1, message: 'Sampling mesh faces' }
    }
    #callback
    #distinctFaces = 0
    #totalFaces = 0
    #completedFaces = 0
    /** @type {Set<object>|null} Faces with a mesh that the sampler uses again for further occurrences. */
    #sampledFaces = null
    #message = ''
    #start = 0
    #end = 0
    #units = 0
    #completedUnits = 0
    #lastReportMs = 0

    /**
     * Creates the reporter of one construction.
     * @param {function(object): void} callback Progress callback of the import.
     */
    constructor(callback) {
        this.#callback = callback
    }

    /**
     * Begins the next phase and reports it at once.
     * @param {'topology'|'repair'|'bounds'|'settings'|'sampling'} name Phase, in the order of the construction.
     * @param {number} [units=0] Expected work units. Without units, the progress waits for the next phase.
     * @returns {void}
     */
    begin(name, units = 0) {
        const { end, message } = MeshProgressReporter.#PHASES[name]
        this.#start = this.#end
        this.#end = end
        this.#units = units
        this.#completedUnits = 0
        this.#message = message
        this.#report()
    }

    /**
     * Counts completed work of the current phase and reports it from time to time.
     * @param {number} units Completed work units.
     * @returns {void}
     */
    advance(units) {
        this.#completedUnits += units
        if (Date.now() - this.#lastReportMs >= MeshProgressReporter.#REPORT_INTERVAL_MS) {
            this.#report()
        }
    }

    /**
     * Takes over the number of faces, which is known once the topology is complete.
     * @param {number} distinct Faces of all shapes.
     * @param {number} total Faces of all shapes, counted for every occurrence.
     * @returns {void}
     */
    setFaceCounts(distinct, total) {
        this.#distinctFaces = distinct
        this.#totalFaces = total
    }

    /**
     * Begins the sampling of the faces.
     * @param {boolean} reusesFaces Whether further occurrences use the mesh of a face again, as they do in a serial import. They
     * take no time then and do not move the progress. Parallel jobs sample all of their faces.
     * @returns {void}
     */
    beginSampling(reusesFaces) {
        this.#sampledFaces = reusesFaces ? new Set() : null
        this.begin('sampling', reusesFaces ? this.#distinctFaces : this.#totalFaces)
    }

    /**
     * Counts a face whose mesh is ready.
     * @param {object} face Sampled face, or the identifier that a mesh worker sends for it.
     * @returns {void}
     */
    completeFace(face) {
        this.#completedFaces = Math.min(this.#completedFaces + 1, this.#totalFaces)
        this.#message = `Meshed ${this.#completedFaces} of ${this.#totalFaces} faces`
        const units = this.#sampledFaces?.has(face) ? 0 : 1
        this.#sampledFaces?.add(face)
        this.advance(units)
    }

    /**
     * Reports the end of the construction.
     * @returns {void}
     */
    finish() {
        this.#completedFaces = this.#totalFaces
        this.#start = this.#end
        this.#message = 'Finished mesh lookup'
        this.#report('finish')
    }

    /**
     * Calls the callback with the current state.
     * @param {'progress'|'finish'} [state='progress'] State of the mesh stage.
     * @returns {void}
     */
    #report(state = 'progress') {
        this.#lastReportMs = Date.now()
        const share = this.#units > 0 ? Math.min(this.#completedUnits / this.#units, 1) : 0
        this.#callback({
            stage: 'mesh',
            state,
            progress: this.#start + (this.#end - this.#start) * share,
            message: this.#message,
            ...(this.#totalFaces > 0 ? { completedFaces: this.#completedFaces, totalFaces: this.#totalFaces } : {})
        })
    }
}

/** Builds STEP mesh lookups through the serial or parallel pipeline. */
export class StepMeshBuilder {
    /**
     * Builds public mesh payloads for every semantic part or instance node.
     *
     * @param {object} stepDocument Linked STEP document.
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object|null} [params] Meshing parameters.
     * @param {{onProgress?: function(object): void}|null} [options=null] Runtime callbacks.
     * @returns {Map<number, object[]>} Mesh arrays keyed by semantic node id.
     */
    static build(stepDocument, semanticDocument, params = null, options = null) {
        return withMeshEvaluationScope(
            () => StepMeshBuilder.#buildStepMeshLookupInScope(stepDocument, semanticDocument, params, options),
            LengthUnitUtils.transferUnitScale(semanticDocument?.units?.length, params?.linearUnit)
        )
    }

    /**
     * Builds public mesh payloads with an opt-in asynchronous mesh job runner.
     *
     * The runner boundary is deterministic: callers may execute jobs in any order, but returned meshes
     * are sorted by the original semantic traversal and topology-group order before serialization.
     *
     * @param {object} stepDocument Linked STEP document.
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object|null} [params] Meshing parameters.
     * @param {object|null} [options=null] Runtime callbacks and optional async mesh runner.
     * @returns {Promise<Map<number, object[]>>} Mesh arrays keyed by semantic node id.
     */
    static async buildAsync(stepDocument, semanticDocument, params = null, options = null) {
        const meshJobRunner = OccurrenceMeshJobs.resolveMeshJobRunner(options)
        if (!meshJobRunner) {
            return StepMeshBuilder.build(stepDocument, semanticDocument, params, options)
        }

        const context = withMeshEvaluationScope(
            () => StepMeshBuilder.#createStepMeshBuildContext(stepDocument, semanticDocument, params, options),
            LengthUnitUtils.transferUnitScale(semanticDocument?.units?.length, params?.linearUnit)
        )
        context.progressReporter?.beginSampling(false)
        const jobs = OccurrenceMeshJobs.collect(
            semanticDocument,
            context.nodes,
            context.positionScale,
            context.topologyCache,
            context.representationLinks,
            context.documentMeshingSettings,
            context.occurrenceMeshingSettingsByNodeId
        )
        const results = await OccurrenceMeshJobs.run(jobs, meshJobRunner, context.progressReporter)
        context.progressReporter?.finish()
        return OccurrenceMeshJobs.assembleMeshLookupFromJobResults(results)
    }

    /**
     * Builds one serial import while generated pcurves remain available to every mesh phase.
     * @param {unknown} stepDocument STEP document used by the operation.
     * @param {unknown} semanticDocument Semantic document used by the operation.
     * @param {unknown} params Params used by the operation.
     * @param {{ onProgress?: (arg0: object) => void }|null} options Optional overrides for this operation with `deferOccurrenceAttributes`.
     * @returns {Map<unknown, unknown>} STEP mesh lookup in scope.
     */
    static #buildStepMeshLookupInScope(stepDocument, semanticDocument, params, options) {
        const context = StepMeshBuilder.#createStepMeshBuildContext(stepDocument, semanticDocument, params, options)
        const meshLookup = new Map()

        context.progressReporter?.beginSampling(true)
        for (const node of context.nodes) {
            const meshingSettings = OccurrenceMeshingSettings.mergeOccurrenceMeshingSettings(
                context.documentMeshingSettings,
                context.occurrenceMeshingSettingsByNodeId.get(node.id)
            )
            const meshes = OccurrenceMeshJobs.buildMeshes(
                semanticDocument,
                node,
                context.positionScale,
                context.topologyCache,
                context.representationLinks,
                meshingSettings,
                context.progressReporter,
                options?.deferOccurrenceAttributes === true
            )
            if (meshes.length > 0) {
                meshLookup.set(node.id, meshes)
            }
        }

        context.progressReporter?.finish()
        return meshLookup
    }

    /**
     * Builds shared context for serial and async mesh lookup construction.
     *
     * @param {object} stepDocument Linked STEP document.
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object|null} params Meshing parameters.
     * @param {{onProgress?: function(object): void}|null} [options=null] Runtime callbacks.
     * @returns {object} Mesh lookup context.
     * @private
     */
    static #createStepMeshBuildContext(stepDocument, semanticDocument, params, options = null) {
        const progressReporter = typeof options?.onProgress === 'function' ? new MeshProgressReporter(options.onProgress) : null
        return MeshingProgress.observe(progressReporter && ((units) => progressReporter.advance(units)), () =>
            StepMeshBuilder.#prepareMeshBuild(stepDocument, semanticDocument, params, options, progressReporter)
        )
    }

    /**
     * Transfers the topology and resolves the meshing settings before the first face is sampled.
     *
     * @param {object} stepDocument Linked STEP document.
     * @param {object} semanticDocument Semantic/assembly document.
     * @param {object|null} params Meshing parameters.
     * @param {object|null} options Runtime callbacks and an optional mesh runner.
     * @param {MeshProgressReporter|null} progressReporter Reporter of this construction, or null when nobody listens.
     * @returns {object} Mesh lookup context.
     * @private
     */
    static #prepareMeshBuild(stepDocument, semanticDocument, params, options, progressReporter) {
        const absolute = params?.linearDeflectionType === 'absolute_value'
        // Absolute deflection constructs the mesher even for a void shape and does not need a bounding box.
        if (absolute && semanticDocument?.roots?.length) {
            validateStepMeshingParameters(params)
        }
        const positionScale =
            LengthUnitUtils.declaredScaleInMillimeters(semanticDocument?.units?.length) /
            LengthUnitUtils.scaleInMillimeters(params?.linearUnit ?? 'millimeter')
        const nodes = StepMeshBuilder.#collectSemanticNodes(semanticDocument?.roots ?? [])
        const workingUnitScale = LengthUnitUtils.transferUnitScale(semanticDocument?.units?.length, params?.linearUnit)
        // A face adds 0.1 when it is read, 0.1 for its stored curves, 0.6 for its vertex tolerances and 0.2 for its healed wires.
        progressReporter?.begin('topology', StepMeshBuilder.#countFaceEntities(stepDocument))
        // Use the requested document unit throughout transfer, topology repair and meshing.
        const topologyCache = StepMeshBuilder.#buildTopologyCache(stepDocument, nodes, {
            lengthUnitScale: workingUnitScale,
            targetLengthUnit: params?.linearUnit ?? 'millimeter'
        })
        const topologyFaces = StepMeshBuilder.#collectTopologyFaces(topologyCache)
        const modelPrecision = SurfaceSampler.resolveModelPrecisionInDocumentUnits(semanticDocument?.units?.length, workingUnitScale)
        const transferSettings = {
            lengthUnitScale: workingUnitScale,
            modelPrecision
        }
        progressReporter?.begin('repair')
        CompositeWireVertices.healWireVertices(topologyFaces, transferSettings)
        prepareCylinderAdjacentWireTolerances(topologyFaces, transferSettings, ValidatedCylinderFace.retainFace)
        const representationLinks = AuxiliaryRepresentationBounds.indexRepresentationLinks(stepDocument)
        if (progressReporter) {
            const faceSampleCount = StepMeshBuilder.#countRenderableFaceSamples(nodes, topologyCache)
            progressReporter.setFaceCounts(topologyFaces.length, faceSampleCount)
            // The bounds of every occurrence, then those of every shape in its own coordinates.
            progressReporter.begin('bounds', faceSampleCount + topologyFaces.length)
        }
        const toleranceCache = PlanarToleranceCache.createTransferredToleranceCache()
        const projectionGapCache = new Map()
        const computedPointProjectionCache = new Map()
        const projectionToleranceOptions = {
            // Source-bound traces evaluate placed faces in the original occurrence order.
            deferPlacedSourceBounds: ![
                'TRACE_MESH_SETTINGS',
                'TRACE_MESH_SCOPE_OCCURRENCES',
                'TRACE_PLACED_FACE_BOUNDS',
                'DEBUG_MESHING_SCOPES'
            ].some((name) => globalThis.process?.env?.[name] === '1'),
            toleranceCache,
            projectionGapCache,
            computedPointProjectionCache,
            pcurveBoundingFaces: topologyFaces,
            modelPrecision,
            workingLengthScale: workingUnitScale
        }
        const localBoundsByGeometryId = new Map()
        const { rootMeshingScopes, documentMeshingScope } = WorkingSurfaceBounds.withBoundsCache(projectionToleranceOptions, () => OccurrenceMeshingSettings.withFaceGapCache(() => {
            // Absolute deflection requires only a nonempty box. Build the full placed and local bounds
            // when a custom mesh runner or a geometry trace can inspect them.
            if (absolute && StepMeshBuilder.#canSkipAbsoluteShapeDimensions(params, options)) {
                const scopes = OccurrenceMeshingSettings.collectRootMeshingScopes(semanticDocument?.roots ?? [], topologyCache, representationLinks, projectionToleranceOptions, true)
                if (scopes.length && scopes.every((scope) => scope.nonVoidForAbsoluteMeshing)) {
                    return { rootMeshingScopes: scopes, documentMeshingScope: null }
                }
            }
            const rootMeshingScopes = OccurrenceMeshingSettings.collectRootMeshingScopes(
                semanticDocument?.roots ?? [],
                topologyCache,
                representationLinks,
                projectionToleranceOptions
            )
            if (!absolute) {
                for (const [index, scope] of rootMeshingScopes.entries()) {
                    // Skip empty shapes before angle validation. A null box means the bounds are unsupported.
                    // A geometric set without faces can still have valid bounds.
                    const box = scope.storedWorkingBox
                    if (box && box.min[0] > box.max[0]) {
                        options?.voidFreeShapeIds?.add(semanticDocument.roots[index].id)
                    } else {
                        validateStepMeshingParameters(params)
                    }
                }
            }
            if (globalThis.process?.env?.TRACE_CAD_MESH_SETTINGS === '1') {
                console.error(
                    'TRACE_ROOT_MESH_SETTINGS',
                    JSON.stringify(
                        rootMeshingScopes.map((scope, index) => ({
                            index,
                            nodeIds: [...scope.nodeIds],
                            geometryIds: [...scope.geometryIds],
                            faceCount: scope.faces.length,
                            box: scope.box,
                            storedWorkingBox: scope.storedWorkingBox,
                            gap: scope.gap
                        }))
                    )
                )
            }
            const documentMeshingScope = OccurrenceMeshingSettings.buildDocumentMeshingScope(topologyCache, rootMeshingScopes, projectionToleranceOptions, localBoundsByGeometryId)
            return { rootMeshingScopes, documentMeshingScope }
        }))
        // One half of a face stands for its tolerances and one half for the polygons of its edges.
        progressReporter?.begin('settings', topologyFaces.length)
        const freeShapeMeshingOptions = {
            minimumAverageDimension: 0,
            toleranceCache,
            projectionGapCache,
            computedPointProjectionCache
        }
        const documentUnitMeshingSettings = SurfaceSampler.buildMeshingSettingsForBoundingBox(
            topologyFaces,
            params,
            semanticDocument?.units?.length,
            documentMeshingScope ? OccurrenceMeshingSettings.meshingScopeFallbackBox(documentMeshingScope) : null,
            documentMeshingScope?.gap,
            { ...freeShapeMeshingOptions, skipTopologyMaps: true, workingBoundingBox: documentMeshingScope?.storedWorkingBox }
        )
        const documentOptions = {
            ...projectionToleranceOptions,
            workingBoundingBox: documentMeshingScope?.localWorkingBox,
            // Mesh each root independently. Build aggregate maps only if a renderable node has no root owner.
            skipTopologyMaps: OccurrenceMeshingSettings.hasCompleteOccurrenceMeshingCoverage(nodes, topologyCache, rootMeshingScopes)
        }
        const documentBounds = documentMeshingScope && OccurrenceMeshingSettings.resolveDocumentFaceBounds(
            topologyFaces,
            localBoundsByGeometryId,
            projectionToleranceOptions,
            documentMeshingScope.localWorkingBox,
            projectionToleranceOptions.deferPlacedSourceBounds
        )
        const documentMeshingSettings = OccurrenceMeshingSettings.attachDocumentMeshingSettings(
            SurfaceSampler.buildMeshingSettingsForBoundingBox(
                topologyFaces,
                params,
                semanticDocument?.units?.length,
                documentBounds ? OccurrenceMeshingSettings.meshingScopeFallbackBox(documentBounds, documentOptions.workingBoundingBox) : null,
                documentBounds?.gap,
                documentOptions
            ),
            documentUnitMeshingSettings
        )
        if (options?.includeSurfaceNormals === true) {
            documentMeshingSettings.includeSurfaceNormals = true
        }
        const occurrenceMeshingSettingsByNodeId = OccurrenceMeshingSettings.buildRootMeshingSettingsByNodeId(
            rootMeshingScopes,
            params,
            semanticDocument?.units?.length,
            freeShapeMeshingOptions,
            { byGeometryId: localBoundsByGeometryId, document: documentBounds }
        )
        if (typeof process !== 'undefined' && process?.env?.DEBUG_MESHING_SCOPES === '1') {
            console.error(
                'DEBUG_MESHING_SCOPES',
                JSON.stringify({
                    roots: semanticDocument?.roots?.map((root) => ({ id: root?.id, name: root?.name })) ?? [],
                    scopes: rootMeshingScopes.map((scope) => ({
                        nodeIds: [...scope.nodeIds],
                        geometryIds: [...scope.geometryIds],
                        box: scope.box,
                        gap: scope.gap
                    })),
                    documentScope: documentMeshingScope,
                    documentSettings: documentMeshingSettings
                })
            )
        }

        return {
            positionScale,
            nodes,
            topologyCache,
            representationLinks,
            progressReporter,
            documentMeshingSettings,
            occurrenceMeshingSettingsByNodeId
        }
    }

    /**
     * Custom mesh jobs expose the dimensions as data. Geometry diagnostics may also read or trace the complete bounds walk.
     * @param {object} params Already validated absolute public meshing parameters.
     * @param {object|null} options Import callbacks or a custom runner.
     * @returns {boolean} Whether this private meshing pass only observes mesh model construction's nonvoid test.
     */
    static #canSkipAbsoluteShapeDimensions(params, options) {
        if (!Number.isFinite(params.linearDeflection) || params.linearDeflection <= 0 ||
            !Number.isFinite(params.angularDeflection) || OccurrenceMeshJobs.resolveMeshJobRunner(options)) {
            return false
        }
        return !hasDiagnosticFlag('TRACE_')
    }

    /**
     * Flattens the semantic node graph into a stable traversal order.
     *
     * @param {object[]} roots Root semantic nodes.
     * @returns {object[]} Reachable semantic nodes.
     * @private
     */
    static #collectSemanticNodes(roots) {
        const nodes = []
        const visited = new Set()

        /**
         * Computes visit for mesh builder.
         * @param {object} node Input node supplying `reference`, `children`.
         * @returns {void}
         */
        function visit(node) {
            if (!node || visited.has(node)) {
                return
            }

            visited.add(node)
            nodes.push(node)
            for (const child of node.children ?? []) {
                visit(child)
            }
            if (node.reference) {
                visit(node.reference)
            }
        }

        for (const root of roots) {
            visit(root)
        }

        return nodes
    }

    /**
     * Builds topology caches for every reachable renderable geometry node.
     *
     * Cache every reachable part/reference topology up front so free-shape meshing scopes can reuse
     * owner maps while computing deflection from their placed occurrence bounds.
     *
     * @param {object} stepDocument Linked STEP document.
     * @param {object[]} nodes Reachable semantic nodes.
     * @param {object} transferOptions Working-unit transfer controls.
     * @returns {Map<number, object>} Cached topologies keyed by geometry-node id.
     * @private
     */
    static #buildTopologyCache(stepDocument, nodes, transferOptions) {
        const cache = new Map()
        let topologyDocumentInputs = null

        for (const node of nodes ?? []) {
            if (node?.kind !== 'part' && node?.kind !== 'instance' && node?.kind !== 'assembly') {
                continue
            }

            const geometryNode = node.reference ?? node
            if (!geometryNode?.representation || cache.has(geometryNode.id)) {
                continue
            }

            topologyDocumentInputs ??= PlanarTopology.createDocumentInputs(stepDocument)
            cache.set(
                geometryNode.id,
                PlanarTopology.build(stepDocument, geometryNode.representation, {
                    ...transferOptions,
                    topologyDocumentInputs: geometryNode.shapeTransferLinks
                        ? { ...topologyDocumentInputs, representationLinks: geometryNode.shapeTransferLinks }
                        : topologyDocumentInputs
                })
            )
        }

        return cache
    }

    /**
     * Flattens every cached topology face into one document-scoped meshing input set.
     *
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @returns {object[]} Aggregated supported faces.
     * @private
     */
    static #collectTopologyFaces(topologyCache) {
        const faces = []
        for (const topology of topologyCache.values()) {
            faces.push(...(topology?.faces ?? []))
        }
        return faces
    }

    /**
     * Counts the faces of a file before their transfer. This only scales the progress, so faces outside of the meshed shapes may count.
     * @param {object} stepDocument Linked STEP document.
     * @returns {number} Number of face entities.
     */
    static #countFaceEntities(stepDocument) {
        let count = 0
        for (const { name } of stepDocument?.entities?.values() ?? []) {
            if (name === 'ADVANCED_FACE' || name === 'FACE_SURFACE') {
                count += 1
            }
        }
        return count
    }

    /**
     * Counts face samples that will be replayed while building the mesh lookup.
     *
     * @param {object[]} nodes Reachable semantic nodes.
     * @param {Map<number, object>} topologyCache Cached topologies keyed by geometry-node id.
     * @returns {number} Total number of face sampling operations.
     * @private
     */
    static #countRenderableFaceSamples(nodes, topologyCache) {
        let count = 0
        for (const node of nodes ?? []) {
            if (node?.kind !== 'part' && node?.kind !== 'instance' && node?.kind !== 'assembly') {
                continue
            }

            const geometryNode = node.reference ?? node
            const topology = topologyCache.get(geometryNode?.id)
            for (const group of topology?.groups ?? []) {
                count += group?.faces?.length ?? 0
            }
        }
        return count
    }
}

/**
 * Converts a scalar between two supported linear units.
 *
 * @param {string} sourceUnitName Source unit label.
 * @param {string} targetUnitName Target unit label.
 * @returns {number} Multiplicative factor that converts source-unit values into target-unit values.
 * @private
 */
export function conversionFactorBetweenUnits(sourceUnitName, targetUnitName) {
    return LengthUnitUtils.conversionFactor(sourceUnitName, targetUnitName)
}
