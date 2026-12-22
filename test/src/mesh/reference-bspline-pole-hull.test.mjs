import { BsplineFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/bspline-face-bounds.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds a synthetic surface whose pole extrema distinguish adjacent support blocks. */
function createSurface(periodic, scale) {
    const uDegree = 2
    const vDegree = 3
    const uKnots = periodic ? [0, 1, 2, 3, 4] : [0, 1, 2, 3]
    const uMultiplicities = periodic ? [2, 1, 1, 1, 2] : [3, 1, 1, 3]
    const uKnotVector = periodic ? [-1, 0, 0, 1, 2, 3, 4, 4, 5] : [0, 0, 0, 1, 2, 3, 3, 3]
    const vKnots = [-2, 0, 3]
    const vMultiplicities = [4, 2, 4]
    const vKnotVector = vKnots.flatMap((knot, index) => Array(vMultiplicities[index]).fill(knot))
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnots,
        vKnots,
        uMultiplicities,
        vMultiplicities,
        uKnotVector,
        vKnotVector,
        uPeriodic: periodic,
        uDomain: [0, periodic ? 4 : 3],
        vDomain: [-2, 3],
        controlPoints: Array.from({ length: 5 }, (_, i) =>
            Array.from({ length: 6 }, (_, j) =>
                [11 + i * i * 0.13, 7 + j * j * 0.21, 3 + ((i * 7 + j * 11) % 13) * 0.1].map((value) => value * scale)
            )
        )
    }
}

/** Transposes the control grid to test periodic control point indexing on both axes. */
function transpose(surface) {
    const result = { ...surface }
    for (const field of ['Degree', 'Knots', 'Multiplicities', 'KnotVector', 'Domain', 'Periodic']) {
        result[`u${field}`] = surface[`v${field}`]
        result[`v${field}`] = surface[`u${field}`]
    }
    result.controlPoints = surface.controlPoints[0].map((unused, index) => surface.controlPoints.map((row) => row[index]))
    return result
}

/** Bounds the poles selected by the production reference-hull index resolver. */
function boundPoles(surface, range) {
    const indices = ['u', 'v'].map((axis, index) =>
        BsplineFaceBounds.resolveSurfaceSupportPoleIndices(
            surface[`${axis}KnotVector`],
            surface[`${axis}Degree`],
            index === 0 ? surface.controlPoints.length : surface.controlPoints[0].length,
            range[index * 2],
            range[index * 2 + 1],
            {
                periodic: surface[`${axis}Periodic`],
                knots: surface[`${axis}Knots`],
                multiplicities: surface[`${axis}Multiplicities`]
            }
        )
    )
    const points = indices[0].flatMap((i) => indices[1].map((j) => surface.controlPoints[i][j]))
    return {
        min: [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]))),
        max: [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis])))
    }
}

test('trimmed B-spline pole hulls preserve knot lookup and periodic control point indexing', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print() {},
        printErr() {}
    })
    for (const periodic of [false, true]) {
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            const source = createSurface(periodic, scale)
            for (const swapped of [false, true]) {
                const surface = swapped ? transpose(source) : source
                for (const originalRange of [
                    [0, source.uDomain[1], -2, 3],
                    [0, 1, -2, 0],
                    [1, 2, 0, 3],
                    [1 - 1e-12, 2 + 1e-12, -1, 2]
                ]) {
                    const range = swapped ? [...originalRange.slice(2), ...originalRange.slice(0, 2)] : originalRange
                    const expected = reference.TraceBSplineSurfaceNewton({
                        surface,
                        point: [0, 0, 0],
                        seedUv: [0, 0],
                        precision: 0,
                        boundingRange: range
                    })
                    assert.equal(expected.success, true)
                    const actual = boundPoles(surface, range)
                    assert.deepEqual(
                        actual,
                        { min: expected.boundingMin, max: expected.boundingMax },
                        JSON.stringify({ periodic, scale, swapped, range })
                    )
                }
            }
        }
    }
})
