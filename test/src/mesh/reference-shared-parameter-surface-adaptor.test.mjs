import { ParameterAlignment } from '../../../src/mesh/sampler/pcurves/parameter-alignment/repair.mjs'
import assert from 'node:assert/strict'
import { buildCurvedStripShell } from '../helpers/curved-strip-shell.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { createBsplineOnSurfaceAdaptor } from '../../../src/mesh/sampler/pcurves/parameter-alignment/bspline-on-surface-adaptor.mjs'
import { SurfacePointAdaptorContext } from '../../../src/brep/surfaces/bspline/adaptors/surface-point-adaptor-context.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { materializeClosedSplineTrims } from '../helpers/explicit-closed-spline-trims.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const surface = {
    type: 'bspline_surface',
    uDegree: 1,
    vDegree: 1,
    uDomain: [0, 1],
    vDomain: [0, 1],
    uKnotVector: [0, 0, 1, 1],
    vKnotVector: [0, 0, 1, 1],
    controlPoints: [
        [[0, 0, 0], [0, 2, 0]],
        [[3, 0, 0], [3, 2, 1]]
    ]
}

for (const [first, last] of [
    [[0, 1], [1, 1]],
    [[1, 1], [0, 1]],
    [[1, 0], [1, 1]],
    [[1, 1], [1, 0]]
]) {
    test(`surface adaptor handles a stationary knot coordinate: ${first} to ${last}`, () => {
        const pcurve = {
            type: 'bspline_curve',
            degree: 1,
            domain: [0, 1],
            knotVector: [0, 0, 1, 1],
            weights: null,
            controlPoints: [[...first, 0], [...last, 0]]
        }
        const adaptor = createBsplineOnSurfaceAdaptor(surface, pcurve)
        assert.ok(adaptor)
        for (const parameter of [0, 1]) {
            const u = first[0] + parameter * (last[0] - first[0])
            const v = first[1] + parameter * (last[1] - first[1])
            const du = last[0] - first[0]
            const dv = last[1] - first[1]
            assert.deepEqual(adaptor.derivative(parameter), [3 * du, 2 * dv, v * du + u * dv])
        }
    })
}

test('repair measures the same tolerance on equivalent planar supports with shared parameterization', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] }
    const support = { ...surface, controlPoints: [[[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]]] }
    for (const domain of [[0, 1], [-2, 2], [3, 4]]) {
        const description = { degree: 1, domain, knots: domain, multiplicities: [2, 2] }
        const pcurve = {
            type: 'bspline_curve', degree: 1, domain, knotVector: [domain[0], domain[0], domain[1], domain[1]],
            controlPoints: [[0, 0, 0], [1, 0, 0]]
        }
        for (const offset of [0, 1 / 64, 1 / 128]) {
            const curve = { ...pcurve, controlPoints: [[0, 0, offset], [1, 0, offset]] }
            const expected = reference.TracePlanarCurveProjection({
                curve: { ...description, controlPoints: [[0, 0], [1, 0]] },
                referenceCurve3d: { ...description, controlPoints: curve.controlPoints },
                point: [0, 0, 0], support: plane, lower: domain[0], upper: domain[1], precision: 1 / 32
            })
            assert.equal(expected.success, true)
            const repaired = ParameterAlignment.alignBsplineParameters(curve, support, pcurve, 1 / 32, {}, new SurfacePointAdaptorContext(support))
            assert.equal(repaired.sharedParameter, expected.sameParameter)
            assert.equal(repaired.done, expected.done)
            assert.equal(repaired.toleranceReached, expected.toleranceReached)
        }
    }
})

test('shared pcurve repairs retain the complete surface triangulation in centimeters', { timeout: 240000 }, async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    const bytes = buildCurvedStripShell()
    const parameters = { linearUnit: 'centimeter' }
    const actual = await ReadStepFile(bytes, parameters)
    const expected = reference.ReadStepFile(materializeClosedSplineTrims(bytes, parameters), parameters)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, 'Positions, normals, retained nodes and triangle ordering must match reference')
})
