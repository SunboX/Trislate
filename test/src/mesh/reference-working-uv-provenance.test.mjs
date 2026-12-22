import { CylinderClassifierFace } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/constrained-cylinder-classifier-face.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-chain-utils.mjs'

const scale = 1 / 304.8

test('reference pcurve coordinates survive document conversion and invalidate after coordinate edits', () => {
    const pcurve = {
        type: 'line',
        workingUnitPcurve: { origin: [0, 0.91], direction: [1, 0] },
        parameterScaleFactor: [1, scale]
    }
    const uv = StraightPcurve.evaluateSurfaceCurve(pcurve, 0.4)
    assert.notEqual(uv[1] * scale, 0.91, 'This input exercises a lossy coordinate round trip')
    const copy = WorkingUv.clone(uv)
    assert.deepEqual(WorkingUv.read(copy, [1, scale]), [0.4, 0.91])
    assert.deepEqual(StructuredBsplinePolygon.scaleUvToGeometryBasis(copy, {
        rangeU: [0, 1], rangeV: [0, 1 / scale], deltaU: 1, deltaV: 1,
        sourceScaleV: scale, domainBoundsU: [0, 1], domainBoundsV: [0, 1]
    }), [0.4, 0.91])
    assert.equal(WorkingUv.read(copy, [1, 1]), null, 'Another working unit cannot reuse these coordinates')
    copy[0] += 0.1
    assert.equal(WorkingUv.read(copy, [1, scale]), null, 'A modified coordinate cannot keep stale provenance')
})

test('wire ordering and endpoint ownership preserve exact working coordinates for cylinder range bounds', () => {
    /** Creates independent samples with working coordinates that document conversion cannot reproduce. */
    const sample = (u, v) => ({
        position: [u, v / scale, 0],
        uv: WorkingUv.retain([u, v / scale], [u, v], [1, scale])
    })
    const chains = [[sample(0, 0.91), sample(1, 0.91)], [sample(1, 0.91), sample(1, 0)], [sample(1, 0), sample(0, 0.91)]]
    const ordered = EdgeSampleChainUtils.orderConnectedWire(chains)
    const healed = EdgeSampleChainUtils.healOrderedWire(ordered)
    for (const chain of healed) {
        for (const point of chain.samples) {
            assert.deepEqual(WorkingUv.read(point.uv, [1, scale]), [point.position[0], point.position[1] === 0 ? 0 : 0.91])
        }
    }
    const surface = {
        type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2
    }
    const geometryScale = CylinderClassifierFace.buildCylinderRangeScale(healed.flatMap((chain) => chain.samples.map((point) => point.uv)), surface, {
        linearDeflection: 0.01, angularDeflection: 0.5, lengthUnitScale: scale
    })
    assert.deepEqual(geometryScale.domainBoundsV, [0, 0.91])
    assert.equal(geometryScale.computedVRange, 0.91)
})
