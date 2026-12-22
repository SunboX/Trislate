import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StoredPcurveGeometry } from '../../../src/mesh/sampler/pcurves/stored/geometry.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Builds a linear 2D spline record.
 * @param {number} end U coordinate of the last pole.
 * @param {boolean} [linked=true] Whether the STEP linker owns the arguments.
 * @returns {object} STEP curve record.
 */
function record(end, linked = true) {
    const poles = [[0, 0], [end, 1]].map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] }))
    const args = ['', 1, poles, '.UNSPECIFIED.', '.F.', '.F.', [2, 2], [0, 1], '.UNSPECIFIED.']
    return { name: 'B_SPLINE_CURVE_WITH_KNOTS', linkedArgs: linked ? retainLinkedStepArguments(args) : args }
}

test('a supplied pcurve record keeps one private description per transfer', () => {
    const source = record(2)
    assert.equal(StoredPcurveGeometry.retainedDescription(null), null)
    assert.equal(StoredPcurveGeometry.retainedDescription(source), null)
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => {
        const retained = StoredPcurveGeometry.retainedDescription(source)
        const copy = StoredPcurveGeometry.describePcurve2d(source)
        assert.ok(retained)
        assert.equal(StoredPcurveGeometry.retainedDescription(source), retained)
        assert.notEqual(copy, retained)
        assert.deepEqual(copy, retained)
        copy.controlPoints[0][0] = 5
        assert.equal(StoredPcurveGeometry.retainedDescription(source).controlPoints[0][0], 0)
        assert.equal(StoredPcurveGeometry.retainedDescription(record(2, false)), null)
    }))
})

test('retained descriptions share supplied pcurve limits only for equal geometry', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(() => PcurveCache.withScope(() => {
        let projections = 0
        const curve = { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0] }
        const surface = { type: 'plane', origin: [0, 0, 0] }
        const limits = (pcurve) => PcurveCache.resolveStoredPcurveRange(curve, surface, pcurve, [0, 1], [0, 1], 1, 1e-7, () => {
            projections += 1
            return [projections, 1]
        })
        assert.deepEqual(limits(StoredPcurveGeometry.retainedDescription(record(2))), [1, 1])
        assert.deepEqual(limits(StoredPcurveGeometry.retainedDescription(record(2))), [1, 1])
        assert.deepEqual(limits(StoredPcurveGeometry.retainedDescription(record(3))), [2, 1])
    })))
})
