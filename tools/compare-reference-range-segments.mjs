import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../src/api/step-importer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from './lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/**
 * Converts one finite JavaScript number to its exact IEEE-754 bit pattern.
 *
 * @param {number} value Number to inspect.
 * @returns {string} Zero-padded hexadecimal bit pattern.
 */
function numberBits(value) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    return view.getBigUint64(0).toString(16).padStart(16, '0')
}

/**
 * Loads the local diagnostic reference importer.
 *
 * @returns {Promise<object>} Initialized reference importer.
 */
async function loadReferenceImporter() {
    const modulePath = path.resolve(REFERENCE_DIAGNOSTIC_MODULE)
    const importerFactory = require(modulePath)
    return importerFactory({
        locateFile: (targetPath) => path.join(path.dirname(modulePath), targetPath)
    })
}

/**
 * Parses one positive integer command-line option.
 *
 * @param {string} name Option name without the `--` prefix.
 * @returns {number} Parsed positive integer.
 */
function parsePositiveIntegerOption(name) {
    const prefix = `--${name}=`
    const argument = process.argv.find((value) => value.startsWith(prefix))
    const parsed = Number.parseInt(argument?.slice(prefix.length) ?? '', 10)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Compares reference and SRC range-splitter segment samples for one face pair.
 *
 * @param {string} filePath STEP file path.
 * @param {number} outputFaceId One-based reference output-face identifier.
 * @param {number} srcFaceId SRC STEP face entity identifier.
 * @returns {Promise<object>} Exact range and first-divergence diagnostics.
 */
async function compareReferenceRangeSegments(filePath, outputFaceId, srcFaceId) {
    const bytes = new Uint8Array(await fs.readFile(path.resolve(filePath)))
    const referenceImporter = await loadReferenceImporter()
    const referenceResult = referenceImporter.ReadStepFileWithTrace(bytes, null, {
        recordOutputFaces: true,
        outputFaceIds: [outputFaceId]
    })
    const referenceFace = referenceResult?.trace?.faces?.[0]

    process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = String(srcFaceId)
    process.env.DEBUG_RANGE_SEGMENTS = '1'
    await ReadStepFile(bytes, null)
    const srcTriangulation = globalThis.__rationalReplayDebugResult?.triangulation
    const srcRange = srcTriangulation?.rangeScale
    const referenceSegments = referenceFace?.rangeSplitterSegments ?? []
    const srcSegments = srcRange?.rangeSegments ?? []
    let firstDifference = null
    for (let index = 0; index < Math.min(referenceSegments.length, srcSegments.length); index += 1) {
        const referenceSegment = referenceSegments[index]
        const srcSegment = srcSegments[index]
        if (
            referenceSegment.axis !== srcSegment.axis ||
            referenceSegment.sampleIndex !== srcSegment.index ||
            numberBits(referenceSegment.distance) !== numberBits(srcSegment.distance)
        ) {
            firstDifference = {
                index,
                reference: referenceSegment,
                src: srcSegment,
                distanceBits: {
                    reference: numberBits(referenceSegment.distance),
                    src: numberBits(srcSegment.distance)
                }
            }
            break
        }
    }

    return {
        outputFaceId,
        srcFaceId,
        referenceFaceKeys: Object.keys(referenceFace ?? {}),
        referenceClassifierWires: referenceFace?.classifierWires ?? [],
        referenceClassifierRangeMin: referenceFace?.classifierRangeMin ?? null,
        referenceClassifierRangeMax: referenceFace?.classifierRangeMax ?? null,
        referenceRangeSplitterRangeMin: referenceFace?.rangeSplitterRangeMin ?? null,
        referenceRangeSplitterRangeMax: referenceFace?.rangeSplitterRangeMax ?? null,
        referenceSurfaceNodes: referenceFace?.surfaceNodes ?? [],
        referenceAcceptedSurfaceNodes: referenceFace?.acceptedSurfaceNodes ?? [],
        referenceSurfaceNodeDecisions: referenceFace?.surfaceNodeDecisions ?? [],
        referenceSurfaceNodeReplay: referenceFace?.surfaceNodeReplay ?? [],
        referencePreControlUvNodes: referenceFace?.preControlUvNodes ?? [],
        referencePreControlTriangles: referenceFace?.preControlTriangles ?? [],
        reference: {
            length: referenceFace?.rangeSplitterLength,
            lengthBits: (referenceFace?.rangeSplitterLength ?? []).map(numberBits),
            delta: referenceFace?.rangeSplitterDelta,
            deltaBits: (referenceFace?.rangeSplitterDelta ?? []).map(numberBits),
            segmentCount: referenceSegments.length
        },
        src: {
            length: [srcRange?.gridLengthU, srcRange?.gridLengthV],
            lengthBits: [srcRange?.gridLengthU, srcRange?.gridLengthV].map(numberBits),
            delta: [srcRange?.gridStepU, srcRange?.gridStepV],
            deltaBits: [srcRange?.gridStepU, srcRange?.gridStepV].map(numberBits),
            segmentCount: srcSegments.length
        },
        firstControlReplay: {
            reference: (referenceFace?.controlIterationTriangulations?.[0]?.replaySteps ?? []).slice(0, 2).map((step) => ({
                uv: step.uv,
                uvBits: step.uv.map(numberBits),
                scaledUv: step.scaledUv,
                scaledUvBits: step.scaledUv.map(numberBits),
                outcome: step.outcome
            })),
            src: (srcTriangulation?.controlIterationTriangulations?.[0]?.replayOutcomes ?? []).slice(0, 2).map((step) => ({
                uv: step.uv,
                uvBits: step.uv.map(numberBits),
                scaledUv: step.replayDetails?.containmentAttempts?.[0]?.point,
                scaledUvBits: (step.replayDetails?.containmentAttempts?.[0]?.point ?? []).map(numberBits),
                outcome: step.outcome
            }))
        },
        referenceControlReplaySteps: (referenceFace?.controlIterationTriangulations ?? []).flatMap((iteration) => iteration?.replaySteps ?? []),
        srcControlDecisions: srcTriangulation?.controlNodeDecisions ?? [],
        referenceControlIterations: (referenceFace?.controlIterationTriangulations ?? []).map((iteration) => ({
            keys: Object.keys(iteration ?? {}),
            iteration: iteration?.iteration ?? null,
            positionCount: iteration?.positions?.length ?? iteration?.uvNodes?.length ?? null,
            triangleCount: (iteration?.indices?.length ?? iteration?.triangles?.length ?? 0) / 3,
            replayStepCount: iteration?.replaySteps?.length ?? 0
        })),
        srcControlIterations: (srcTriangulation?.controlIterationTriangulations ?? []).map((iteration) => ({
            keys: Object.keys(iteration ?? {}),
            iteration: iteration?.iteration ?? null,
            positionCount: iteration?.positions?.length ?? null,
            triangleCount: (iteration?.indices?.length ?? 0) / 3,
            replayStepCount: iteration?.replayOutcomes?.length ?? 0
        })),
        srcPreControlPositions: srcTriangulation?.preControlPositions ?? [],
        srcPreControlIndices: srcTriangulation?.preControlIndices ?? [],
        srcPreControlInteriorUvs: srcTriangulation?.preControlInteriorUvs ?? [],
        srcPreControlReplay: srcTriangulation?.preControlReplay ?? [],
        srcBoundaryChains: (globalThis.__rationalReplayDebugResult?.rawEdgeSampleChains ?? []).map((chain) => ({
            keys: Object.keys(chain ?? {}),
            edgeId: chain?.edge?.id ?? chain?.edgeId ?? null,
            samples: (chain?.samples ?? []).map((sample) => ({ parameter: sample.parameter, uv: sample.uv })),
            pcurve: chain?.samples?.find((sample) => sample?.pcurve)?.pcurve ?? null
        })),
        firstDifference
    }
}

const filePath = process.argv[2]
const outputFaceId = parsePositiveIntegerOption('output-face')
const srcFaceId = parsePositiveIntegerOption('src-face')
if (!filePath || outputFaceId === 0 || srcFaceId === 0) {
    throw new Error('Usage: node tools/compare-reference-range-segments.mjs <step-file> --output-face=<one-based-id> --src-face=<entity-id>')
}

console.log(JSON.stringify(await compareReferenceRangeSegments(filePath, outputFaceId, srcFaceId), null, 2))
