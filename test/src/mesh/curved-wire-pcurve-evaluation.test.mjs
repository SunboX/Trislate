import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { createCurvedWirePcurveAdaptor } from '../../../src/brep/topology/wires/curved-adjacent-wire-healing.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

test('a private pcurve trim caches point and second derivative evaluation separately and returns fresh UV vectors', (context) => {
    const evaluatePoint = context.mock.method(BsplineCurve, 'writeAdaptorUv')
    const evaluateDerivatives = context.mock.method(BsplineCurve, 'evaluateDerivatives')
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        domain: [-1, 2],
        knotVector: [-1, -1, -1, 0.375, 2, 2, 2],
        knots: [-1, 0.375, 2],
        multiplicities: [3, 1, 3],
        controlPoints: [[-3, 6, 0], [7, -1, 0], [-4, 2, 0], [1, 5, 0]],
        weights: [1.5, 0.85, 1.2, 2]
    }
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({}))
        const state = StepMeshingScope.getUnobservedGeometryState(surface)
        const trims = [[-1, 0.375], [0.375, 2]]
        for (const trim of trims) {
            const adaptor = createCurvedWirePcurveAdaptor(curve, trim, surface, state)
            const foreign = createCurvedWirePcurveAdaptor(curve, trim, surface)
            for (const parameter of [trim[0], (trim[0] + trim[1]) / 2, trim[1]]) {
                const expectedPoint = foreign.value(parameter)
                const expectedDerivatives = foreign.derivatives(parameter)
                const point = adaptor.value(parameter)
                const terms = adaptor.derivatives(parameter)
                assert.deepEqual(point, expectedPoint)
                assert.deepEqual(terms, expectedDerivatives)
                const counts = [evaluatePoint.mock.callCount(), evaluateDerivatives.mock.callCount()]
                point.fill(500)
                terms.point.fill(500)
                terms.d1.fill(500)
                terms.d2.fill(500)
                assert.deepEqual(adaptor.value(parameter), expectedPoint)
                assert.deepEqual(adaptor.derivatives(parameter), expectedDerivatives)
                assert.deepEqual([evaluatePoint.mock.callCount(), evaluateDerivatives.mock.callCount()], counts)
            }
        }
    }))
})

test('wire pcurve queries preserve signed zero and perform fresh reads after exposure or scope exit', (context) => {
    const evaluate = context.mock.method(BsplineCurve, 'writeAdaptorUv', (curve, parameter, _range, _identity, out, offset) => {
        out[offset] = parameter
        out[offset + 1] = curve.offset
    })
    context.mock.method(BsplineCurve, 'evaluateDerivatives', (curve, parameter) => [
        [parameter, curve.offset], [curve.offset, parameter], [parameter, -curve.offset]
    ])
    const curve = { type: 'bspline_curve', offset: 10 }
    let escaped
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({}))
        escaped = createCurvedWirePcurveAdaptor(curve, [-1, 1], surface, StepMeshingScope.getUnobservedGeometryState(surface))
        assert.deepEqual(escaped.value(0), [0, 10])
        assert.deepEqual(escaped.value(-0), [-0, 10])
        assert.deepEqual(escaped.derivatives(0).d1, [10, 0])
        assert.deepEqual(escaped.derivatives(-0).d1, [10, -0])
        assert.deepEqual(escaped.value(0), [0, 10])
        assert.equal(evaluate.mock.callCount(), 2)
        StepMeshingScope.exposeGeometry()
        curve.offset = 20
        assert.deepEqual(escaped.value(0), [0, 20])
        assert.equal(evaluate.mock.callCount(), 3)
        assert.deepEqual(escaped.derivatives(0).d1, [20, 0])
    }))
    curve.offset = 30
    assert.deepEqual(escaped.value(0), [0, 30])
    assert.equal(evaluate.mock.callCount(), 4)
    assert.deepEqual(escaped.derivatives(0).d1, [30, 0])
})
