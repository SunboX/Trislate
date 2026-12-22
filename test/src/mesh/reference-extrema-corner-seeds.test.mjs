import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { evaluateBsplineSurfaceGrid } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { SurfaceExtremaGrid } from '../../../src/brep/surfaces/bspline/extrema/extrema-grid.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('fresh and reused extrema blocks retain reference probes and roots at grid borders and squared-distance overflow', async () => {
    const trace = []
    const expectedProbes = []
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        /**
         * Captures the reference grid, ordered edge and face probes, and seeds before each root solve.
         * @param {string} line A single line of trace output.
         * @returns {void}
         */
        print(line) {
            if (line.startsWith('EXTREMA_GRID|') || line.startsWith('EXTREMA_ROOT|begin|')) {
                trace.push(line)
            } else if (line.startsWith('EXTREMA_EDGE|')) {
                expectedProbes.push(line.split('|uv=')[1].split(',').map(Number))
            } else if (line.startsWith('EXTREMA_FACE_SEED|')) {
                expectedProbes.push(line.split('|seed=')[1].split('|')[0].split(',').map(Number))
            }
        },
        /**
         * Ignores unrelated diagnostics from the reference test module.
         * @param {string} _line A diagnostic from the reference bridge.
         * @returns {void}
         */
        printErr(_line) {}
    })
    const patch = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [3, 3],
        vMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 3 }, (_, u) => Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, (u - v) * (u + v) / 32]))
    }
    // The last few nodes have finite coordinates and overflowing squared distances.
    // Grid edge parameter calculation must project edges when Infinity - Infinity is unordered.
    const distant = {
        ...patch,
        controlPoints: patch.controlPoints.map((row) => row.map(([x, y]) => [8e153 + 1.52e153 * x, 8e153 + 1.52e153 * y, 0]))
    }
    const context = new BsplineSurfaceEvaluationContext()
    for (const [surface, point] of [
        [patch, [0.46, 0.53, 0.1]],
        [patch, [-1, -1, 0]],
        [patch, [2, 2, 0]],
        [patch, [-1, 2, 0]],
        [patch, [2, -1, 0]],
        [patch, [0.52, -1, 0]],
        [patch, [2, 0.38, 0]],
        [patch, [0.33, 2, 0]],
        [patch, [-1, 0.71, 0]],
        [patch, [0.46, 0.53, 0.1]],
        [distant, [0, 0, 0]],
        [distant, [0, 0, 0]]
    ]) {
        /**
         * Evaluates an edge or face probe on the untrimmed support.
         * @param {number[]} uv Reference surface parameters.
         * @returns {number[]} Cartesian point.
         */
        const value = (uv) => CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { clampUv: false })
        trace.length = 0
        expectedProbes.length = 0
        const result = reference.TraceBSplineSurfaceNewton({
            surface,
            point,
            seedUv: [0.5, 0.5],
            precision: 1e-7,
            traceValueOfUv: true,
            traceSteps: true
        })
        assert.equal(result.success, true)
        const header = Object.fromEntries(trace[0].split('|').slice(1).map((field) => field.split('=')))
        const [uParameters, vParameters] = ['u', 'v'].map((axis) =>
            BsplineSurfaceExtrema.buildExtremaAxisParameters(
                [0, 1],
                2,
                header[`${axis}Bounds`].split(',').map(Number),
                Number(header[`${axis}Samples`])
            )
        )
        const expected = trace.slice(1).map((line) => line.split('|seed=')[1].split('|')[0].split(',').map(Number))
        assert.ok(expected.length > 0)
        // A newly retained support can now classify whole blocks before the first Perform.
        // Repeat the same reference trace against a lattice carrying the previous target's scratch.
        for (const lattice of [new BsplineSurfaceEvaluationContext().resolveSurface(surface), context.resolveSurface(surface)]) {
            const probes = []
            const seeds = SurfaceExtremaGrid.collectSeeds(
                surface,
                point,
                uParameters,
                vParameters,
                lattice,
                value,
                (uv) => {
                    probes.push(uv.slice())
                    return value(uv)
                },
                false,
                false,
                (u, v) => evaluateBsplineSurfaceGrid(surface, u, v)
            )
            assert.deepEqual(probes, expectedProbes, String(point))
            assert.deepEqual(seeds.map((seed) => [seed.u, seed.v]), expected, String(point))
        }
    }
})
