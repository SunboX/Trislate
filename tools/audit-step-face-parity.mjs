import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../src/api/step-importer.mjs'
import { compareFaceParity, summarizeFaceParityFace } from './lib/face-parity.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from './lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const wasmImporterFactory = require(REFERENCE_MODULE)

/**
 * Flattens serialized mesh faces while retaining their mesh and local face indexes.
 *
 * @param {object} result Importer result.
 * @returns {{meshIndex: number, meshName: string, faceIndex: number, mesh: object, face: object, summary: object}[]} Ordered face records.
 */
function buildFaceRecords(result) {
    const records = []
    for (let meshIndex = 0; meshIndex < (result?.meshes?.length ?? 0); meshIndex += 1) {
        const mesh = result.meshes[meshIndex]
        for (let faceIndex = 0; faceIndex < (mesh?.brep_faces?.length ?? 0); faceIndex += 1) {
            const face = mesh.brep_faces[faceIndex]
            records.push({
                meshIndex,
                meshName: mesh?.name ?? '',
                faceIndex,
                mesh,
                face,
                summary: summarizeFaceParityFace(mesh, face)
            })
        }
    }
    return records
}

/**
 * Extracts one serialized face span into a compact local-index mesh.
 *
 * @param {{mesh: object, face: object}} record Face record.
 * @returns {{positions: number[][], indices: number[]}} Face-local mesh.
 */
function buildLocalFaceMesh(record) {
    const sourcePositions = record.mesh?.attributes?.position?.array ?? []
    const sourceIndices = record.mesh?.index?.array ?? []
    const start = (record.face?.first ?? 0) * 3
    const end = ((record.face?.last ?? -1) + 1) * 3
    const localIndexBySourceIndex = new Map()
    const positions = []
    const indices = []
    for (let sourceOffset = start; sourceOffset < end; sourceOffset += 1) {
        const sourceIndex = sourceIndices[sourceOffset]
        let localIndex = localIndexBySourceIndex.get(sourceIndex)
        if (localIndex === undefined) {
            localIndex = positions.length
            localIndexBySourceIndex.set(sourceIndex, localIndex)
            const positionOffset = sourceIndex * 3
            positions.push([sourcePositions[positionOffset], sourcePositions[positionOffset + 1], sourcePositions[positionOffset + 2]])
        }
        indices.push(localIndex)
    }
    return { positions, indices }
}

/**
 * Compares two face-local meshes after nearest-coordinate vertex mapping.
 *
 * @param {{positions: number[][], indices: number[]}} srcMesh SRC local mesh.
 * @param {{positions: number[][], indices: number[]}} wasmMesh Reference local mesh.
 * @returns {{maximumPointDistance: number, meanPointDistance: number, maximumPointDelta: number[], mappedTriangleMismatchCount: number, mappedSrcOnlyTriangles: string[], wasmOnlyTriangles: string[]}} Compact graph and coordinate deltas.
 */
function compareLocalFaceMeshes(srcMesh, wasmMesh) {
    const wasmIndexBySrcIndex = []
    const pointDeltas = []
    let maximumPointDistance = 0
    let maximumPointDelta = [0, 0, 0]
    for (const srcPosition of srcMesh.positions) {
        let nearestIndex = -1
        let nearestDistance = Infinity
        let nearestDelta = [0, 0, 0]
        for (let wasmIndex = 0; wasmIndex < wasmMesh.positions.length; wasmIndex += 1) {
            const wasmPosition = wasmMesh.positions[wasmIndex]
            const delta = srcPosition.map((value, axis) => value - wasmPosition[axis])
            const distance = Math.hypot(...delta)
            if (distance < nearestDistance) {
                nearestIndex = wasmIndex
                nearestDistance = distance
                nearestDelta = delta
            }
        }
        wasmIndexBySrcIndex.push(nearestIndex)
        pointDeltas.push(nearestDistance)
        if (nearestDistance > maximumPointDistance) {
            maximumPointDistance = nearestDistance
            maximumPointDelta = nearestDelta
        }
    }

    const wasmTriangles = buildUndirectedTriangleKeys(wasmMesh.indices)
    const mappedSrcTriangles = buildUndirectedTriangleKeys(srcMesh.indices.map((index) => wasmIndexBySrcIndex[index]))
    const mappedSrcOnlyTriangles = [...mappedSrcTriangles].filter((key) => !wasmTriangles.has(key))
    const wasmOnlyTriangles = [...wasmTriangles].filter((key) => !mappedSrcTriangles.has(key))

    return {
        maximumPointDistance,
        meanPointDistance: pointDeltas.reduce((sum, value) => sum + value, 0) / Math.max(pointDeltas.length, 1),
        maximumPointDelta,
        mappedTriangleMismatchCount: mappedSrcOnlyTriangles.length + wasmOnlyTriangles.length,
        mappedSrcOnlyTriangles,
        wasmOnlyTriangles
    }
}

/**
 * Builds orientation-independent triangle keys.
 *
 * @param {number[]} indices Triangle index array.
 * @returns {Set<string>} Unique undirected triangle keys.
 */
function buildUndirectedTriangleKeys(indices) {
    const keys = new Set()
    for (let index = 0; index < indices.length; index += 3) {
        keys.add([indices[index], indices[index + 1], indices[index + 2]].sort((left, right) => left - right).join(':'))
    }
    return keys
}

/**
 * Lists rounded boundary vertices present on only one side of a face comparison.
 *
 * @param {string} firstKey First boundary key.
 * @param {string} secondKey Second boundary key.
 * @returns {string[]} Boundary vertices present only in the first key.
 */
function subtractBoundaryKeys(firstKey, secondKey) {
    const secondVertices = new Set(secondKey ? secondKey.split('|') : [])
    return (firstKey ? firstKey.split('|') : []).filter((vertex) => !secondVertices.has(vertex))
}

/**
 * Lists rounded boundary vertices whose multiplicity exceeds the second boundary key.
 *
 * @param {string} firstKey First boundary key.
 * @param {string} secondKey Second boundary key.
 * @returns {string[]} Boundary vertices repeated more often in the first key.
 */
function subtractBoundaryKeyMultiplicity(firstKey, secondKey) {
    const remainingCounts = new Map()
    for (const vertex of secondKey ? secondKey.split('|') : []) {
        remainingCounts.set(vertex, (remainingCounts.get(vertex) ?? 0) + 1)
    }

    const difference = []
    for (const vertex of firstKey ? firstKey.split('|') : []) {
        const remaining = remainingCounts.get(vertex) ?? 0
        if (remaining > 0) {
            remainingCounts.set(vertex, remaining - 1)
        } else {
            difference.push(vertex)
        }
    }
    return difference
}

/**
 * Builds a compact diagnostic record for one mismatching ordered face pair.
 *
 * @param {number} orderedFaceIndex Ordered result-wide face index.
 * @param {object} srcRecord SRC face record.
 * @param {object} wasmRecord WASM face record.
 * @returns {object} Serializable mismatch details.
 */
function describeMismatch(orderedFaceIndex, srcRecord, wasmRecord) {
    const comparison = compareFaceParity([srcRecord.summary], [wasmRecord.summary])
    return {
        orderedFaceIndex,
        src: {
            meshIndex: srcRecord.meshIndex,
            meshName: srcRecord.meshName,
            faceIndex: srcRecord.faceIndex,
            faceId: srcRecord.face?.id ?? null,
            triangles: srcRecord.summary.triangles,
            vertices: srcRecord.summary.vertices,
            area: srcRecord.summary.area,
            centroid: srcRecord.summary.centroid,
            normal: srcRecord.summary.normal
        },
        wasm: {
            meshIndex: wasmRecord.meshIndex,
            meshName: wasmRecord.meshName,
            faceIndex: wasmRecord.faceIndex,
            faceId: wasmRecord.face?.id ?? null,
            triangles: wasmRecord.summary.triangles,
            vertices: wasmRecord.summary.vertices,
            area: wasmRecord.summary.area,
            centroid: wasmRecord.summary.centroid,
            normal: wasmRecord.summary.normal
        },
        boundaryDifference: {
            srcOnly: subtractBoundaryKeys(srcRecord.summary.boundaryKey, wasmRecord.summary.boundaryKey),
            wasmOnly: subtractBoundaryKeys(wasmRecord.summary.boundaryKey, srcRecord.summary.boundaryKey)
        },
        boundaryMultiplicityDifference: {
            srcOnly: subtractBoundaryKeyMultiplicity(srcRecord.summary.boundaryKey, wasmRecord.summary.boundaryKey),
            wasmOnly: subtractBoundaryKeyMultiplicity(wasmRecord.summary.boundaryKey, srcRecord.summary.boundaryKey)
        },
        geometryMismatch: comparison.geometryMismatchCount === 1,
        boundaryMismatch: comparison.boundaryMismatchCount === 1,
        spanMismatch: comparison.spanMismatchCount === 1
    }
}

/**
 * Compares the JavaScript and external WebAssembly imports of one STEP file and reports mismatches in face order.
 *
 * @param {string} filePath STEP file path.
 * @param {number|'first-mismatch'|null} detailedFaceIndex Optional ordered face index or first live mismatch to include as a local mesh.
 * @param {boolean} includeComplexDebug Whether to include the active complex B-spline debug snapshot.
 * @returns {Promise<object>} Complete parity audit.
 */
async function auditStepFaceParity(filePath, detailedFaceIndex = null, includeComplexDebug = false) {
    const absolutePath = path.resolve(filePath)
    const bytes = new Uint8Array(await fs.readFile(absolutePath))
    const wasmImporter = await wasmImporterFactory({
        locateFile: (targetPath) => path.join(REFERENCE_DIR, targetPath)
    })
    const [srcResult, wasmResult] = await Promise.all([ReadStepFile(bytes, null), wasmImporter.ReadStepFile(bytes, null)])
    const srcRecords = buildFaceRecords(srcResult)
    const wasmRecords = buildFaceRecords(wasmResult)
    const comparedFaceCount = Math.min(srcRecords.length, wasmRecords.length)
    const mismatches = []
    for (let orderedFaceIndex = 0; orderedFaceIndex < comparedFaceCount; orderedFaceIndex += 1) {
        const mismatch = describeMismatch(orderedFaceIndex, srcRecords[orderedFaceIndex], wasmRecords[orderedFaceIndex])
        if (mismatch.geometryMismatch || mismatch.boundaryMismatch || mismatch.spanMismatch) {
            mismatches.push(mismatch)
        }
    }

    const resolvedDetailedFaceIndex = detailedFaceIndex === 'first-mismatch' ? (mismatches[0]?.orderedFaceIndex ?? null) : detailedFaceIndex
    let detailedFace = null
    if (Number.isInteger(resolvedDetailedFaceIndex) && resolvedDetailedFaceIndex >= 0 && resolvedDetailedFaceIndex < comparedFaceCount) {
        const src = buildLocalFaceMesh(srcRecords[resolvedDetailedFaceIndex])
        const wasm = buildLocalFaceMesh(wasmRecords[resolvedDetailedFaceIndex])
        detailedFace = {
            orderedFaceIndex: resolvedDetailedFaceIndex,
            comparison: compareLocalFaceMeshes(src, wasm),
            src,
            wasm
        }
    }

    return {
        filePath: absolutePath,
        srcFaceCount: srcRecords.length,
        wasmFaceCount: wasmRecords.length,
        comparedFaceCount,
        mismatchCount: mismatches.length,
        mismatches,
        detailedFace,
        complexDebug: includeComplexDebug ? describeComplexDebugSnapshot(globalThis.__complexSurfaceDebugResult) : null,
        rationalDebug: includeComplexDebug ? (globalThis.__rationalReplayDebugResult ?? null) : null,
        rangeDebug: includeComplexDebug ? (globalThis.__rangeDebugResult ?? null) : null
    }
}

/**
 * Extracts the triangulation and replay arrays needed for side-by-side diagnostics.
 *
 * @param {object|null|undefined} debugResult Active complex B-spline debug snapshot.
 * @returns {object|null} Compact serializable debug record.
 */
function describeComplexDebugSnapshot(debugResult) {
    if (!debugResult?.triangulation) {
        return null
    }

    const firstIteration = debugResult.triangulation.controlIterationTriangulations?.[0] ?? null
    return {
        faceId: debugResult.faceId,
        sameSense: debugResult.sameSense,
        boundType: debugResult.boundType,
        usesStoredPcurveLoop: debugResult.usesStoredPcurveLoop,
        targetInteriorCount: debugResult.targetInteriorCount,
        resolvedSamplingSettings: debugResult.resolvedSamplingSettings,
        surfaceNodeSettings: debugResult.surfaceNodeSettings,
        controlSettings: debugResult.controlSettings,
        edgeTolerances: debugResult.edgeTolerances,
        boundaryLoop: debugResult.boundaryLoop,
        meshBoundaryLoop: debugResult.meshBoundaryLoop,
        constraintEdges: debugResult.constraintEdges,
        classifierBoundaryLoop: debugResult.classifierBoundaryLoop,
        acceptedSurfaceNodeUvs: debugResult.acceptedSurfaceNodeUvs,
        surfaceNodeReplay: debugResult.surfaceNodeReplay,
        preControlPositions: debugResult.triangulation.preControlPositions,
        preControlIndices: debugResult.triangulation.preControlIndices,
        preControlBoundaryReplay: debugResult.triangulation.preControlBoundaryReplay,
        boundaryReplay: debugResult.triangulation.boundaryReplay,
        preControlReplay: debugResult.triangulation.preControlReplay,
        rangeScale: debugResult.triangulation.rangeScale,
        firstIterationPositions: firstIteration?.positions ?? [],
        firstIterationIndices: firstIteration?.indices ?? [],
        insertedInteriorUvs: debugResult.triangulation.insertedInteriorUvs,
        iterationCandidateCounts: debugResult.triangulation.iterationCandidateCounts,
        controlNodeDecisions: debugResult.triangulation.controlNodeDecisions,
        controlIterations: debugResult.triangulation.controlIterationTriangulations,
        finalPositions: debugResult.triangulation.positions,
        finalIndices: debugResult.triangulation.indices
    }
}

const filePath = process.argv[2]
if (!filePath) {
    throw new Error('Usage: node tools/audit-step-face-parity.mjs <step-file> [--face=<ordered-index>]')
}

const faceArgument = process.argv.find((argument) => argument.startsWith('--face='))
const detailedFaceValue = faceArgument?.slice('--face='.length) ?? null
const parsedDetailedFaceIndex = detailedFaceValue === 'first-mismatch' ? detailedFaceValue : Number.parseInt(detailedFaceValue, 10)
const detailedFaceIndex = parsedDetailedFaceIndex === 'first-mismatch' || Number.isInteger(parsedDetailedFaceIndex) ? parsedDetailedFaceIndex : null
const includeComplexDebug = process.argv.includes('--complex-debug')
const compactOutput = process.argv.includes('--compact')
const includeDetailedMesh = process.argv.includes('--mesh')
const includeMismatchDetails = process.argv.includes('--mismatches')
const audit = await auditStepFaceParity(filePath, detailedFaceIndex, includeComplexDebug)
const selectedMismatch = Number.isInteger(audit.detailedFace?.orderedFaceIndex)
    ? (audit.mismatches.find((mismatch) => mismatch.orderedFaceIndex === audit.detailedFace.orderedFaceIndex) ?? null)
    : null
process.stdout.write(
    JSON.stringify(
        compactOutput
            ? {
                  filePath: audit.filePath,
                  srcFaceCount: audit.srcFaceCount,
                  wasmFaceCount: audit.wasmFaceCount,
                  comparedFaceCount: audit.comparedFaceCount,
                  mismatchCount: audit.mismatchCount,
                  mismatchIndexes: audit.mismatches.map((mismatch) => mismatch.orderedFaceIndex),
                  ...(includeMismatchDetails ? { mismatches: audit.mismatches } : {}),
                  mismatch: selectedMismatch,
                  detailedFace: audit.detailedFace
                      ? {
                            orderedFaceIndex: audit.detailedFace.orderedFaceIndex,
                            comparison: audit.detailedFace.comparison,
                            ...(includeDetailedMesh ? { src: audit.detailedFace.src, wasm: audit.detailedFace.wasm } : {})
                        }
                      : null,
                  complexDebug: audit.complexDebug,
                  rationalDebug: audit.rationalDebug,
                  rangeDebug: audit.rangeDebug
              }
            : audit,
        null,
        2
    ) + '\n'
)
