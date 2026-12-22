import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('cloned retained pcurves preserve private endpoint provenance and property order', () => {
    const sourceCurve = { name: 'LINE' }
    const edge = { id: 1, curve: sourceCurve }
    const surface = { type: 'bspline_surface', uDegree: 1, vDegree: 1 }
    const pcurve = { type: 'line', origin: [0, 0], direction: [1, 1], domain: [0, 1] }
    const endpoints = Object.freeze([Object.freeze([0, 0]), Object.freeze([1, 1])])
    Object.defineProperty(pcurve, 'projectionEndpointUvs', { value: endpoints })
    Object.defineProperty(pcurve, 'endpointLineProjectionState', {
        value: {
            probes: [
                [0, 0],
                [1, 1]
            ]
        },
        configurable: true
    })
    const records = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], 1, surface)
    edge.transferredOwnerPcurve = records.get(edge)
    const clone = structuredClone({ edge, surface })
    const restored = RetainedOwnerPcurve.resolveOwnerPcurve(clone.edge, { lengthUnitScale: 1 }, clone.surface)
    assert.deepStrictEqual(Reflect.ownKeys(restored), Reflect.ownKeys(pcurve))
    assert.deepStrictEqual(restored.projectionEndpointUvs, endpoints)
    assert.equal(Object.getOwnPropertyDescriptor(restored, 'projectionEndpointUvs').enumerable, false)
    assert.ok(Object.isFrozen(restored.projectionEndpointUvs))
    assert.ok(restored.projectionEndpointUvs.every(Object.isFrozen))
    assert.deepStrictEqual(restored.endpointLineProjectionState, pcurve.endpointLineProjectionState)
})

test('cloned retained pcurves preserve mutable hidden endpoint arrays', () => {
    const edge = { id: 2, curve: { name: 'LINE' } }
    const surface = { type: 'plane' }
    const pcurve = { type: 'line', origin: [0, 0], direction: [1, 1], domain: [0, 1] }
    Object.defineProperty(pcurve, 'projectionEndpointUvs', {
        value: [
            [0, 0],
            [1, 1]
        ],
        configurable: true
    })
    edge.transferredOwnerPcurve = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], 1, surface).get(edge)
    const clone = structuredClone({ edge, surface })
    const restored = RetainedOwnerPcurve.resolveOwnerPcurve(clone.edge, { lengthUnitScale: 1 }, clone.surface)
    assert.equal(Object.isFrozen(restored.projectionEndpointUvs), false)
    assert.equal(Object.isFrozen(restored.projectionEndpointUvs[0]), false)
    restored.projectionEndpointUvs[0][0] = 7
    assert.equal(restored.projectionEndpointUvs[0][0], 7)
})
