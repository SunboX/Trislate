import { BsplineRevolution } from '../../../src/brep/surfaces/bspline/adaptors/revolution-evaluation.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-revolution-adaptor-states.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('revolution points and derivatives agree with the reference and exclude translation from vectors', () => {
    for (const { surface, expected } of fixtures) {
        const before = structuredClone(surface)
        for (const sample of expected) {
            assert.deepEqual(BsplineRevolution.evaluateParametricPosition(surface, sample.uv), sample.position)
            for (const order of [1, 2]) {
                const state = BsplineRevolution.evaluateOrderedDerivativeState(surface, sample.uv, order)
                assert.deepEqual(state.point, sample[`order${order}Point`])
                assert.deepEqual(state.tangentU, sample[`order${order}U`])
                assert.deepEqual(state.tangentV, sample[`order${order}V`])
                if (order === 2) {
                    assert.deepEqual(state.secondU, sample.secondU)
                    assert.deepEqual(state.secondV, sample.secondV)
                    assert.deepEqual(state.crossDerivative, sample.crossDerivative)
                }
                Object.values(state).forEach((vector) => vector.fill(999))
            }
            const normal = BsplineRevolution.evaluateRegularNormal(surface, sample.uv)
            normal?.fill(999)
            assert.deepEqual(BsplineRevolution.evaluateParametricPosition(surface, sample.uv), sample.position)
        }
        assert.deepEqual(surface, before)
    }
})

test('prepared revolution meridians match every point sampled by the reference adaptor', () => {
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        for (const { surface, expected } of fixtures) {
            const source = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => surface)
            const probe = BsplineRevolution.prepareExtremaProbes(surface, expected.map((sample) => sample.uv[1]), source)
            assert.ok(probe)
            for (const { uv, position } of expected) {
                const actual = probe(uv)
                assert.deepEqual(actual, position)
                actual.fill(Infinity)
                assert.deepEqual(probe(uv), position)
            }
        }
    }))
})
