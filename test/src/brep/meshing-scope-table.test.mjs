import { MeshingScopeTable, StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('records outside private meshing stay readable without a scope', () => {
    const table = new MeshingScopeTable()
    const key = {}
    assert.equal(table.get(key), undefined)
    table.set(key, 'first')
    table.set(key, 'second')
    assert.equal(table.get(key), 'second')
    assert.equal(
        StepMeshingScope.withPrivateStepMeshingInputs(() => table.get(key)),
        'second'
    )
})

test('records of a private construction are replaced by identity and end with its outermost operation', () => {
    const table = new MeshingScopeTable()
    const key = [1, 2, 3]
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        table.set(key, 'first')
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            assert.equal(table.get(key), 'first')
            table.set(key, 'nested')
        })
        assert.equal(table.get(key), 'nested')
        assert.equal(table.get([1, 2, 3]), undefined)
    })
    assert.equal(table.get(key), undefined)
})

test('a failing construction releases its records and the next one starts empty', () => {
    const table = new MeshingScopeTable()
    const key = {}
    assert.throws(
        () =>
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                table.set(key, 'stale')
                throw new Error('meshing failed')
            }),
        /meshing failed/
    )
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        assert.equal(table.get(key), undefined)
        table.set(key, 'fresh')
        assert.equal(table.get(key), 'fresh')
    })
    assert.equal(table.get(key), undefined)
})

test('a suspended construction keeps its records while other work writes newer or separate ones', () => {
    const table = new MeshingScopeTable()
    const shared = {}
    const own = {}
    const foreign = {}
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        table.set(shared, 'outer')
        table.set(own, 'outer own')
        StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
            assert.equal(table.get(shared), 'outer')
            table.set(shared, 'suspended')
            assert.equal(table.get(shared), 'suspended')
            StepMeshingScope.withPrivateStepMeshingInputs(() => {
                table.set(foreign, 'reentrant')
                assert.equal(table.get(foreign), 'reentrant')
                assert.equal(table.get(own), 'outer own')
            })
            assert.equal(table.get(foreign), undefined)
        })
        assert.equal(table.get(shared), 'suspended')
        assert.equal(table.get(own), 'outer own')
    })
    assert.equal(table.get(own), undefined)
    assert.equal(table.get(shared), 'suspended')
})

test('the topology is complete from the end of its repair to the end of the import', () => {
    assert.equal(StepMeshingScope.hasCompleteTopology(), false)
    // Without an import, there is nothing to complete.
    StepMeshingScope.completeTopology()
    assert.equal(StepMeshingScope.hasCompleteTopology(), false)
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        assert.equal(StepMeshingScope.hasCompleteTopology(), false)
        StepMeshingScope.withPrivateStepMeshingInputs(() => StepMeshingScope.completeTopology())
        assert.equal(StepMeshingScope.hasCompleteTopology(), true)
        StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
            assert.equal(StepMeshingScope.hasCompleteTopology(), false)
            StepMeshingScope.withPrivateStepMeshingInputs(() => assert.equal(StepMeshingScope.hasCompleteTopology(), false))
        })
        assert.equal(StepMeshingScope.hasCompleteTopology(), true)
    })
    assert.equal(StepMeshingScope.hasCompleteTopology(), false)
    StepMeshingScope.withPrivateStepMeshingInputs(() => assert.equal(StepMeshingScope.hasCompleteTopology(), false))
})

test('a diagnostic that can edit the shape ends the complete state', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        StepMeshingScope.completeTopology()
        StepMeshingScope.exposeGeometry()
        assert.equal(StepMeshingScope.hasCompleteTopology(), false)
    })
})
