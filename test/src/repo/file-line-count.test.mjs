import { execFileSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const maximumLineCount = 1000

/**
 * Counts lines using the same semantics as `wc -l`, while also handling a final
 * non-newline-terminated line.
 *
 * @param {string} content File contents.
 * @returns {number} Total line count.
 */
function countLines(content) {
    if (content.length === 0) {
        return 0
    }

    const newlineCount = content.match(/\n/g)?.length ?? 0
    return content.endsWith('\n') ? newlineCount : newlineCount + 1
}

/**
 * Collects tracked and current untracked repository `.mjs` files in stable
 * lexical order.
 *
 * @returns {string[]} Repository-relative file paths.
 */
function listRepositoryMjsFiles() {
    const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.mjs'], {
        cwd: repoRoot,
        encoding: 'utf8'
    })

    return output
        .split('\n')
        .map((filePath) => filePath.trim())
        .filter(Boolean)
        .filter((relativePath) => fs.existsSync(path.join(repoRoot, relativePath)))
        .sort((left, right) => left.localeCompare(right))
}

test('repository .mjs files stay under 1000 lines', () => {
    const offenders = listRepositoryMjsFiles()
        .map((relativePath) => {
            const absolutePath = path.join(repoRoot, relativePath)
            const lineCount = countLines(fs.readFileSync(absolutePath, 'utf8'))
            return { relativePath, lineCount }
        })
        .filter(({ lineCount }) => lineCount > maximumLineCount)
        .sort((left, right) => right.lineCount - left.lineCount || left.relativePath.localeCompare(right.relativePath))

    assert.deepStrictEqual(
        offenders,
        [],
        [
            `Expected repository .mjs files to stay at or below ${maximumLineCount} lines.`,
            ...offenders.map(({ relativePath, lineCount }) => `- ${relativePath}: ${lineCount} lines`)
        ].join('\n')
    )
})
