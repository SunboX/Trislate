import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { evaluateBsplineSurfaceAdaptorDerivativeState } from '../../../src/brep/surfaces/bspline/adaptors/surface-adaptor-state.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/** Constructs an independently generated closed rational support with an offset parameter domain. */
function createSurface(periodic, transposed, scale) {
    const radial = [
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
        [0, -1],
        [1, -1]
    ]
    const knots = [0, Math.PI / 2, Math.PI, 1.5 * Math.PI, 2 * Math.PI].map((value) => value + 0.4)
    const period = knots.at(-1) - knots[0]
    const radii = [2, 2.7, 3.1].map((value) => value * 0.3)
    const heights = [3.8, 4.1, 4.3999999999999995]
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnots: knots,
        vKnots: [0, 1],
        uMultiplicities: periodic ? [2, 2, 2, 2, 2] : [3, 2, 2, 2, 3],
        vMultiplicities: [3, 3],
        uPeriodic: periodic,
        vPeriodic: false,
        uDomain: [knots[0], knots.at(-1)],
        vDomain: [0, 1],
        controlPoints: radial.map(([x, y]) => radii.map((radius, index) => [1.3 + radius * x, -2.7 + radius * y, heights[index]])),
        weights: radial.map((unused, index) => Array(3).fill(index % 2 ? Math.SQRT1_2 : 1))
    }
    if (!periodic) {
        surface.controlPoints.push(structuredClone(surface.controlPoints[0]))
        surface.weights.push(structuredClone(surface.weights[0]))
    }
    surface.uKnotVector = periodic
        ? [knots[3] - period, ...knots.flatMap((value) => [value, value]), knots[1] + period]
        : knots.flatMap((value, index) => Array(surface.uMultiplicities[index]).fill(value))
    surface.vKnotVector = [0, 0, 0, 1, 1, 1]
    surface.controlPoints = surface.controlPoints.map((row) =>
        row.map((point) => point.map((value, axis) => value * scale + [0.19, -0.53, 0.71][axis]))
    )
    if (transposed) {
        const transpose = (values) => values[0].map((unused, index) => values.map((row) => row[index]))
        for (const suffix of ['Degree', 'Knots', 'Multiplicities', 'KnotVector', 'Domain', 'Periodic']) {
            const first = `u${suffix}`
            const second = `v${suffix}`
            ;[surface[first], surface[second]] = [surface[second], surface[first]]
        }
        surface.controlPoints = transpose(surface.controlPoints)
        surface.weights = transpose(surface.weights)
    }
    return surface
}

test('surface second derivatives use the correct side of the knot at support boundaries', async () => {
    const referenceBuild = await referencePromise
    for (const periodic of [false, true]) {
        for (const transposed of [false, true]) {
            for (const scale of [0.3, 1, 7]) {
                const surface = createSurface(periodic, transposed, scale)
                const knots = transposed ? surface.vKnots : surface.uKnots
                const uvs = []
                for (const knot of knots.slice(1, -1)) {
                    for (const offset of [-6e-10, -4e-10, -1e-12, 0, 1e-12, 4e-10, 6e-10]) {
                        for (const side of [0, 1]) uvs.push(transposed ? [side, knot + offset] : [knot + offset, side])
                    }
                }
                const reference = referenceBuild.TraceBSplineSurfaceNewton({
                    surface,
                    point: [0, 0, 0],
                    seedUv: [0, 0],
                    precision: 1e-7,
                    traceAdaptorDerivatives: true,
                    uvs
                })
                assert.equal(reference.success, true)
                withBsplineSurfaceEvaluationContext(surface, () => {
                    for (let index = 0; index < uvs.length; index += 1) {
                        const actual = evaluateBsplineSurfaceAdaptorDerivativeState(surface, uvs[index], 2)
                        for (const [field, expected] of Object.entries(reference.evaluations[index])) {
                            assert.deepStrictEqual(
                                actual[field],
                                expected,
                                `${JSON.stringify({ periodic, transposed, scale, uv: uvs[index], field })}`
                            )
                        }
                    }
                })
            }
        }
    }
})

test('periodic surface adaptor selects the wrapped knot span before evaluating boundary derivatives', async () => {
    const { readFileSync } = await import('node:fs')
    const states = JSON.parse(readFileSync(new URL('../helpers/reference-surface-extrema-states.json', import.meta.url), 'utf8'), (key, value) =>
        value === '__negative_zero__' ? -0 : value
    )
    const record = states.find((entry) => entry.surface.uPeriodic && entry.surface.vPeriodic && entry.surface.weights?.[0]?.[0] === 1e-300)
    assert.ok(record)
    const deltas = [-1.000001e-9, -5.000001e-10, -5e-10, -2.8e-16, 0, 2.8e-16, 5e-10, 5.000001e-10, 1.000001e-9]
    const uvs = []
    for (const axis of [0, 1]) {
        for (const boundary of [0, 1]) {
            for (const center of [0, 1]) {
                for (const delta of deltas) uvs.push(axis === 0 ? [boundary, center + delta] : [center + delta, boundary])
            }
        }
    }
    const reference = (await referencePromise).TraceBSplineSurfaceNewton({
        surface: record.surface,
        point: record.samples[0].point,
        precision: 1e-7,
        seedUv: [0.5, 0.5],
        traceAdaptorDerivatives: true,
        uvs
    })
    assert.equal(reference.success, true)
    withBsplineSurfaceEvaluationContext(record.surface, () => {
        for (const [index, uv] of uvs.entries()) {
            const actual = evaluateBsplineSurfaceAdaptorDerivativeState(record.surface, uv, 2)
            for (const [field, expected] of Object.entries(reference.evaluations[index])) {
                assert.deepStrictEqual(actual[field], expected, `${JSON.stringify({ uv, field })}`)
            }
        }
    })
})

test('reference surface adaptor selects the last nearby interior knot', async () => {
    const knots = [0, 0.5, 0.5000000002, 1]
    const multiplicities = [3, 1, 1, 3]
    const knotVector = [0, 0, 0, 0.5, 0.5000000002, 1, 1, 1]
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uPeriodic: false,
        vPeriodic: false,
        uKnots: knots,
        vKnots: knots,
        uMultiplicities: multiplicities,
        vMultiplicities: multiplicities,
        uKnotVector: knotVector,
        vKnotVector: knotVector,
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 5 }, (unused, u) =>
            Array.from({ length: 5 }, (alsoUnused, v) => [u, v, (u * v + u * u * 0.4 + v * v * 0.3) * 0.25])
        )
    }
    const uvs = []
    for (const axis of [0, 1]) {
        for (const boundary of [0, 1]) {
            for (const value of [0.5 - 4e-10, 0.5, 0.5 + 1e-10, 0.5 + 2e-10, 0.5 + 4e-10]) {
                uvs.push(axis === 0 ? [boundary, value] : [value, boundary])
            }
        }
    }
    const reference = (await referencePromise).TraceBSplineSurfaceNewton({
        surface,
        point: [1, 2, 3],
        seedUv: [0.5, 0.5],
        precision: 1e-7,
        traceAdaptorDerivatives: true,
        uvs
    })
    assert.equal(reference.success, true)
    withBsplineSurfaceEvaluationContext(surface, () => {
        for (const [index, uv] of uvs.entries()) {
            const actual = evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, 2)
            for (const [field, expected] of Object.entries(reference.evaluations[index])) {
                assert.deepStrictEqual(actual[field], expected, `${JSON.stringify({ uv, field })}`)
            }
        }
    })
})
