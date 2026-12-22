import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createStepBenchmarkDigest } from '../../../tools/benchmark-step-pipeline.mjs'

test('pipeline benchmark digests preserve parser Maps and exact numeric distinctions', () => {
    assert.notEqual(createStepBenchmarkDigest(new Map([[1, 2]])), createStepBenchmarkDigest(new Map([[1, 3]])))
    for (const [left, right] of [
        [-0, 0],
        [NaN, null],
        [Infinity, null],
        [-Infinity, Infinity]
    ]) {
        assert.notEqual(createStepBenchmarkDigest([left]), createStepBenchmarkDigest([right]))
    }
    // Equivalent strings can have different internal one/two-byte storage.
    assert.equal(createStepBenchmarkDigest(['abc']), createStepBenchmarkDigest(['αabc'.slice(1)]))
})

test('pipeline benchmark CLI reports checked parse samples and rejects invalid iteration counts', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url))
    const args = [
        '--expose-gc',
        'tools/benchmark-step-pipeline.mjs',
        '--mode=parse',
        '--iterations=2',
        '--warmup=0',
        'test/testfiles/step-scenes/box.step'
    ]
    const report = JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' }))
    assert.equal(report.gc, true)
    assert.equal(report.measurements.length, 1)
    assert.equal(report.measurements[0].samplesMs.length, 2)
    assert.match(report.measurements[0].digest, /^[a-f0-9]{64}$/)
    assert.ok(report.measurements[0].medianMs > 0)
    assert.throws(() => execFileSync(process.execPath, [...args, '--iterations=0'], { cwd: root, stdio: 'pipe' }))
})
