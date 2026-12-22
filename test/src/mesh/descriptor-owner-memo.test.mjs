import assert from 'node:assert/strict'
import test from 'node:test'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

test('descriptor ownership answers per scope for repeated, primitive and later-owned queries', () => {
    let first
    let firstOwner
    StepGeometryScope.withScope(() => {
        assert.equal(StepGeometryScope.descriptorOwner(null), null)
        assert.equal(StepGeometryScope.descriptorOwner(undefined), null)
        first = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({ type: 'plane' }))
        firstOwner = StepGeometryScope.descriptorOwner(first)
        assert.ok(firstOwner)
        assert.equal(StepGeometryScope.descriptorOwner(first), firstOwner)
        assert.equal(StepGeometryScope.descriptorOwner(null), null)
        assert.equal(StepGeometryScope.descriptorOwner(firstOwner), null)
        // A foreign object queried first becomes owned once the scope adopts it as a copy.
        const foreign = { type: 'plane' }
        assert.equal(StepGeometryScope.descriptorOwner(foreign), null)
        const copy = StepGeometryScope.copyForIndependentEvaluation(first)
        assert.equal(StepGeometryScope.descriptorOwner(copy), firstOwner)
        assert.equal(StepGeometryScope.descriptorOwner(first), firstOwner)
        assert.equal(StepGeometryScope.descriptorOwner(foreign), null)
    })
    assert.equal(StepGeometryScope.descriptorOwner(first), null)
    StepGeometryScope.withScope(() => {
        assert.equal(StepGeometryScope.descriptorOwner(first), null)
        const second = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
            type: 'plane'
        }))
        const secondOwner = StepGeometryScope.descriptorOwner(second)
        assert.ok(secondOwner)
        assert.notEqual(secondOwner, firstOwner)
        assert.equal(StepGeometryScope.descriptorOwner(first), null)
    })
})
