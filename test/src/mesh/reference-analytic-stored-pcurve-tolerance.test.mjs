import assert from 'node:assert/strict'
import test from 'node:test'
import { checkStoredPcurveTransfer } from '../../../src/mesh/sampler/pcurves/stored/validation.mjs'

test('analytic stored pcurve validation uses reference unrestricted support domains', () => {
    const positions = [[0, 0, 0], [1, 0, 0]]
    for (const type of ['cylinder', 'cone', 'sphere', 'torus']) {
        assert.equal(checkStoredPcurveTransfer({ type }, [[0, 0], [Math.PI * 3, 0]], positions, positions, {}), false)
        assert.equal(checkStoredPcurveTransfer({ type }, [[0, 0], [Math.PI * 2, 0]], positions, positions, {}), true)
    }
    assert.equal(checkStoredPcurveTransfer({ type: 'sphere' }, [[0, -Math.PI], [0, Math.PI]], positions, positions, {}), false)
    assert.equal(checkStoredPcurveTransfer({ type: 'torus' }, [[0, 0], [0, Math.PI * 3]], positions, positions, {}), false)
})
