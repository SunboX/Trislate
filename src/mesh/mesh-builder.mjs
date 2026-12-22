import { hasDiagnosticFlag } from '../runtime/diagnostic-environment.mjs'
import { WorkingSurfaceBounds } from './bounds/working.mjs'
import { PlanarTopology } from '../brep/topology/index.mjs'
import { CompositeWireVertices } from '../brep/topology/wires/composite-wire-vertices.mjs'
import { AuxiliaryRepresentationBounds } from './bounds/auxiliary-representation.mjs'
import { PlanarToleranceCache } from './sampler/planar/transferred-tolerances.mjs'
import { ValidatedCylinderFace } from './sampler/cylinder/validated-cylinder-face.mjs'
import { SurfaceSampler } from './sampler/core.mjs'
import { OccurrenceMeshingSettings } from './settings/occurrence-settings.mjs'
import { OccurrenceMeshJobs } from './jobs/node-jobs.mjs'
import { withMeshEvaluationScope } from './mesh-evaluation-scope.mjs'
import { prepareCylinderAdjacentWireTolerances } from './sampler/cylinder/adjacent-wire-tolerances.mjs'
import { LengthUnitUtils } from './settings/length-unit-utils.mjs'
import { validateStepMeshingParameters } from './settings/step-meshing-parameters.mjs'

/** Builds STEP mesh lookups through the serial or parallel pipeline. */
export class StepMeshBuilder {
    static #MESH_PROGRESS_REPORT_INTERVAL_MS = 500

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
        context.progressReporter.reportPhase('Sampling mesh faces')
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
        context.progressReporter.finish()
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

        context.progressReporter.reportPhase('Sampling mesh faces')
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

        context.progressReporter.finish()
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
        CompositeWireVertices.healWireVertices(topologyFaces, transferSettings)
        prepareCylinderAdjacentWireTolerances(topologyFaces, transferSettings, ValidatedCylinderFace.retainFace)
        const representationLinks = AuxiliaryRepresentationBounds.indexRepresentationLinks(stepDocument)
        const progressCallback = typeof options?.onProgress === 'function' ? options.onProgress : null
        const progressReporter = StepMeshBuilder.#createMeshProgressReporter(
            progressCallback,
            progressCallback ? StepMeshBuilder.#countRenderableFaceSamples(nodes, topologyCache) : 0
        )
        progressReporter.reportPhase('Preparing mesh settings')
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

    /**
     * Creates a throttled mesh progress reporter.
     *
     * @param {unknown} onProgress Candidate callback.
     * @param {number} totalFaces Total face sampling work units.
     * @returns {{reportPhase: function(string): void, completeFace: function(object): void, finish: function(): void}} Progress reporter.
     * @private
     */
    static #createMeshProgressReporter(onProgress, totalFaces) {
        const callback = typeof onProgress === 'function' ? onProgress : null
        const resolvedTotalFaces = Math.max(Math.floor(Number(totalFaces) || 0), 0)
        let completedFaces = 0
        let lastReportMs = 0

        /**
         * Reports a progress event when a callback is available.
         *
         * @param {string} message Visible status message.
         * @param {boolean} force Whether to bypass throttling.
         * @param {object} extra Additional event fields.
         * @returns {void}
         */
        function report(message, force = false, extra = {}) {
            if (!callback) {
                return
            }

            const nowMs = Date.now()
            if (!force && nowMs - lastReportMs < StepMeshBuilder.#MESH_PROGRESS_REPORT_INTERVAL_MS && completedFaces < resolvedTotalFaces) {
                return
            }

            lastReportMs = nowMs
            callback({
                stage: 'mesh',
                state: completedFaces >= resolvedTotalFaces && resolvedTotalFaces > 0 ? 'finish' : 'progress',
                progress: resolvedTotalFaces > 0 ? completedFaces / resolvedTotalFaces : 1,
                completedFaces,
                totalFaces: resolvedTotalFaces,
                message,
                ...extra
            })
        }

        return {
            /**
             * Reports the phase.
             * @param {string} message Message used by the operation.
             * @returns {void}
             */
            reportPhase(message) {
                report(message, true)
            },
            /**
             * Computes complete face for mesh builder.
             * @param {object} face Transferred face or face occurrence being processed with `id`.
             * @returns {void}
             */
            completeFace(face) {
                completedFaces = Math.min(completedFaces + 1, resolvedTotalFaces)
                report(`Meshed ${completedFaces} of ${resolvedTotalFaces} faces`, false, { faceId: face?.id ?? null })
            },
            /**
             * Completes the current phase.
             * @returns {void}
             */
            finish() {
                completedFaces = resolvedTotalFaces
                report('Finished mesh lookup', true)
            }
        }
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
