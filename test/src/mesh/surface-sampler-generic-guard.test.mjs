import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../../..')
const surfaceSamplerDir = path.join(repoRoot, 'src', 'mesh', 'sampler')
const modelDirectory = path.join(repoRoot, 'test', 'testfiles')

/**
 * Lists every production `.mjs` source file under one directory.
 *
 * @param {string} directory Absolute directory path.
 * @returns {string[]} Absolute file paths.
 */
function listSourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name)
        if (entry.isDirectory()) {
            return listSourceFiles(entryPath)
        }
        return entry.isFile() && entry.name.endsWith('.mjs') ? [entryPath] : []
    })
}

/**
 * Reads all surface-sampler production sources into one searchable structure.
 *
 * @returns {{filePath: string, relativePath: string, source: string}[]} Loaded source files.
 */
function loadSurfaceSamplerSources() {
    return listSourceFiles(surfaceSamplerDir).map((filePath) => ({
        filePath,
        relativePath: path.relative(repoRoot, filePath),
        source: fs.readFileSync(filePath, 'utf8')
    }))
}

/**
 * Escapes one literal string for safe `RegExp` construction.
 *
 * @param {string} value Raw literal string.
 * @returns {string} Escaped literal.
 */
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('surface-sampler production code does not ship standalone reference template modules', () => {
    const templateModules = listSourceFiles(surfaceSamplerDir)
        .map((filePath) => path.basename(filePath))
        .filter((fileName) => /(?:^|-)templates\.mjs$/.test(fileName))

    assert.deepEqual(templateModules, [])
})

test('surface-sampler production code does not mention CAD fixtures or model file paths', () => {
    const fixtureNames = fs
        .readdirSync(modelDirectory, { recursive: true })
        .filter((name) => /\.(?:step|stp|wrl)$/i.test(name))
        .map((name) => path.parse(name).name)
        // A bare geometry noun such as "box" may also be an algorithm variable.
        .filter((name) => /[0-9_-]/.test(name))
    const sources = loadSurfaceSamplerSources()
    const matches = []
    for (const { relativePath, source } of sources) {
        if (/\btestfiles\b|\.(?:step|stp|wrl)['"`]/i.test(source)) {
            matches.push(relativePath)
        }
    }
    for (const fixtureName of fixtureNames) {
        const pattern = new RegExp(`\\b${escapeRegExp(fixtureName)}\\b`)
        for (const { relativePath, source } of sources) {
            if (pattern.test(source)) {
                matches.push(`${fixtureName}:${relativePath}`)
            }
        }
    }

    assert.deepEqual(matches, [])
})

/**
 * Finds literal mesh tables without depending on variable or property names.
 *
 * Computed sample chains, diagnostic payloads, primitive corners and numeric algorithm constants
 * are valid. Fixed multi-triangle graphs, coordinate tables and sparse vertex-selection tables
 * are not substitutes for reference topology and tessellation algorithms.
 *
 * @param {string} source JavaScript module source.
 * @returns {string[]} Violating table descriptions with source line numbers.
 */
function findLiteralMeshTables(source) {
    const code = source.replace(/(['"`])(?:\\[\s\S]|(?!\1)[\s\S])*?\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (text) => text.replace(/[^\n]/g, ' '))
    const starts = []
    const matches = []
    for (let index = 0; index < code.length; index += 1) {
        if (code[index] === '[') {
            starts.push(index)
        } else if (code[index] === ']') {
            const start = starts.pop()
            if (start === undefined) {
                continue
            }
            const literal = code.slice(start, index + 1)
            if (!/^[\s\[\],\d.eE+\-]+$/.test(literal)) {
                continue
            }
            let values
            try {
                values = JSON.parse(literal.replace(/,\s*]/g, ']'))
            } catch {
                continue
            }
            const reason = classifyLiteralMeshTable(values)
            if (reason) {
                matches.push(`${reason} at line ${code.slice(0, start).split('\n').length}`)
            }
        }
    }
    return matches
}

/**
 * Distinguishes fixed mesh tables from primitive tuples and numerical algorithm constants.
 *
 * @param {unknown[]} values Parsed numeric array literal.
 * @returns {string|null} Violation kind or `null` for an ordinary numeric constant.
 */
function classifyLiteralMeshTable(values) {
    const isMatrix = values.length >= 3 && values.every((row) => Array.isArray(row) && row.length >= 2 && row.length <= 3)
    const numbers = isMatrix ? values.flat() : values
    if (!numbers.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        return null
    }
    const unique = new Set(numbers)
    const isIndexSequence = numbers.every((value) => Number.isInteger(value) && value >= 0)
    if (
        numbers.length >= 9 &&
        numbers.length % 3 === 0 &&
        isIndexSequence &&
        unique.size >= 6 &&
        unique.size < numbers.length &&
        Math.max(...numbers) < numbers.length
    ) {
        return 'literal triangle connectivity'
    }
    if (isMatrix && numbers.some((value) => value !== 0 && value !== 1 && value !== 2)) {
        return 'literal mesh coordinate table'
    }
    if (
        !isMatrix &&
        numbers.length >= 6 &&
        isIndexSequence &&
        Math.max(...numbers) <= numbers.length * 3 &&
        numbers.every((value, index) => index === 0 || value > numbers[index - 1]) &&
        numbers.some((value, index) => index > 0 && value > numbers[index - 1] + 1)
    ) {
        return 'literal sparse vertex selection'
    }
    return null
}

test('mesh table guard checks literal data independently of payload names', () => {
    const computed = `
        const boundaryPositions = positions.slice(0, count)
        const interiorPositions = candidates.map(evaluateSurface)
        debug({ boundaryPositions: loop.map(sample => sample.position), interiorPositions })
        const corners = [[0, 0], [0, 1], [1, 0], [1, 1]]
        const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
        const hashCapacities = [101, 1009, 2003, 5003, 10007, 20011, 37003]
    `
    assert.deepEqual(findLiteralMeshTables(computed), [])
    for (const name of ['boundaryPositions', 'renamedPayload']) {
        assert.ok(findLiteralMeshTables(`const ${name} = [[0.1, 2], [1.3, 5], [4, 2.7]]`).length > 0)
        assert.ok(findLiteralMeshTables(`const ${name} = [0, 1, 6, 1, 2, 6, 2, 3, 6, 3, 4, 6, 4, 5, 6]`).length > 0)
        assert.ok(findLiteralMeshTables(`const ${name} = [[0, 1, 6], [1, 2, 6], [2, 3, 6], [3, 4, 6], [4, 5, 6]]`).length > 0)
        assert.ok(findLiteralMeshTables(`const ${name} = [1, 3, 4, 5, 6, 8, 12]`).length > 0)
    }
})

test('surface-sampler production code does not expose template APIs or embed literal mesh tables', () => {
    const sources = loadSurfaceSamplerSources()
    const matches = sources.flatMap(({ source, relativePath }) => [
        ...(/FaceTemplate/.test(source) ? [`${relativePath}: template payload API`] : []),
        ...findLiteralMeshTables(source).map((reason) => `${relativePath}: ${reason}`)
    ])

    assert.deepEqual(matches, [])
})
