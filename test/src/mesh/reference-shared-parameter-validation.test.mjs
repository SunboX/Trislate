import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE
const directory = path.dirname(referenceModulePath)
const referencePromise = createRequire(import.meta.url)(referenceModulePath)({
    locateFile: (file) => path.join(directory, file),
    print: () => {},
    printErr: () => {}
})

for (const variant of [
    { domain: [0, 1], scale: 1, rotated: false, offset: [0, 0, 0], weights: null },
    { domain: [370.31, 371.57], scale: 3.7, rotated: true, offset: [21.37, -9.81, 42.3], weights: [1, 0.7, 1.3] },
    { domain: [-28.13, -27.37], scale: 0.031, rotated: false, offset: [-3.1, 7.3, 2.9], weights: [1, 1.4, 0.8] }
]) {
    test(`same-parameter validation evaluates retained adaptors at reference control points ${JSON.stringify(variant)}`, async () => {
        const referenceBuild = await referencePromise
        const { domain, scale, rotated, offset, weights } = variant
        const knots = domain
        const multiplicities = [3, 3]
        const uvPoles = [
            [0.3, 0.4],
            [1.2, 1.9],
            [2.1, 2.3]
        ].map((point) => point.map((value) => value * scale))
        const localPoles = uvPoles.map((point, index) => [...point, (index === 1 ? 4.3 : 0) * scale])
        const poles = localPoles.map((point) =>
            (rotated ? [point[2], point[0], point[1]] : point).map((value, axis) => value + offset[axis])
        )
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: poles,
            knotVector: [domain[0], domain[0], domain[0], domain[1], domain[1], domain[1]],
            domain,
            weights
        }
        const pcurve = { ...curve, controlPoints: uvPoles.map((point) => [...point, 0]) }
        const surface = {
            type: 'plane',
            origin: offset,
            xAxis: rotated ? [0, 1, 0] : [1, 0, 0],
            yAxis: rotated ? [0, 0, 1] : [0, 1, 0],
            zAxis: rotated ? [1, 0, 0] : [0, 0, 1]
        }
        const parameters = Array.from({ length: 23 }, (_, index) => ((22 - index) * domain[0] + index * domain[1]) / 22)
        const reference = referenceBuild.TraceBSplineCurveProjection({
            curve: { ...curve, knots, multiplicities },
            point: poles[0],
            parameters
        })
        const lifted = referenceBuild.TracePlanarCurveProjection({
            curve: { degree: 2, controlPoints: uvPoles, knots, multiplicities, domain, weights },
            support: surface,
            point: poles[0],
            lower: domain[0],
            upper: domain[1],
            parameters
        })
        assert.equal(reference.success, true)
        assert.equal(lifted.success, true)
        let maximumSquaredDistance = 0
        for (let index = 0; index < parameters.length; index += 1) {
            const point = reference.evaluations[index].d0Point
            const other = lifted.evaluations[index].d0Point
            const dx = point[0] - other[0],
                dy = point[1] - other[1],
                dz = point[2] - other[2]
            maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
        }
        assert.equal(measureSharedParameterPcurveTolerance(curve, surface, pcurve), Math.sqrt(maximumSquaredDistance) * 1.00001)
    })
}

test('same-parameter validation rejects nonfinite retained adaptor intervals', () => {
    assert.equal(measureSharedParameterPcurveTolerance({}, {}, {}, { domain: [0, Infinity] }), null)
})

test('same-parameter validation extrapolates retained pcurves outside B-spline natural bounds', async () => {
    const referenceBuild = await referencePromise
    for (const domain of [[0, 1], [3.2, 7.8], [-5.4, -2.1]]) {
        const uvPoles = [[-0.5, -0.25], [0.4, 0.7], [1.5, 1.25]]
        const poles = uvPoles.map((point, i) => [...point, [-0.00004, 0.00008, -0.00002][i]])
        const curve = {
            type: 'bspline_curve', degree: 2, controlPoints: poles, domain, weights: null,
            knotVector: [...Array(3).fill(domain[0]), ...Array(3).fill(domain[1])]
        }
        const pcurve = { ...curve, controlPoints: uvPoles.map((point) => [...point, 0]) }
        const surface = {
            type: 'bspline_surface', uDegree: 1, vDegree: 1,
            uDomain: [0, 1], vDomain: [0, 1], uPeriodic: false, vPeriodic: false,
            uKnotVector: [0, 0, 1, 1], vKnotVector: [0, 0, 1, 1], weights: null,
            controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]]
        }
        const parameters = Array.from({ length: 23 }, (unused, i) => ((22 - i) * domain[0] + i * domain[1]) / 22)
        const reference = referenceBuild.TraceBSplineCurveProjection({
            curve: { ...curve, knots: domain, multiplicities: [3, 3] }, point: poles[0], parameters
        })
        const lifted = referenceBuild.TracePlanarCurveProjection({
            curve: { degree: 2, domain, knots: domain, multiplicities: [3, 3], controlPoints: uvPoles },
            support: { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
            point: poles[0], lower: domain[0], upper: domain[1], parameters
        })
        assert.equal(reference.success, true)
        assert.equal(lifted.success, true)
        let maximum = 0
        for (let i = 0; i < parameters.length; i += 1) {
            const a = reference.evaluations[i].d0Point
            const b = lifted.evaluations[i].d0Point
            const delta = a.map((value, axis) => value - b[axis])
            maximum = Math.max(maximum, delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
        }
        const expected = Math.sqrt(maximum) * 1.00001
        const actual = measureSharedParameterPcurveTolerance(curve, surface, pcurve)
        assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} versus referenceBuild ${expected}`)
        assert.ok(actual < 0.0001)
    }
})
