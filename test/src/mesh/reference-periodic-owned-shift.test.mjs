import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { CylinderBoundaryPcurves } from '../../../src/mesh/sampler/cylinder/boundary-pcurve-endpoints.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { replayGeneratedCylinderWirePcurves } from '../../../src/mesh/sampler/cylinder/generated-cylinder-wire-pcurves.mjs'

for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
    test(`privately owned shift passes retain independent coefficients and exact working UVs at ${scale}`, () => {
        const pcurve = {
            type: 'line',
            origin: [0.3, 0.91 / scale, 0],
            direction: [1, 0, 0],
            workingUnitPcurve: { type: 'line', origin: [0.3, 0.91, 0], direction: [1, 0, 0] },
            parameterScaleFactor: [1, scale]
        }
        const original = [
            [0, 1],
            [1, 2],
            [2, 0]
        ].map((parameters, index) =>
            parameters.map((parameter) => {
                const curve = structuredClone(pcurve)
                curve.origin[0] += index * Math.PI * 2
                curve.workingUnitPcurve.origin[0] += index * Math.PI * 2
                return { parameter, pcurve: curve, uv: StraightPcurve.evaluateSurfaceCurve(curve, parameter) }
            })
        )
        // Every chain represents one retained curve shared by its endpoint samples.
        for (const chain of original) chain[1].pcurve = chain[0].pcurve
        const snapshot = structuredClone(original)
        let expected = original
        let owned = structuredClone(original)
        const identity = owned
        for (let pass = 0; pass < 2; pass += 1) {
            expected = CylinderBoundaryPcurves.alignCircularCylinderPcurvePeriods(expected)
            owned = CylinderBoundaryPcurves.alignOwnedCircularCylinderPcurvePeriods(owned)
            assert.equal(owned, identity)
            assert.deepEqual(owned, expected)
            for (const [index, chain] of owned.entries()) {
                for (const [endpoint, sample] of chain.entries()) {
                    assert.deepEqual(
                        WorkingUv.read(sample.uv, [1, scale]),
                        WorkingUv.read(expected[index][endpoint].uv, [1, scale])
                    )
                }
            }
        }
        assert.deepEqual(original, snapshot, 'The copying API and owned repair cannot mutate another owner')
        owned[0][0].uv[0] = 999
        assert.deepEqual(original, snapshot)
    })
}

test('scalar bounds queries preserve full line evaluation arithmetic including signed zero', () => {
    for (const pcurve of [
        { origin: [-0, 0.91], direction: [-0, 1] },
        {
            origin: [3.17, -0.91],
            direction: [-0.37, 0.81],
            workingUnitPcurve: { origin: [3.17, -0.91], direction: [-0.37, 0.81] },
            parameterScaleFactor: [1, 1 / 304.8]
        }
    ]) {
        for (const parameter of [-0, 0, -2.7, 0.13, 1e7]) {
            const full = StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
            for (const axis of [0, 1]) assert.ok(Object.is(StraightPcurve.evaluatePcurveCoordinate(pcurve, parameter, axis), full[axis]))
        }
    }
})

test('mixed pcurves discard stale UV provenance between repeated reference shifts', () => {
    const origins = [-3.5 * Math.PI, 0.3 * Math.PI, 0.6 * Math.PI, -1.95 * Math.PI]
    const directions = [0.4, -0.45, 0.36, -0.003]
    const edges = origins.map((_, id) => ({
        id,
        start: [id, 0, 0],
        end: [id, 1, 0],
        curveMatchesEdgeOrientation: id !== 3
    }))
    const chains = origins.map((u, index) => {
        const line = { type: 'line', origin: [u, 1, 0], direction: [directions[index], 0.1, 0] }
        const pcurve = { ...line, parameterScaleFactor: [1, 1], workingUnitPcurve: structuredClone(line) }
        return [0, 0.5, 1].map((parameter) => ({ parameter, pcurve, uv: StraightPcurve.evaluateSurfaceCurve(pcurve, parameter) }))
    })
    // A discontinuous representation takes the reference in-place translation fallback.
    chains[2][2].pcurve = { ...chains[2][2].pcurve }
    const original = chains[2][0].uv.slice()
    assert.deepEqual(WorkingUv.read(chains[2][0].uv, [1, 1]), original)
    const shifted = replayGeneratedCylinderWirePcurves(edges, chains, false, 2)
    assert.deepEqual(shifted[2][0].uv, original)
    assert.equal(WorkingUv.read(shifted[2][0].uv, [1, 1]), null)
    assert.deepEqual(WorkingUv.read(chains[2][0].uv, [1, 1]), original)
})
