import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference trace CLI forwards both meshing deflections to the ordinary importer', {
    skip: !existsSync(path.resolve(REFERENCE_DIAGNOSTIC_MODULE))
}, () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'cad-trace-parameters-'))
    const output = path.join(directory, 'trace.json')
    try {
        execFileSync(process.execPath, [
            'tools/inspect-reference-step-trace.mjs',
            'test/testfiles/step-scenes/box.step',
            '--faces=1',
            '--full-shape',
            '--original-meshing-pass',
            '--compact',
            '--linear-deflection=0.05',
            '--angular-deflection=0.27',
            `--output=${output}`
        ], { stdio: 'ignore', timeout: 60000 })
        const result = JSON.parse(readFileSync(output, 'utf8'))
        assert.equal(result.success, true)
        assert.equal(result.trace.meshingSettings.linearDeflection, 0.05)
        assert.equal(result.trace.meshingSettings.angularDeflection, 0.27)
        assert.equal(result.trace.faces.length, 1)
    } finally {
        rmSync(directory, { recursive: true, force: true })
    }
})
