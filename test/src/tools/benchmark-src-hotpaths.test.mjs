import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('hot-path benchmark reports the lazy missing-point insertion probe', async () => {
    const { stdout } = await execFileAsync(process.execPath, ['tools/benchmark-src-hotpaths.mjs', '--iterations=1'], {
        cwd: repoRoot,
        maxBuffer: 1024 * 1024
    })
    const result = JSON.parse(stdout)

    assert.ok(Number.isFinite(result.missingPointInsertionMs) && result.missingPointInsertionMs >= 0)
    assert.equal(result.missingPointInsertionChecksum, 160001)
})
