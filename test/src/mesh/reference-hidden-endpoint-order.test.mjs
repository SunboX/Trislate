import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
test('cloned retained pcurves preserve either reference metadata property order', () => {
    const edge = { id: 1, curve: { name: 'LINE' } },
        surface = { type: 'plane' },
        pcurve = { type: 'line', origin: [0, 0], direction: [1, 1], domain: [0, 1] }
    Object.defineProperty(pcurve, 'endpointLineProjectionState', {
        value: {
            probes: [
                [0, 0],
                [1, 1]
            ]
        },
        configurable: true
    })
    Object.defineProperty(pcurve, 'projectionEndpointUvs', { value: Object.freeze([Object.freeze([0, 0]), Object.freeze([1, 1])]) })
    edge.transferredOwnerPcurve = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], 1, surface).get(edge)
    const clone = structuredClone({ edge, surface }),
        restored = RetainedOwnerPcurve.resolveOwnerPcurve(clone.edge, { lengthUnitScale: 1 }, clone.surface)
    assert.deepStrictEqual(Reflect.ownKeys(restored), Reflect.ownKeys(pcurve))
})
test('reconstruction preserves metadata interleaved with enumerable properties', () => {
    const edge = { id: 2, curve: { name: 'LINE' } },
        surface = { type: 'plane' },
        pcurve = { type: 'line', origin: [0, 0], direction: [1, 1], domain: [0, 1] }
    Object.defineProperty(pcurve, 'projectionEndpointUvs', { value: Object.freeze([Object.freeze([0, 0]), Object.freeze([1, 1])]) })
    pcurve.endpointLineProjectionState = {
        probes: [
            [0, 0],
            [1, 1]
        ]
    }
    pcurve.extraMarker = 123
    edge.transferredOwnerPcurve = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], 1, surface).get(edge)
    const clone = structuredClone({ edge, surface }),
        restored = RetainedOwnerPcurve.resolveOwnerPcurve(clone.edge, { lengthUnitScale: 1 }, clone.surface)
    assert.deepStrictEqual(Reflect.ownKeys(restored), Reflect.ownKeys(pcurve))
})
