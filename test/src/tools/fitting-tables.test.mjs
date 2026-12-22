import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fittingModules } from '../../../tools/generate-fitting-tables.mjs'
import { BERNSTEIN_TABLES } from '../../../src/brep/numeric/bernstein-tables.mjs'
import { POSITIVE_GAUSS_NODES, JACOBI_PROJECTION_WEIGHTS } from '../../../src/mesh/sampler/pcurves/c1-jacobi-coefficients.mjs'

test('the fitting tables are reproducible from the polynomial definitions', async () => {
    const root = new URL('../../../', import.meta.url)
    const modules = fittingModules()
    assert.equal(modules.size, 2)
    for (const [file, contents] of modules) {
        const stored = await readFile(new URL(file, root), 'utf8')
        assert.equal(stored.replace(/\r\n/g, '\n'), contents, file)
    }
})

test('Bernstein values partition unity and their weighted products reproduce the mass matrix', () => {
    for (const [key, { bernstein, mass, weights, points }] of Object.entries(BERNSTEIN_TABLES)) {
        const degree = Number(key)
        const sorted = points.map((point, index) => ({ point, weight: weights[index] })).sort((a, b) => a.point - b.point)
        assert.equal(sorted.length, 2 * degree + 1)
        for (let k = 0; k < sorted.length; k += 1) {
            const total = bernstein.reduce((sum, row) => sum + row[k], 0)
            assert.ok(Math.abs(total - 1) < 1e-14)
        }
        for (let i = 0; i <= degree; i += 1) {
            for (let j = 0; j <= degree; j += 1) {
                // Mapping the quadrature rule from [-1,1] to [0,1] halves each weight.
                const product = sorted.reduce((sum, { weight }, k) => sum + weight * bernstein[i][k] * bernstein[j][k], 0) / 2
                assert.ok(Math.abs(product - mass[i][j]) < 1e-14)
            }
        }
    }
})

test('the first constrained Jacobi mode has unit norm and is orthogonal to the higher even modes', () => {
    // The first mode is the normalized quartic (1-x²)². Double the positive half of the symmetric rule.
    const first = POSITIVE_GAUSS_NODES.map((x) => Math.sqrt(315 / 256) * (1 - x * x) ** 2)
    for (let mode = 0; mode < JACOBI_PROJECTION_WEIGHTS.length / first.length; mode += 2) {
        const integral = first.reduce((sum, value, i) => sum + 2 * value * JACOBI_PROJECTION_WEIGHTS[mode * first.length + i], 0)
        assert.ok(Math.abs(integral - Number(mode === 0)) < 1e-14)
    }
})
