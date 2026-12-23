import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const bytes = buildSeparateCircularCylinderFixture({ coneContinuation: true, firstAngle: 0.41, secondAngle: 2.23 })

for (const parameters of [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 1 }
]) {
    test(`shared surfaces retain independent reference projection histories: ${JSON.stringify(parameters)}`, async () => {
        const reference = await referenceReady
        const actual = await ReadStepFile(bytes, parameters)
        const expected = reference.ReadStepFile(bytes, parameters)
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
        assert.equal(isDeepStrictEqual(actual, expected), true, 'raw positions, normals, connectivity and metadata must match reference')
    })
}

test('a surface-owned endpoint cache is unaffected by other supports at the same 3D points', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [
            [0, 0, 0],
            [1, 0, 0]
        ],
        knotVector: [0, 0, 1, 1],
        domain: [0, 1],
        weights: null
    }
    const edge = {
        id: 1,
        curve: { reversedBsplineCurve: curve },
        start: [0, 0, 0],
        end: [1, 0, 0],
        curveMatchesEdgeOrientation: true
    }
    const owner = { type: 'cone' }
    const cache = []
    const settings = {
        storedPcurveProjectionCache: cache,
        storedPcurveProjectionSurface: owner,
        lengthUnitScale: 1,
        modelPrecision: 1e-7
    }
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
        edge,
        settings,
        [
            [0.1, 2],
            [0.2, 2]
        ],
        owner
    )
    assert.equal(cache.length, 2)
    const retained = structuredClone(cache)
    for (const other of [{ type: 'cylinder' }, { type: 'cone' }]) {
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
            edge,
            settings,
            [
                [1, 7],
                [2, 7]
            ],
            other
        )
        assert.deepEqual(cache, retained)
        assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, other), [null, null])
    }
    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, owner), [
        [0.1, 2],
        [0.2, 2]
    ])
})
