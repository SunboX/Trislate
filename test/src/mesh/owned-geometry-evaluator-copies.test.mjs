import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { ExactOperationGeometryKeys } from '../../../src/brep/surfaces/analytic/exact-operation-geometry-keys.mjs'
import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/** Converts a small independent surface through the ordinary trusted descriptor boundary. */
function convertedSurface() {
    return StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => ({
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        controlPoints: Array.from({ length: 3 }, (_, u) => Array.from({ length: 3 }, (_, v) => [u * 0.13, v * 0.37, u * v * 0.71])),
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [-0, 1],
        vDomain: [0, 1]
    }))
}

test('owned geometry copies share exact data witnesses while keeping independent surface evaluators', () => {
    const keys = new ExactOperationGeometryKeys(new Map())
    let source, copy, token
    StepGeometryScope.withScope(() => {
        source = convertedSurface()
        copy = StepGeometryScope.copyForIndependentEvaluation(source)
        const second = StepGeometryScope.copyForIndependentEvaluation(copy)
        assert.notEqual(copy, source)
        assert.notEqual(second, copy)
        assert.equal(copy.controlPoints, source.controlPoints)
        assert.notEqual(StepGeometryScope.descriptorOwner(copy), null)
        assert.equal(StepGeometryScope.keySource(copy), source)
        assert.equal(StepGeometryScope.keySource(second), source)
        assert.equal(createExactDataKey(copy), createExactDataKey(source))
        token = keys.resolve(source)
        assert.equal(keys.resolve(copy), token)
        assert.equal(keys.resolve(second), token)
        const context = new BsplineSurfaceEvaluationContext()
        assert.notEqual(context.resolveSurface(source), context.resolveSurface(copy))
        assert.notEqual(context.resolveSurface(copy), context.resolveSurface(second))
    })
    assert.equal(StepGeometryScope.descriptorOwner(copy), null)
    assert.equal(StepGeometryScope.keySource(copy), copy)
    copy.controlPoints[0][0][0] = 0.91
    assert.notEqual(keys.resolve(copy), token)
    StepGeometryScope.withScope(() => {
        assert.equal(StepGeometryScope.descriptorOwner(copy), null)
        assert.equal(StepGeometryScope.keySource(copy), copy)
    })
})

test('projection copy ownership rejects dropped fields and accessors and preserves foreign spread inspection', () => {
    for (const kind of ['hidden', 'getter', 'symbol', 'null-prototype']) {
        let reads = 0
        const value = kind === 'null-prototype' ? Object.assign(Object.create(null), { origin: [0, -0, 1] }) : { origin: [0, -0, 1] }
        if (kind === 'hidden') Object.defineProperty(value, 'hidden', { value: 1 })
        if (kind === 'getter')
            Object.defineProperty(value, 'angle', {
                enumerable: true,
                /** Counts the single read already performed by the ordinary spread copy. */
                get() {
                    reads += 1
                    return 0.37
                }
            })
        if (kind === 'symbol') value[Symbol('value')] = 0.71
        StepGeometryScope.withScope(() => {
            const source = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => value)
            const clone = StepGeometryScope.copyForIndependentEvaluation(source)
            assert.equal(StepGeometryScope.descriptorOwner(clone) !== null, kind === 'null-prototype')
            assert.equal(reads, kind === 'getter' ? 1 : 0)
            if (kind === 'null-prototype') assert.equal(createExactDataKey(source), createExactDataKey(clone))
        })
    }
    assert.deepEqual(
        inspectForeignCopy(StepGeometryScope.copyForIndependentEvaluation),
        inspectForeignCopy((source) => ({ ...source }))
    )
})

/** Captures the existing foreign spread's ordered observable reads. */
function inspectForeignCopy(copy) {
    const log = []
    const source = new Proxy(
        { x: -0, y: [1, 2] },
        {
            /** Records the existing own-key inspection. */
            ownKeys(object) {
                log.push('keys')
                return Reflect.ownKeys(object)
            },
            /** Records the existing data-property inspection. */
            getOwnPropertyDescriptor(object, key) {
                log.push('descriptor ' + String(key))
                return Object.getOwnPropertyDescriptor(object, key)
            },
            /** Records the existing source-value read. */
            get(object, key) {
                log.push('read ' + String(key))
                return object[key]
            }
        }
    )
    return { result: copy(source), log }
}
