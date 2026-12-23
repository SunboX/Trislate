import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { resolvePeriodicLineCutParameters } from '../../../src/mesh/sampler/periodic/seam-cuts.mjs'

const captures = JSON.parse(readFileSync(new URL('../helpers/reference-line-seam-intersections.json', import.meta.url), 'utf8'))

test('periodic line cuts preserve reference coincident segments and transverse intersections', () => {
    assert.ok(captures.cases.some((entry) => entry.segments > 0))
    assert.ok(captures.cases.some((entry) => entry.parameters.length > 0))
    for (const entry of captures.cases) {
        const curve = { type: 'line', origin: entry.origin, direction: entry.direction }
        const parameters = resolvePeriodicLineCutParameters(curve, entry.domain, entry.seam)
        // JSON captures keep signed zero separately from their numeric values.
        const expected = entry.parameters.map((value, index) => (entry.negativeZero[index] ? -0 : value))
        assert.deepEqual(parameters, expected, JSON.stringify(entry))
    }
})
