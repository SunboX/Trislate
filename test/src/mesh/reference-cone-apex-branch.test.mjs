import { ConeEndpointPcurve } from '../../../src/mesh/sampler/cone/generated-endpoint-pcurve.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

// Synthetic points on opposite sides of the cone apex branch during parameter recovery.
// Expected slant parameters were recorded from the reference diagnostic module.
const referenceCases = [
    { angle: 0.0903841357885, z: -11.033744027745552, uv: [3.3389882134396736, -11.171015532551515] },
    { angle: 0.18183413578849997, z: -5.438772031807888, uv: [3.3389882134396736, -5.714355423620691] },
    { angle: 0.2249241357885, z: -4.370714696676472, uv: [3.3389882134396736, -4.7111026266785245] },
    { angle: 0.22988413578849998, z: -4.273118059999538, uv: [3.3389882134396736, -4.620946329348948] }
]

for (const entry of referenceCases) {
    test(`reference cone apex branch uses transferred tangent at angle ${entry.angle}`, () => {
        const surface = {
            type: 'cone',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: 1,
            semiAngle: entry.angle
        }
        const point = [1, 0.2, entry.z]
        assert.deepEqual(ConeEndpointPcurve.projectConeParameters(surface, point), entry.uv)
        // The generic surface API retains a signed angle; its periodic
        // representative must still select reference's same apex branch.
        assert.equal(AnalyticGeometry.projectToSurface(surface, point)[0] + 2 * Math.PI, entry.uv[0])
    })
}
