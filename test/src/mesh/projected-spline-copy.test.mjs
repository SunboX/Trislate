import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { InterpolatedPcurveCopy } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolated-pcurve-copy.mjs'
import { PcurveCopyFactory } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'

test('private B-spline projection snapshots preserve line, chord and interpolated curve coefficients and endpoint state', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
    const projected = new Set()
    for (const [middle, end] of [
        [[0.5, 0.1, 0], [1, 0.1, 0]],
        [[0.5, 0.5, 0], [1, 0.9, 0]],
        [[0.5, 0.9, 0], [1, 0.1, 0]]
    ]) {
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [[0, 0.1, 0], middle, end]
        }
        const source = PcurveApproximation.build(curve, surface, { modelPrecision: 1e-7, endpointProjectionSeeds: [[0, 0.1], null] })
        projected.add(source.degree ?? source.type)
        const expected = PcurveCopyFactory.create(source)()
        const storage = { bytes: 0 }
        const copy = InterpolatedPcurveCopy.createProjectedSpline(source, storage)
        assert.ok(storage.bytes > 0)
        for (const result of [source, copy()]) {
            assert.equal(createExactDataKey(result), createExactDataKey(expected))
            assert.deepEqual(Object.getOwnPropertyDescriptors(result), Object.getOwnPropertyDescriptors(expected))
            assert.equal(Object.isFrozen(result.projectionEndpointUvs[0]), Object.isFrozen(expected.projectionEndpointUvs[0]))
            result.domain.fill(-1)
            result.endpointLineProjectionState.probes[0].fill(-1)
            result.endpointLineProjectionState.endpointProjectionSeeds[0].fill(-1)
            if (!Object.isFrozen(result.projectionEndpointUvs[0])) {
                result.projectionEndpointUvs[0].fill(-1)
            }
            if (result.type === 'line') {
                result.origin.fill(-1)
                result.direction.fill(-1)
            } else {
                result.controlPoints[0].fill(-1)
                result.knotVector.fill(-1)
            }
        }
        assert.equal(createExactDataKey(copy()), createExactDataKey(expected))
    }
    assert.deepEqual(projected, new Set(['line', 1, 3]))
})
