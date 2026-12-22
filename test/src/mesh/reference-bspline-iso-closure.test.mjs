import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/**
 * Compares point-to-curve projection on a reference constant-U isoline with the JS fixed-axis projection.
 * @param {{degree: number, knots: number[], multiplicities: number[], poles: number[][], periodic?: boolean, rational?: boolean}} basis
 * Variable-direction B-spline extruded one unit in Z.
 * @param {number[]} target Model-space point passed to both projectors.
 * @param {number} precision Search tolerance in model units.
 * @returns {Promise<number>} Agreed variable-axis parameter.
 */
async function checkIso(basis, target, precision) {
    const { degree, knots, multiplicities, poles, periodic = false, rational = false } = basis
    const flat = periodic
        ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
        : knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const surface = {
        type: 'bspline_surface', uDegree: 1, uKnots: [0, 1], uMultiplicities: [2, 2], uKnotVector: [0, 0, 1, 1], uDomain: [0, 1],
        vDegree: degree, vKnots: knots, vMultiplicities: multiplicities, vKnotVector: flat, vPeriodic: periodic,
        vDomain: [flat[degree], flat[flat.length - degree - 1]],
        controlPoints: [poles, poles.map(([x, y, z]) => [x, y, z + 1])]
    }
    if (rational) {
        surface.weights = surface.controlPoints.map((row) => row.map((unused, index) => 1 + (index % 3) / 4))
    }
    const reference = await referencePromise
    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: target, seedUv: [0, 0], precision, isoAxis: 0, isoValue: 0 })
    assert.equal(expected.success, true)
    const actual = BsplineIsoProjection.projectPointToIsoLine(surface, target, 0, 0, { precision })
    assert.equal(actual.uv[1], expected.parameter)
    assert.equal(Math.sqrt(actual.distance), expected.distance)
    return actual.uv[1]
}

test('a bounded iso extends at the squared computational tolerance of its own endpoints', async () => {
    // A target along the backward tangent projects outside the natural domain only when the gap opens.
    for (const gap of [0, 2 ** -27, 2 ** -26, 2 ** -25, 2 ** -24, 2 ** -23]) {
        for (const rational of [false, true]) {
            const basis = { degree: 3, knots: [0, 1], multiplicities: [4, 4], poles: [[0, 0, 0], [2, 0, 1], [0, 2, 0], [gap, 0, 0]], rational }
            const parameter = await checkIso(basis, [-0.003, 0, -0.0015], 0.001)
            assert.equal(parameter < 0, gap * gap > Number.EPSILON)
            await checkIso({ ...basis, poles: basis.poles.toReversed() }, [0, -0.007, 0], 0.01)
        }
    }
})

test('unclamped and periodic isos evaluate their natural endpoints through the reference spline', async () => {
    for (const periodic of [false, true]) {
        for (const degree of [2, 3]) {
            const knots = periodic ? [0, 1, 2, 3, 4, 5] : [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6]
            const count = periodic ? knots.length - 1 : knots.length - degree - 1
            const poles = Array.from({ length: count }, (unused, index) => [Math.cos(index * 0.84), index % 3, Math.sin(index * 0.4)])
            if (!periodic) {
                // Equal outer poles do not close an unclamped curve whose actual endpoint values differ.
                poles[count - 1] = poles[0].slice()
            }
            for (const rational of [false, true]) {
                await checkIso({ degree, knots, multiplicities: knots.map(() => 1), poles, periodic, rational }, [0.1, 0.8, 0.47], 0.001)
            }
        }
    }
})

test('a face with a near-closing boundary iso retains reference positions, normals and connectivity', async () => {
    const reference = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const transpose of [false, true]) {
        for (const gap of [2 ** -25, 2 ** -24]) {
            // Only the lower rail nearly closes. The upper rail spreads in X, keeping the supporting surface nonperiodic.
            const bytes = buildNearClosedSplineSupportFixture({ gap, transpose, endSpread: 0.25, trimRange: [-0.0005, 0.83], lowerV: 0 })
            const expected = reference.ReadStepFile(bytes, null)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes[0].index.array.length > 0)
            assert.deepEqual(await ReadStepFile(bytes, null), expected)
        }
    }
})
