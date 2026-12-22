import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

test('pcurve validation retains only the results for its own newly segmented representation', () => {
    let measurements = 0
    const evaluate = () => ++measurements
    const first = [0, 1]
    const pcurve = { type: 'bspline_curve', degree: 1, knotVector: [0, 0, 1, 1], domain: first, controlPoints: [[0, 0], [1, 0]] }
    StepGeometryScope.withScope(() => PcurveCache.withScope(() => {
        const curve = StepGeometryScope.resolveDescriptor('curve', { linkedArgs: retainLinkedStepArguments([]) }, () => ({ type: 'line' }))
        const support = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({ type: 'bspline_surface' }))
        assert.equal(PcurveCache.createSuppliedPcurveCheck(curve, support), null)
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            /** Mints the producer's one-use handle only after resolving this supplied curve's trim. */
            function trim(raw = pcurve) {
                const trial = PcurveCache.createSuppliedPcurveCheck(curve, support)
                PcurveCache.resolveStoredPcurveRange(curve, support, raw, first, first, 1, 1e-7, () => first.slice(), trial)
                return trial
            }
            /** Reads the physical trial with the reference validator's own adaptor bounds. */
            function measure(trial, domain = first, scale = 1) {
                return PcurveCache.measureTransferredStoredPcurve(trial, curve, support, domain, scale, evaluate)
            }
            const firstTrial = trim()
            assert.equal(measure(firstTrial), 1)
            assert.equal(measure(trim(structuredClone(pcurve))), 1)
            assert.equal(measure(firstTrial), 2)
            assert.equal(measure(trim(), [-0, 1]), 3)
            assert.equal(measure(trim(), [-0, 1], 1 / 25.4), 4)
            assert.equal(measure(trim(), [-0, 1], 1 / 25.4), 4)
            assert.equal(measure(trim(), [1, -0], 1 / 25.4), 5)
            const changed = structuredClone(pcurve)
            changed.controlPoints[1][1] = 0.125
            assert.equal(measure(trim(changed)), 6)
            const moved = trim()
            assert.equal(PcurveCache.measureTransferredStoredPcurve(moved, curve, { ...support }, first, 1, evaluate), 7)
            const suspended = trim()
            assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => measure(suspended)), 8)
            assert.equal(measure({}), 9)
            const unbound = PcurveCache.createSuppliedPcurveCheck(curve, support)
            assert.equal(measure(unbound), 10)
        })
    }))
})
