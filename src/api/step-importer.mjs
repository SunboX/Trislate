import { StepEntityLinker } from '../step/linker.mjs'
import { ImportResultWriter } from '../serialize/result-writer.mjs'
import { StandaloneLineWriter } from '../serialize/triangulation-export.mjs'
import { StepMeshBuilder, conversionFactorBetweenUnits } from '../mesh/mesh-builder.mjs'
import { StepMeshingScope } from '../brep/transfer/step-meshing-scope.mjs'
import { SemanticDocumentBuilder } from '../assembly/semantic-builder/core.mjs'
import { parseStep } from '../step/parser.mjs'
import { MeshJobDispatch } from '../mesh/jobs/browser-runner.mjs'
import { readStepMeshingParameters, StepMeshingParameterError } from '../mesh/settings/length-unit-utils.mjs'

/** @import { StepReadOptions } from './types.mjs' */

// Mesh attributes whose emitted components must all be finite.
const CHECKED_MESH_ATTRIBUTES = ['position', 'normal', 'surfaceNormal']

// Share of an import that is over when a stage ends, measured as processor time with 117 component models from circuit boards.
// See docs/plans/2026-12-24-import-progress-1.3.0.md.
const STAGE_ENDS = { decode: 0.001, parse: 0.02, link: 0.03, semantic: 0.04, mesh: 0.995, serialize: 1 }

/**
 * Compatibility wrapper that implements the public importer instance API.
 */
export class StepImporter {
    /**
     * Reads a STEP payload and returns the public JSON result shape.
     *
     * @param {string|ArrayBuffer|ArrayBufferView} buffer STEP text or bytes.
     * @param {?object} [params=null] Meshing and import overrides.
     * @param {StepReadOptions|null} [options=null] Runtime and optional geometry output settings.
     * @returns {Promise<import('./types.mjs').ImportResult>} Same result and failure contract as `ReadStepFile`.
     */
    async read(buffer, params = null, options = null) {
        return ReadStepFile(buffer, params, options)
    }
}

/**
 * Parses, links, semantically resolves, and meshes a STEP payload.
 *
 * @param {string|ArrayBuffer|ArrayBufferView} buffer STEP text, a complete byte buffer, or a view of the relevant byte range.
 * @param {object|null} [params=null] Ordered output unit, deflection mode, linear deflection, and angular deflection.
 * @param {StepReadOptions|null} [options=null] Recovery, mesh execution, progress, and optional geometry output.
 * @returns {Promise<import('./types.mjs').ImportResult>} Geometry and hierarchy, or `success: false` if no shape transfers or the import fails.
 * @throws {Error} Rejects if an option cannot be converted or a meshing parameter fails validation.
 */
export async function ReadStepFile(buffer, params = null, options = null) {
    const parameters = readStepMeshingParameters(params)
    if (isEmptyBuffer(buffer)) {
        return { success: false }
    }

    try {
        const shouldReportProgress = typeof options?.onProgress === 'function'
        const progress = createProgressReporter(options?.onProgress)
        progress({ stage: 'decode', state: 'start', progress: 0, message: 'Decoding STEP payload' })
        const source = decodeBuffer(buffer)
        if (source.length === 0) {
            return { success: false }
        }
        progress({ stage: 'decode', state: 'finish', progress: STAGE_ENDS.decode, message: 'Decoded STEP payload' })
        progress({ stage: 'parse', state: 'start', progress: STAGE_ENDS.decode, message: 'Parsing STEP entities' })
        const recoveryOptions = { recover: options?.recover !== false }
        const parsed = parseStep(source, recoveryOptions)
        progress({ stage: 'parse', state: 'finish', progress: STAGE_ENDS.parse, message: 'Parsed STEP entities' })
        progress({ stage: 'link', state: 'start', progress: STAGE_ENDS.parse, message: 'Linking STEP references' })
        // The progress callback receives only stage metadata. The parser still owns every argument list.
        const linked = StepEntityLinker.linkForRead(parsed, recoveryOptions, true)
        progress({ stage: 'link', state: 'finish', progress: STAGE_ENDS.link, message: 'Linked STEP references' })
        progress({ stage: 'semantic', state: 'start', progress: STAGE_ENDS.link, message: 'Building semantic document' })
        const semanticDocument = SemanticDocumentBuilder.build(linked, parameters.linearUnit)
        progress({ stage: 'semantic', state: 'finish', progress: STAGE_ENDS.semantic, message: 'Built semantic document' })
        if (!hasTransferredStepShape(semanticDocument)) {
            return { success: false }
        }
        progress({ stage: 'mesh', state: 'start', progress: STAGE_ENDS.semantic, message: 'Meshing topology' })
        const voidFreeShapeIds = parameters.linearDeflectionType === 'absolute_value' ? null : new Set()
        const meshOptions = createMeshLookupOptions(options, shouldReportProgress, progress, voidFreeShapeIds)
        // The serial path can keep private evaluator inputs in process. Parallel
        // jobs cross a structured-clone boundary and carry their own inputs.
        const meshLookup = shouldUseParallelMeshRunner(meshOptions)
            ? await StepMeshingScope.withoutPrivateStepMeshingInputs(() => StepMeshBuilder.buildAsync(linked, semanticDocument, parameters, meshOptions))
            : StepMeshingScope.withPrivateStepMeshingInputs(() => StepMeshBuilder.build(linked, semanticDocument, parameters, meshOptions))
        progress({ stage: 'mesh', state: 'finish', progress: STAGE_ENDS.mesh, message: 'Finished meshing topology' })
        progress({ stage: 'serialize', state: 'start', progress: STAGE_ENDS.mesh, message: 'Serializing import result' })
        const positionScale = conversionFactorBetweenUnits(
            semanticDocument?.units?.length?.name ?? 'millimeter',
            parameters.linearUnit
        )
        const result = ImportResultWriter.write(semanticDocument, meshLookup, {
            positionScale,
            voidFreeShapeIds,
            openShellEntities: options?.includeOpenShellFlags === true ? linked.entities : undefined
        })
        if (options?.includeWires === true) {
            const lines = StandaloneLineWriter.collect(linked, semanticDocument, parameters, meshLookup)
            if (lines.length) {
                result.lines = lines
            }
        }
        // Indexed triangulation accumulates normals in float storage. Extreme
        // but finite STEP coordinates can overflow it, and occurrence transforms
        // can likewise overflow double positions. Do not publish poisoned buffers
        // as a successful import or silently replace the geometry with zeroes.
        if (!hasFiniteStepGeometry(result)) {
            return { success: false, error: 'STEP meshing produced non-finite position or normal values.' }
        }
        const diagnostics = [...(linked.diagnostics ?? []), ...(semanticDocument.diagnostics ?? [])]
        if (diagnostics.length > 0) {
            result.diagnostics = diagnostics
        }
        progress({ stage: 'serialize', state: 'finish', progress: STAGE_ENDS.serialize, message: 'Import complete' })
        return result
    } catch (error) {
        if (error instanceof StepMeshingParameterError) {
            throw error
        }
        if (globalThis.process?.env?.TRACE_CAD_IMPORT_FAILURE === '1') {
            console.error('TRACE_IMPORT_FAILURE', error)
        }
        return { success: false }
    }
}

/**
 * Meshing requires a root shape. A product can supply a shape definition or describe assembly occurrences,
 * including an assembly whose compound has no children.
 * @param {object} document Transferred semantic graph with reachable occurrences and definitions.
 * @returns {boolean} Whether the document contains a shape representation.
 */
function hasTransferredStepShape(document) {
    for (const node of document.nodes.values()) {
        if (node.representation || node.kind === 'assembly') {
            return true
        }
    }
    return false
}

/**
 * Checks exported coordinates after meshing, placement, and output-unit conversion.
 * @param {object} result Serialized STEP result.
 * @returns {boolean} Whether all emitted position and normal components are finite.
 * @private
 */
function hasFiniteStepGeometry(result) {
    for (const mesh of result.meshes ?? []) {
        for (let attribute = 0; attribute < CHECKED_MESH_ATTRIBUTES.length; attribute += 1) {
            if (!hasFiniteValues(mesh.attributes?.[CHECKED_MESH_ATTRIBUTES[attribute]]?.array ?? [])) {
                return false
            }
        }
    }
    for (const line of result.lines ?? []) {
        if (!hasFiniteValues(line.attributes.position.array)) {
            return false
        }
    }
    return true
}

/**
 * Tests every element of an attribute buffer in index order without allocating an iterator.
 * @param {ArrayLike<number>} values Typed or ordinary attribute array.
 * @returns {boolean} Whether all elements are finite numbers.
 * @private
 */
function hasFiniteValues(values) {
    for (let index = 0; index < values.length; index += 1) {
        const value = values[index]
        // Number.isFinite() spelled as comparisons, so a component is not boxed for a builtin call:
        // only a number can pass, and a finite number is the only one whose difference with itself is zero.
        if (typeof value !== 'number' || value - value !== 0) {
            return false
        }
    }
    return true
}

/**
 * Builds mesh lookup options without changing the serial default path.
 *
 * @param {object|null} options Runtime import options.
 * @param {boolean} shouldReportProgress Whether mesh progress should be bridged.
 * @param {function(object): void} progress Top-level progress reporter.
 * @param {Set<number>|null} voidFreeShapeIds Receives free shapes omitted by relative deflection.
 * @returns {object} Mesh lookup options.
 * @private
 */
function createMeshLookupOptions(options, shouldReportProgress, progress, voidFreeShapeIds) {
    // The hierarchy writer alone knows the final occurrence location. Serial reads can
    // retain the same local indexed triangulation until that writer enumerates its nodes.
    const meshOptions = { voidFreeShapeIds, deferOccurrenceAttributes: true, includeSurfaceNormals: options?.includeSurfaceNormals === true }
    if (shouldReportProgress) {
        meshOptions.onProgress = (event) =>
            progress({
                ...event,
                progress: STAGE_ENDS.semantic + (Number(event?.progress) || 0) * (STAGE_ENDS.mesh - STAGE_ENDS.semantic)
            })
    }
    const meshJobRunner = resolveParallelMeshJobRunner(options)
    if (meshJobRunner) {
        meshOptions.parallelMesh = {
            ...(typeof options?.parallelMesh === 'object' && options.parallelMesh ? options.parallelMesh : {}),
            runMeshJobs: meshJobRunner
        }
    }

    return meshOptions
}

/**
 * Resolves the explicit or browser-worker mesh job runner for an import.
 *
 * @param {object|null} options Runtime import options.
 * @returns {function|null} Mesh job runner or `null`.
 * @private
 */
function resolveParallelMeshJobRunner(options) {
    if (shouldUseParallelMeshRunner(options)) {
        return options.parallelMesh.runMeshJobs
    }
    if (!options?.parallelMesh) {
        return null
    }

    return MeshJobDispatch.createRunner(options.parallelMesh, typeof options.onProgress === 'function')
}

/**
 * Reports whether runtime options provide the opt-in async mesh runner.
 *
 * @param {object|null} options Runtime import or mesh options.
 * @returns {boolean} Whether async mesh jobs should be used.
 * @private
 */
function shouldUseParallelMeshRunner(options) {
    return typeof options?.parallelMesh?.runMeshJobs === 'function'
}

/**
 * Normalizes an optional progress callback.
 *
 * @param {unknown} onProgress Candidate callback.
 * @returns {function(object): void} Safe progress reporter.
 * @private
 */
function createProgressReporter(onProgress) {
    if (typeof onProgress !== 'function') {
        return () => {}
    }

    return (event) => {
        try {
            onProgress({
                ...event,
                progress: clampProgress(event?.progress)
            })
        } catch {
            // Progress callbacks are observational and must not fail the import.
        } finally {
            StepMeshingScope.observeDiagnosticEnvironment()
        }
    }
}

/**
 * Clamps a progress fraction to the inclusive `[0, 1]` range.
 *
 * @param {unknown} value Candidate progress value.
 * @returns {number} Clamped progress fraction.
 * @private
 */
function clampProgress(value) {
    const progress = Number(value)
    if (!Number.isFinite(progress)) {
        return 0
    }
    return Math.min(Math.max(progress, 0), 1)
}

/**
 * Normalizes supported STEP input types into source text.
 *
 * @private
 * @param {string|ArrayBuffer|ArrayBufferView} buffer STEP text or bytes.
 * @returns {string} Decoded STEP source text.
 */
function decodeBuffer(buffer) {
    if (typeof buffer === 'string') {
        return buffer
    }

    if (buffer instanceof Uint8Array) {
        return new TextDecoder().decode(buffer)
    }

    if (buffer instanceof ArrayBuffer) {
        return new TextDecoder().decode(new Uint8Array(buffer))
    }

    if (ArrayBuffer.isView(buffer)) {
        return new TextDecoder().decode(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength))
    }

    throw new TypeError('ReadStepFile expects STEP bytes')
}

/**
 * Reports whether a candidate STEP payload is empty.
 *
 * @private
 * @param {unknown} buffer Value supplied to {@link ReadStepFile}.
 * @returns {boolean} `true` when the payload has no content.
 */
function isEmptyBuffer(buffer) {
    if (!buffer) {
        return true
    }

    if (typeof buffer === 'string') {
        return buffer.length === 0
    }

    if (buffer instanceof Uint8Array) {
        return buffer.byteLength === 0
    }

    if (buffer instanceof ArrayBuffer) {
        return buffer.byteLength === 0
    }

    if (ArrayBuffer.isView(buffer)) {
        return buffer.byteLength === 0
    }

    return false
}
