import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'

let importer

/**
 * Compares every geometry buffer, hierarchy and face span. Diagnostic messages are local to the reader.
 * @param {Uint8Array} bytes Generated ISO 10303-21 product or assembly.
 * @param {{linearUnit?:string,linearDeflection?:number,linearDeflectionType?:string,angularDeflection?:number}|null} [parameters=null] Import settings shared by both readers.
 * @param {import('../../../src/api/types.mjs').StepReadOptions} [execution={}] Optional local mesh scheduling hooks.
 * @param {{referenceLosesColors?: boolean}} [differences={}] Known defects of the reference. It drops the color of a solid inside a
 *     placed compound. The caller then compares these mesh colors with the source file.
 * @returns {Promise<{actual:object,expected:object}>} Both nonempty, fully compared public results.
 */
export async function compareGeneratedSurface(bytes, parameters = null, execution = {}, differences = {}) {
    importer ??= createRequire(import.meta.url)(REFERENCE_MODULE)()
    const expected = (await importer).ReadStepFile(bytes, parameters)
    const actual = await ReadStepFile(bytes, parameters, execution)
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.ok(expected.meshes.length > 0)
    const faces = FaceComparison.buildFaceParityInput(expected)
    assert.ok(faces.some((face) => face.triangles > 0 && face.area > 0))
    const parity = FaceComparison.compareFaceParity(FaceComparison.buildFaceParityInput(actual), faces)
    assert.ok(parity.allMatch, JSON.stringify(parity))
    const { diagnostics, ...rendered } = actual
    if (diagnostics) {
        assert.ok(diagnostics.every((item) => item.stage === 'semantic' && /without a resolvable product owner/.test(item.message)))
    }
    if (differences.referenceLosesColors) {
        rendered.meshes = rendered.meshes.map(({ color, ...mesh }, index) => (expected.meshes[index]?.color ? { ...mesh, color } : mesh))
    }
    if (!isDeepStrictEqual(rendered, expected)) {
        const results = compareReferenceResults(rendered, expected, { strictRender: true, exactAttributes: true })
        assert.fail(JSON.stringify(results).slice(0, 1200))
    }
    return { actual, expected }
}

const faceGeometryThresholds = {
    areaRelative: 3e-6,
    centroidDistance: 1e-4,
    normalDot: 0.999,
    normalMagnitudeAreaRatio: 1e-8
}

/**
 * Utility methods for browser compare-page face parity assertions.
 */
export class FaceComparison {
    /**
     * Builds compact per-face parity summaries using the same thresholds as the browser compare page.
     *
     * @param {object} result Imported public result payload.
     * @returns {object[]} Ordered compact face summaries.
     */
    static buildFaceParityInput(result) {
        return (result.meshes ?? []).flatMap((mesh) =>
            (mesh.brep_faces ?? []).map((face, faceIndex) => {
                const geometry = summarizeFaceGeometry(mesh, faceIndex)
                const faceIndices = Array.from((mesh.index?.array ?? []).slice(face.first * 3, (face.last + 1) * 3))

                return {
                    triangles: face.last - face.first + 1,
                    vertices: new Set(faceIndices).size,
                    area: geometry.area,
                    centroid: geometry.centroid,
                    normal: geometry.normal,
                    normalMagnitude: geometry.normalMagnitude,
                    boundaryKey: summarizeFaceBoundaryPoints(mesh, faceIndex).join('|')
                }
            })
        )
    }

    /**
     * Compares ordered face parity summaries using the browser compare-page thresholds.
     *
     * @param {object[]} srcFaces Ordered `src` face summaries.
     * @param {object[]} wasmFaces Ordered baseline/WASM face summaries.
     * @returns {{comparedFaceCount: number, unpairedFaceCount: number, geometryMismatchCount: number, boundaryMismatchCount: number, spanMismatchCount: number, allMatch: boolean}} Face-parity counts.
     */
    static compareFaceParity(srcFaces, wasmFaces) {
        const comparedFaceCount = Math.min(srcFaces.length, wasmFaces.length)
        let geometryMismatchCount = 0
        let boundaryMismatchCount = 0
        let spanMismatchCount = 0

        for (let index = 0; index < comparedFaceCount; index += 1) {
            const srcFace = srcFaces[index]
            const wasmFace = wasmFaces[index]

            if (srcFace.triangles !== wasmFace.triangles || srcFace.vertices !== wasmFace.vertices) {
                spanMismatchCount += 1
            }

            if (srcFace.boundaryKey !== wasmFace.boundaryKey) {
                boundaryMismatchCount += 1
            }

            const areaRelativeDelta = Math.abs(srcFace.area - wasmFace.area) / Math.max(Math.abs(wasmFace.area), 1e-12)
            const centroidDelta = Math.hypot(
                srcFace.centroid[0] - wasmFace.centroid[0],
                srcFace.centroid[1] - wasmFace.centroid[1],
                srcFace.centroid[2] - wasmFace.centroid[2]
            )
            const compareNormals = this.shouldCompareFaceGeometryNormals(srcFace, wasmFace)
            const normalAlignment = compareNormals ? dot3(srcFace.normal, wasmFace.normal) : 1

            if (
                areaRelativeDelta > faceGeometryThresholds.areaRelative ||
                centroidDelta > faceGeometryThresholds.centroidDistance ||
                normalAlignment < faceGeometryThresholds.normalDot
            ) {
                geometryMismatchCount += 1
            }
        }

        const unpairedFaceCount = Math.abs(srcFaces.length - wasmFaces.length)
        return {
            comparedFaceCount,
            unpairedFaceCount,
            geometryMismatchCount,
            boundaryMismatchCount,
            spanMismatchCount,
            allMatch: geometryMismatchCount === 0 && boundaryMismatchCount === 0 && spanMismatchCount === 0 && unpairedFaceCount === 0
        }
    }

    /**
     * Reports whether an aggregate face normal is stable enough to compare.
     *
     * @param {{area: number, normalMagnitude?: number}} srcFace First face summary.
     * @param {{area: number, normalMagnitude?: number}} wasmFace Second face summary.
     * @returns {boolean} `true` when both normal sums are meaningful relative to face area.
     */
    static shouldCompareFaceGeometryNormals(srcFace, wasmFace) {
        return this.hasStableFaceGeometryNormal(srcFace) && this.hasStableFaceGeometryNormal(wasmFace)
    }

    /**
     * Reports whether one area-weighted normal sum is numerically meaningful.
     *
     * @param {{area: number, normalMagnitude?: number}} face Face summary.
     * @returns {boolean} `true` when the normalized normal direction is stable.
     */
    static hasStableFaceGeometryNormal(face) {
        const normalMagnitude = Number(face?.normalMagnitude)
        if (!Number.isFinite(normalMagnitude)) {
            return true
        }

        return normalMagnitude >= Math.max(Math.abs(Number(face?.area) || 0) * faceGeometryThresholds.normalMagnitudeAreaRatio, 1e-12)
    }
}


/**
 * Computes the dot product between two 3D vectors.
 *
 * @param {number[]} a Left operand.
 * @param {number[]} b Right operand.
 * @returns {number} Dot product.
 */
function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * Computes the area-weighted centroid, normal, and area of one emitted B-Rep face span.
 *
 * @param {object} mesh Public mesh payload.
 * @param {number} faceIndex Zero-based `brep_faces` index.
 * @returns {{area: number, centroid: number[], normal: number[], normalMagnitude: number}} Face geometry summary.
 */
function summarizeFaceGeometry(mesh, faceIndex) {
    const face = mesh.brep_faces?.[faceIndex]
    const positions = mesh.attributes?.position?.array ?? []
    const indices = mesh.index?.array ?? []
    const start = (face?.first ?? 0) * 3
    const end = ((face?.last ?? -1) + 1) * 3
    let area = 0
    let normalX = 0
    let normalY = 0
    let normalZ = 0
    let centroidX = 0
    let centroidY = 0
    let centroidZ = 0

    for (let index = start; index < end; index += 3) {
        const firstIndex = indices[index] * 3
        const secondIndex = indices[index + 1] * 3
        const thirdIndex = indices[index + 2] * 3
        const first = [positions[firstIndex], positions[firstIndex + 1], positions[firstIndex + 2]]
        const second = [positions[secondIndex], positions[secondIndex + 1], positions[secondIndex + 2]]
        const third = [positions[thirdIndex], positions[thirdIndex + 1], positions[thirdIndex + 2]]
        const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
        const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
        const cross = [
            edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
            edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
            edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
        ]
        const triangleArea = Math.hypot(cross[0], cross[1], cross[2]) * 0.5
        if (triangleArea <= 1e-12) {
            continue
        }

        area += triangleArea
        normalX += cross[0]
        normalY += cross[1]
        normalZ += cross[2]
        centroidX += ((first[0] + second[0] + third[0]) / 3) * triangleArea
        centroidY += ((first[1] + second[1] + third[1]) / 3) * triangleArea
        centroidZ += ((first[2] + second[2] + third[2]) / 3) * triangleArea
    }

    const normalMagnitude = Math.hypot(normalX, normalY, normalZ)
    const normalLength = normalMagnitude || 1
    const safeArea = area || 1
    return {
        area,
        centroid: [centroidX / safeArea, centroidY / safeArea, centroidZ / safeArea],
        normal: [normalX / normalLength, normalY / normalLength, normalZ / normalLength],
        normalMagnitude
    }
}

/**
 * Resolves one stable boundary-vertex key set for an emitted B-Rep face span.
 *
 * @param {object} mesh Public mesh payload.
 * @param {number} faceIndex Zero-based `brep_faces` index.
 * @returns {string[]} Sorted rounded boundary vertex keys.
 */
function summarizeFaceBoundaryPoints(mesh, faceIndex) {
    const face = mesh.brep_faces?.[faceIndex]
    const positions = mesh.attributes?.position?.array ?? []
    const indices = mesh.index?.array ?? []
    const start = (face?.first ?? 0) * 3
    const end = ((face?.last ?? -1) + 1) * 3
    const edgeCounts = new Map()

    for (let index = start; index < end; index += 3) {
        const triangle = [indices[index], indices[index + 1], indices[index + 2]]
        for (const [first, second] of [
            [triangle[0], triangle[1]],
            [triangle[1], triangle[2]],
            [triangle[2], triangle[0]]
        ]) {
            const key = first < second ? `${first}:${second}` : `${second}:${first}`
            edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
        }
    }

    const boundaryVertices = new Set()
    for (const [key, count] of edgeCounts.entries()) {
        if (count !== 1) {
            continue
        }

        const [first, second] = key.split(':').map(Number)
        boundaryVertices.add(first)
        boundaryVertices.add(second)
    }

    return [...boundaryVertices]
        .map((vertexIndex) => {
            const offset = vertexIndex * 3
            return [positions[offset], positions[offset + 1], positions[offset + 2]].map((value) => Number(value.toFixed(6))).join(',')
        })
        .sort()
}
