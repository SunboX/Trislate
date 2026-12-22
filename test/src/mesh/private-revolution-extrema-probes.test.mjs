import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineRevolutionParameters } from '../../../src/brep/surfaces/analytic/adaptors/bspline-revolution-parameters.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineRevolution } from '../../../src/brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { withExtremaWorkspaceCache } from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { RevolutionPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Transfers an independently owned rational meridian to a placed axis and calls the test inside its import lifetime.
 * @param {number[]} axis Unit direction in model coordinates.
 * @param {function(object, object): void} verify Receives the private source and its working copy.
 * @returns {void}
 */
function withRevolution(axis, verify) {
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        knots: [0, 1, 2],
        multiplicities: [3, 1, 3],
        knotVector: [0, 0, 0, 1, 2, 2, 2],
        controlPoints: [[0.0015, 0.0012, 0.0003], [0.0023, 0.0015, 0.0023], [0.0031, 0.0016, 0.0043], [0.0039, 0.0013, 0.0063]],
        weights: [1, 1.25, 1.5, 1],
        periodic: false,
        domain: [0, 2]
    }
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => withExtremaWorkspaceCache(() => {
        const source = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
            type: 'surface_of_revolution', origin: [0.0003, -0.0005, 0.0002], zAxis: axis.slice(), basisCurve: curve
        }))
        verify(source, RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(source, 1))
    })))
}

test('angular extrema probes reuse only fixed meridians and preserve the reference point transform', (context) => {
    const ordinary = context.mock.method(BsplineCurve, 'evaluateAdaptorPoint')
    let escaped
    let working
    withRevolution([-0, 0.6, 0.8], (source, surface) => {
        working = surface
        escaped = BsplineRevolution.prepareExtremaProbes(surface, [-0, 0.375, 1, 2], source)
        assert.ok(escaped)
        assert.equal(BsplineRevolution.prepareExtremaProbes(surface, [1], {}), null)
        for (const v of [0, -0, 0.375, 1, 2, 0.54321]) {
            for (const u of [0, -0, 1.123456, Math.PI, 2 * Math.PI, -26.75]) {
                const uv = [u, v]
                assert.deepEqual(escaped(uv), BsplineRevolution.evaluateParametricPosition(surface, uv))
            }
        }
        const coords = [0.45, 0.375]
        const expected = escaped(coords)
        escaped(coords).fill(Infinity)
        const count = ordinary.mock.callCount()
        assert.deepEqual(escaped(coords), expected)
        assert.equal(ordinary.mock.callCount(), count)
        StepMeshingScope.exposeGeometry()
        surface.zAxis = [0.8, 0, 0.6]
        surface.origin = [1, -2, 3]
        assert.deepEqual(escaped(coords), BsplineRevolution.evaluateParametricPosition(surface, coords))
        assert.notDeepEqual(escaped(coords), expected)
    })
    working.origin = [-2, 1, -1]
    assert.deepEqual(escaped([1.9, 1]), BsplineRevolution.evaluateParametricPosition(working, [1.9, 1]))
})

test('private revolution extrema return the reference point projection across axis placements', async () => {
    const factory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)
    const reference = await factory({ print() {}, printErr() {} })
    for (const axis of [[-0, 0, 1], [0, 1, 0], [0.6, 0.8, 0]]) {
        withRevolution(axis, (source, surface) => {
            for (const uv of [[0, 0], [0.01, 1], [1.3, 1], [4.1, 1.75], [2 * Math.PI, 2]]) {
                const point = BsplineRevolution.evaluateParametricPosition(surface, uv).map((value, index) => value + [4e-5, -2e-5, 1e-5][index])
                const precision = 1e-9
                const oracle = reference.TraceBSplineCurveProjection({
                    curve: source.basisCurve, point, precision, revolution: { origin: source.origin, direction: source.zAxis }
                })
                assert.equal(oracle.success, true)
                assert.deepEqual(BsplineRevolutionParameters.projectOntoGeometry(surface, point, { precision }), oracle.revolutionUv)
            }
        })
    }
})
