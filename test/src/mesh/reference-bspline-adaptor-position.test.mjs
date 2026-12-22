import { WirePcurveSupport } from '../../../src/mesh/sampler/pcurves/wire-support.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a rational or non-rational surface with simple interior knots. */
function createSurface(uDegree, vDegree, rational) {
    const uCount = uDegree + 3
    const vCount = vDegree + 3
    const flatKnots = (degree) =>
        Array(degree + 1)
            .fill(0)
            .concat([1 / 3, 2 / 3], Array(degree + 1).fill(1))
    const surface = {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uPeriodic: false,
        vPeriodic: false,
        uKnots: [0, 1 / 3, 2 / 3, 1],
        vKnots: [0, 1 / 3, 2 / 3, 1],
        uMultiplicities: [uDegree + 1, 1, 1, uDegree + 1],
        vMultiplicities: [vDegree + 1, 1, 1, vDegree + 1],
        uKnotVector: flatKnots(uDegree),
        vKnotVector: flatKnots(vDegree),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: uCount }, (_, u) =>
            Array.from({ length: vCount }, (_, v) => [
                u / (uCount - 1) + 0.01 * Math.sin(v),
                v / (vCount - 1) + 0.01 * Math.cos(u),
                0.1 * Math.sin(u) * Math.cos(v)
            ])
        )
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

/** Builds a periodic surface with an independently bounded second axis. */
function createPeriodicSurface(rational) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uPeriodic: true,
        vPeriodic: false,
        uKnots: [0, 1, 2, 3],
        uMultiplicities: [1, 1, 1, 1],
        uKnotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
        uDomain: [0, 3],
        vKnots: [-2, 3],
        vMultiplicities: [3, 3],
        vKnotVector: [-2, -2, -2, 3, 3, 3],
        vDomain: [-2, 3],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0],
                [0, 2, 0]
            ],
            [
                [2, 0, 1],
                [2, 1, 1],
                [2, 2, 1]
            ],
            [
                [3, 0, 0],
                [6, 1, 0],
                [1.5, 2, 0]
            ]
        ]
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

/** Builds a periodic surface whose degree equals its pole count. */
function createHighDegreePeriodicSurface(degree, rational) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: degree,
        uPeriodic: false,
        vPeriodic: true,
        uKnots: [0, 1],
        uMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vKnots: [0, 1],
        vMultiplicities: [degree, degree],
        vKnotVector: [-1, ...Array(degree).fill(0), ...Array(degree).fill(1), 2],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 3 }, (_, u) =>
            Array.from({ length: degree }, (_, v) => [
                Math.cos((v * 2 * Math.PI) / degree) * (1 + 0.1 * u),
                Math.sin((v * 2 * Math.PI) / degree) * (1 + 0.1 * u),
                u / 2
            ])
        )
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

/** Compares the position used during wire repair with the point on the surface. */
function compareAdaptorPositions(reference, surface, uvs) {
    for (const uv of uvs) {
        const point = AnalyticGeometry.evaluateSurface(surface, uv, { clampUv: false }).position
        const result = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
        assert.equal(result.success, true)
        assert.deepStrictEqual(WirePcurveSupport.evaluatePcurvePoint(surface, result.solutionUv), result.projectedPoint)
    }
}

test('wire positions agree with the surface adaptor across varied knots and rational weights', async () => {
    const reference = await referencePromise
    const knotUvs = [0, 1 / 3, 2 / 3, 1].flatMap((u) =>
        [0, 1 / 3, 2 / 3, 1].flatMap((v) => [
            [u, v],
            [u - Number.EPSILON, v + Number.EPSILON],
            [u + Number.EPSILON, v - Number.EPSILON]
        ])
    )
    const interiorUvs = Array.from({ length: 30 }, (_, index) => [(index * 0.173 + 0.032) % 1, (index * 0.293 + 0.012) % 1])
    for (const uDegree of [1, 2, 3, 4, 7, 13]) {
        for (const vDegree of [1, 2, 3, 4, 7, 13]) {
            for (const rational of [false, true])
                compareAdaptorPositions(reference, createSurface(uDegree, vDegree, rational), [...interiorUvs, ...knotUvs])
        }
    }
})

test('wire positions agree with the surface adaptor on periodic supports and seams', async () => {
    const reference = await referencePromise
    const periodicUvs = [-3, 0, 1, 2, 3, 6].flatMap((u) =>
        [-2, 0, 3].flatMap((v) => {
            const epsilon = Number.EPSILON * Math.max(1, Math.abs(u))
            return [
                [u, v],
                [u - epsilon, v],
                [u + epsilon, v]
            ]
        })
    )
    for (const rational of [false, true]) compareAdaptorPositions(reference, createPeriodicSurface(rational), periodicUvs)
    for (const degree of [2, 3, 7, 13, 20]) {
        const uvs = [0, 0.25, 0.5, 0.75, 1].flatMap((u) =>
            [-degree, 0, 0.2, degree * 0.5, degree, 2 * degree].flatMap((v) => {
                const epsilon = Number.EPSILON * Math.max(1, Math.abs(v))
                return [
                    [u, v],
                    [u, v - epsilon],
                    [u, v + epsilon]
                ]
            })
        )
        for (const rational of [false, true]) compareAdaptorPositions(reference, createHighDegreePeriodicSurface(degree, rational), uvs)
    }
})
