import test from 'node:test'
import assert from 'node:assert/strict'
import { loadFixtureBytes } from '../helpers/fixture-loader.mjs'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { createRequire } from 'node:module'

const manifest = createRequire(import.meta.url)('../../testfiles/models-manifest.json')

/**
 * Derives the compare-page summary metrics for one import result.
 *
 * @param {object} result Imported public result payload.
 * @returns {{meshCount: number, triangleCount: number, vertexCount: number, coloredFaceCount: number, uniqueColorCount: number, nodeCount: number, boundsSize: number[]}} Aggregated summary.
 */
function summarizeImportResult(result) {
    const bounds = {
        valid: false,
        min: [Infinity, Infinity, Infinity],
        max: [-Infinity, -Infinity, -Infinity]
    }
    const uniqueColors = new Set()
    let triangleCount = 0
    let vertexCount = 0
    let coloredFaceCount = 0

    for (const mesh of result.meshes ?? []) {
        triangleCount += Math.floor((mesh.index?.array?.length ?? 0) / 3)
        vertexCount += Math.floor((mesh.attributes?.position?.array?.length ?? 0) / 3)
        registerColor(uniqueColors, mesh.color)

        const positions = mesh.attributes?.position?.array ?? []
        for (let index = 0; index < positions.length; index += 3) {
            bounds.valid = true
            bounds.min[0] = Math.min(bounds.min[0], positions[index])
            bounds.min[1] = Math.min(bounds.min[1], positions[index + 1])
            bounds.min[2] = Math.min(bounds.min[2], positions[index + 2])
            bounds.max[0] = Math.max(bounds.max[0], positions[index])
            bounds.max[1] = Math.max(bounds.max[1], positions[index + 1])
            bounds.max[2] = Math.max(bounds.max[2], positions[index + 2])
        }

        for (const face of mesh.brep_faces ?? []) {
            if (face.color) {
                coloredFaceCount += 1
                registerColor(uniqueColors, face.color)
            }
        }
    }

    return {
        meshCount: result.meshes?.length ?? 0,
        triangleCount,
        vertexCount,
        coloredFaceCount,
        uniqueColorCount: uniqueColors.size,
        nodeCount: countHierarchyNodes(result.root),
        boundsSize: bounds.valid ? bounds.max.map((value, axis) => Number((value - bounds.min[axis]).toFixed(6))) : [0, 0, 0]
    }
}

/**
 * Registers one linear RGB color as a stable compare-page key.
 *
 * @param {Set<string>} uniqueColors Seen compare-page color keys.
 * @param {?number[]} color Linear RGB color array.
 * @returns {void}
 */
function registerColor(uniqueColors, color) {
    if (!Array.isArray(color) || color.length < 3) {
        return
    }

    uniqueColors.add(color.map((channel) => Number(channel).toFixed(6)).join(','))
}

/**
 * Counts hierarchy nodes recursively.
 *
 * @param {?object} node Root or child hierarchy node.
 * @returns {number} Hierarchy node count.
 */
function countHierarchyNodes(node) {
    if (!node) {
        return 0
    }

    return 1 + (node.children ?? []).reduce((count, child) => count + countHierarchyNodes(child), 0)
}

/**
 * Computes all mismatching compare-gallery summary metrics for one model.
 *
 * @param {string} fileName Model fixture file name.
 * @param {object} srcSummary `src` summary metrics.
 * @param {object} baselineSummary Baseline summary metrics.
 * @returns {object|null} Mismatch payload or `null` when all tracked metrics match.
 */
function summarizeMismatch(fileName, srcSummary, baselineSummary) {
    const mismatches = {}

    for (const key of ['meshCount', 'triangleCount', 'vertexCount', 'coloredFaceCount', 'uniqueColorCount', 'nodeCount']) {
        if (srcSummary[key] !== baselineSummary[key]) {
            mismatches[key] = {
                src: srcSummary[key],
                baseline: baselineSummary[key]
            }
        }
    }

    if (!vectorsApproximatelyMatch(srcSummary.boundsSize, baselineSummary.boundsSize, 0.01)) {
        mismatches.boundsSize = {
            src: srcSummary.boundsSize,
            baseline: baselineSummary.boundsSize
        }
    }

    return Object.keys(mismatches).length > 0
        ? {
              fileName,
              mismatches
          }
        : null
}

/**
 * Reports whether two numeric vectors match within a per-axis tolerance.
 *
 * @param {number[]} leftValues First vector.
 * @param {number[]} rightValues Second vector.
 * @param {number} tolerance Maximum absolute axis delta.
 * @returns {boolean} `true` when all axes match within tolerance.
 */
function vectorsApproximatelyMatch(leftValues, rightValues, tolerance) {
    if (!Array.isArray(leftValues) || !Array.isArray(rightValues) || leftValues.length !== rightValues.length) {
        return false
    }

    return leftValues.every((value, axis) => Math.abs(value - rightValues[axis]) <= tolerance)
}

test('generated STEP gallery matches baseline summary metrics', async () => {
    assert.equal(manifest.defaultModelFolder, 'step-scenes')
    assert.equal(manifest.models.length, manifest.modelCount)
    assert.ok(manifest.models.some((model) => model.fileName === 'box.step'))
    const mismatches = []

    for (const model of manifest.models ?? []) {
        assert.match(model.fileName, /\.step$/)
        assert.equal(model.folderName, manifest.defaultModelFolder)
        const bytes = await loadFixtureBytes(`test/testfiles/step-scenes/${model.fileName}`)
        assert.equal(bytes.length, model.sizeBytes)
        const { actual: result, expected: baseline } = await compareGeneratedSurface(bytes)

        assert.equal(result.success, true, `${model.fileName} should import through src`)
        assert.equal(baseline.success, true, `${model.fileName} should import through the baseline importer`)

        const mismatch = summarizeMismatch(model.fileName, summarizeImportResult(result), summarizeImportResult(baseline))
        if (mismatch) {
            mismatches.push(mismatch)
        }
    }

    assert.deepStrictEqual(mismatches, [])
})
