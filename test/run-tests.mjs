import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testRoot = path.join(repoRoot, 'test')

/**
 * Recursively collects test files under a directory in stable lexical order.
 *
 * @param {string} directory Absolute directory path.
 * @returns {string[]} Absolute test file paths.
 */
function collectTestFiles(directory) {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
    const files = []

    for (const entry of entries) {
        const entryPath = path.join(directory, entry.name)
        if (entry.isDirectory()) {
            files.push(...collectTestFiles(entryPath))
            continue
        }

        if (entry.isFile() && /\.test\.(?:c?js|mjs)$/.test(entry.name)) {
            files.push(entryPath)
        }
    }

    return files
}

/**
 * Filters the consolidated test tree by the requested suite selector.
 *
 * @param {string} suite Requested suite selector.
 * @returns {string[]} Absolute test file paths for the suite.
 */
function getSuiteFiles(suite) {
    switch (suite) {
        case 'all':
            return collectTestFiles(testRoot)
        case 'src':
            return collectTestFiles(path.join(testRoot, 'src'))
        default:
            throw new Error(`Unknown test suite "${suite}"`)
    }
}

/**
 * Runs the selected consolidated test suite with the built-in Node.js test runner.
 *
 * @param {string} suite Requested suite selector.
 * @returns {void}
 */
function main(suite) {
    const files = getSuiteFiles(suite)
    if (files.length === 0) {
        throw new Error(`No test files found for suite "${suite}"`)
    }

    const concurrency = process.env.CAD_TEST_CONCURRENCY
    if (concurrency !== undefined && !/^[1-9]\d*$/.test(concurrency)) {
        throw new Error('CAD_TEST_CONCURRENCY must be a positive integer')
    }
    const runnerOptions = concurrency === undefined ? [] : [`--test-concurrency=${concurrency}`]
    execFileSync(process.execPath, ['--test', ...runnerOptions, ...files], {
        cwd: repoRoot,
        stdio: 'inherit'
    })
}

main(process.argv[2] ?? 'all')
