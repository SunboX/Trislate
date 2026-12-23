import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../src/api/step-importer.mjs'
import { compareFaceParity, summarizeFaceParityFace } from './lib/face-parity.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from './lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const wasmImporterFactory = require(REFERENCE_MODULE)

/**
 * Flattens result faces while retaining their serialized location.
 *
 * @param {object} result Import result.
 * @returns {object[]} Ordered face records.
 */
function collectFaces(result) {
    return (result?.meshes ?? []).flatMap((mesh, meshIndex) =>
        (mesh?.brep_faces ?? []).map((face, faceIndex) => ({
            mesh,
            meshIndex,
            meshName: mesh?.name ?? '',
            faceIndex,
            summary: summarizeFaceParityFace(mesh, face)
        }))
    )
}

/**
 * Collects the indexed coordinates used by one serialized face.
 *
 * @param {object} record Face record.
 * @returns {{positions: number[][], triangles: number[][]}} Face-local geometry.
 */
function collectFaceGeometry(record) {
    const positions = record.mesh.attributes?.position?.array ?? []
    const indices = record.mesh.index?.array ?? []
    const face = record.mesh.brep_faces?.[record.faceIndex]
    const triangles = []
    const vertices = new Set()
    for (let triangleIndex = face.first; triangleIndex <= face.last; triangleIndex += 1) {
        const triangle = indices.slice(triangleIndex * 3, triangleIndex * 3 + 3)
        triangles.push(triangle)
        triangle.forEach((vertex) => vertices.add(vertex))
    }
    return {
        positions: [...vertices].map((vertex) => [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]]),
        triangles
    }
}

/**
 * Returns a continuous diagnostic distance between two parity summaries.
 *
 * @param {object} source Source summary.
 * @param {object} target Target summary.
 * @returns {number} Lower-is-closer score.
 */
function summaryDistance(source, target) {
    const areaDelta = Math.abs(source.area - target.area) / Math.max(Math.abs(target.area), 1e-12)
    const centroidDelta = Math.hypot(...source.centroid.map((value, axis) => value - target.centroid[axis]))
    const normalDelta = 1 - source.normal.reduce((sum, value, axis) => sum + value * target.normal[axis], 0)
    return (
        Math.abs(source.triangles - target.triangles) * 1000 +
        Math.abs(source.vertices - target.vertices) * 1000 +
        (source.boundaryKey === target.boundaryKey ? 0 : 100) +
        areaDelta +
        centroidDelta +
        normalDelta
    )
}

/**
 * Finds matching or nearest reference faces inside the same serialized mesh.
 *
 * @param {object} source Source face record.
 * @param {object[]} referenceFaces Reference face records.
 * @returns {object[]} Best reference candidates.
 */
function findCandidates(source, referenceFaces) {
    return referenceFaces
        .filter((candidate) => candidate.meshIndex === source.meshIndex)
        .map((candidate, orderedFaceIndex) => ({
            orderedFaceIndex: referenceFaces.indexOf(candidate),
            faceIndex: candidate.faceIndex,
            exact: compareFaceParity([source.summary], [candidate.summary]).allMatch,
            score: summaryDistance(source.summary, candidate.summary),
            triangles: candidate.summary.triangles,
            vertices: candidate.summary.vertices,
            area: candidate.summary.area,
            centroid: candidate.summary.centroid
        }))
        .sort((left, right) => Number(right.exact) - Number(left.exact) || left.score - right.score)
        .slice(0, 1)
}

const filePath = path.resolve(process.argv[2])
const bytes = new Uint8Array(await fs.readFile(filePath))
const wasmImporter = await wasmImporterFactory({
    locateFile: (targetPath) => path.join(REFERENCE_DIR, targetPath)
})
const [sourceResult, referenceResult] = await Promise.all([ReadStepFile(bytes, null), wasmImporter.ReadStepFile(bytes, null)])
const sourceFaces = collectFaces(sourceResult)
const referenceFaces = collectFaces(referenceResult)
const mismatches = []

for (let index = 0; index < Math.min(sourceFaces.length, referenceFaces.length); index += 1) {
    if (compareFaceParity([sourceFaces[index].summary], [referenceFaces[index].summary]).allMatch) {
        continue
    }
    mismatches.push({
        index,
        meshIndex: sourceFaces[index].meshIndex,
        meshName: sourceFaces[index].meshName,
        faceIndex: sourceFaces[index].faceIndex,
        source: {
            triangles: sourceFaces[index].summary.triangles,
            vertices: sourceFaces[index].summary.vertices,
            area: sourceFaces[index].summary.area,
            centroid: sourceFaces[index].summary.centroid
        },
        target: {
            triangles: referenceFaces[index].summary.triangles,
            vertices: referenceFaces[index].summary.vertices,
            area: referenceFaces[index].summary.area,
            centroid: referenceFaces[index].summary.centroid
        },
        orderedComparison: compareFaceParity([sourceFaces[index].summary], [referenceFaces[index].summary]),
        geometry:
            process.env.DEBUG_FACE_PARITY_INDEX === String(index)
                ? {
                      source: collectFaceGeometry(sourceFaces[index]),
                      target: collectFaceGeometry(referenceFaces[index]),
                      sourceBoundaryKey: sourceFaces[index].summary.boundaryKey,
                      targetBoundaryKey: referenceFaces[index].summary.boundaryKey
                  }
                : null,
        candidates: findCandidates(sourceFaces[index], referenceFaces)
    })
}

process.stdout.write(
    `${JSON.stringify(
        {
            faceCount: sourceFaces.length,
            mismatches,
            rationalReplayDebug: globalThis.__rationalReplayDebugResult ?? null,
            rangeDebug: globalThis.__rangeDebugResult ?? null,
            rangePureDebug: globalThis.__rangePureDebugResult ?? null,
            closedMixedDebug: globalThis.__closedMixedDebugResult ?? null
        },
        null,
        2
    )}\n`
)
