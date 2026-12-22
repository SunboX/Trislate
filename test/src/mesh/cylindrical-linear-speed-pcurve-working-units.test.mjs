import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
    test(`degree-one cylindrical pcurves retain reference working coefficients at scale ${scale}`, async () => {
        const reference = await referencePromise
        const domain = [-2.1, 3.7]
        const surface = { type: 'cylinder', origin: [3.1, -7.3, 1.9], radius: 2.7, xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
        const k = (4 * (Math.sqrt(2) - 1)) / 3
        const controlPoints = [
            [1, 0],
            [1, k],
            [k, 1],
            [0, 1]
        ].map(([x, y]) => [surface.origin[0] + x * surface.radius, surface.origin[1] + y * surface.radius, surface.origin[2] + 0.137])
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints,
            domain,
            knotVector: [...Array(4).fill(domain[0]), ...Array(4).fill(domain[1])]
        }
        const workingCurve = {
            ...curve,
            controlPoints: controlPoints.map((p) => p.map((v) => v * scale)),
            knots: domain,
            multiplicities: [4, 4]
        }
        const workingSurface = { ...surface, origin: surface.origin.map((v) => v * scale), radius: surface.radius * scale }
        const precision = 0.03
        const parameters = [domain[0], -0.37, 0.81, domain[1]]
        const expected = reference.TraceAnalyticSurfaceParameters({
            surface: workingSurface,
            curve: workingCurve,
            precision: precision * scale,
            points: [[0, 0, 0]],
            parameters
        })
        assert.equal(expected.success, true)
        assert.equal(expected.degree, 1)
        const actual = CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, { modelPrecision: precision, lengthUnitScale: scale })
        assert.equal(actual?.degree, 1)
        assert.deepEqual(
            parameters.map((parameter) => WorkingUv.read(ProjectedPcurveEvaluation.evaluateUv(actual, parameter), [1, scale])),
            expected.uvs
        )
    })
}
