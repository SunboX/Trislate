import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import test from 'node:test'

const rows = JSON.parse(
    readFileSync(new URL('../helpers/reference-tangential-deflection-precision.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('curve refinement retains reference precise deflection floors and every interval insertion', async () => {
    // Captured from reference curve sampling with the tessellator's
    // working-unit setup. Hashes cover every ordered double, including signed zero.
    // The degree-one C0 cases used to repeat a rejected insertion indefinitely.
    const worker = new Worker(new URL('../helpers/reference-tangential-deflection-worker.mjs', import.meta.url))
    let timer
    try {
        const actual = await new Promise((resolve, reject) => {
            // Only an endless walk reaches the deadline, also on a slow machine.
            timer = setTimeout(() => reject(new Error('Reference curve-refinement replay exceeded its external deadline')), 60000)
            worker.once('message', resolve)
            worker.once('error', reject)
            worker.once('exit', (code) => {
                if (code !== 0) reject(new Error(`Curve-refinement worker exited with ${code}`))
            })
            worker.postMessage(rows)
        })
        assert.equal(actual.length, rows.length)
        for (const [index, row] of rows.entries()) {
            const context = JSON.stringify({
                degree: row.curve.degree,
                periodic: row.curve.periodic,
                domain: row.domain,
                settings: row.settings
            })
            assert.equal(actual[index].count, row.expectedCount, context)
            assert.equal(actual[index].digest, row.expectedDigest, context)
        }
    } finally {
        clearTimeout(timer)
        await worker.terminate()
    }
})
