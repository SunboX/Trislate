import assert from 'node:assert/strict'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'

test('missing-seam chord settings equal the two-step spread of the seam options', async () => {
    const bytes = buildSeparateCircularCylinderFixture({ holes: [{ startAngle: 0.75, endAngle: 1.53, lower: 1.1, upper: 3.2 }] })
    const captures = []
    const result = await ReadStepFile(bytes, null, {
        parallelMesh: {
            /**
             * Applies missing seam repair on each two-wire cylinder while recording the chord settings.
             * @param {object[]} jobs Mesh jobs of the import.
             * @param {function(object): Promise<object>} run Default job runner.
             * @returns {Promise<object[]>} Completed jobs.
             */
            async runMeshJobs(jobs, run) {
                const build = CylinderEndpointPcurve.buildRetainedPcurve
                const readCache = BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache
                let options = null
                let lastCache = null
                BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache = function (...args) {
                    lastCache = readCache.apply(this, args)
                    return lastCache
                }
                CylinderEndpointPcurve.buildRetainedPcurve = function (curve, surface, domain, settings, readOnly) {
                    captures.push({ options, settings, cache: lastCache })
                    return build.call(this, curve, surface, domain, settings, readOnly)
                }
                try {
                    for (const job of jobs) {
                        for (const face of job.faces) {
                            const surface = AnalyticGeometry.describeSurface(face.surface?.entity)
                            if (surface?.type === 'cylinder' && face.bounds.length >= 2) {
                                options = { ...job.options.meshingSettings, includeSingleClosedRail: true }
                                PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, Math.PI * 2, options)
                            }
                        }
                    }
                } finally {
                    CylinderEndpointPcurve.buildRetainedPcurve = build
                    BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache = readCache
                }
                return Promise.all(jobs.map(run))
            }
        }
    })
    assert.equal(result.success, true)
    const direct = captures.filter((capture) => capture.options && capture.settings.includeSingleClosedRail === true)
    assert.ok(direct.length > 0, 'The fixture reaches the generated cylinder chord')
    for (const { options, settings, cache } of direct) {
        assert.notEqual(settings, options)
        const expected = {
            ...{ ...options, endpointProjectionSeeds: settings.endpointProjectionSeeds },
            endpointProjectionCache: cache,
            workingCurveDomain: settings.workingCurveDomain
        }
        assert.deepStrictEqual(Reflect.ownKeys(settings), Reflect.ownKeys(expected))
        for (const key of Reflect.ownKeys(expected)) {
            const descriptor = Object.getOwnPropertyDescriptor(settings, key)
            assert.ok(descriptor.writable && descriptor.enumerable && descriptor.configurable, String(key))
            assert.ok(Object.is(settings[key], expected[key]), String(key))
        }
        assert.equal(settings.endpointProjectionCache, cache)
    }
    assert.equal(new Set(direct.map((capture) => capture.settings)).size, direct.length)
})

test('a cached periodic donor context no longer reads the donor bounds', () => {
    let boundReads = 0
    const owner = {
        faceId: 3,
        faceSameSense: true,
        surface: { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 2 },
        get faceBoundEdges() {
            boundReads += 1
            return []
        },
        faceBoundSameSenses: []
    }
    const settings = { edgeOwnerSamplingInputs: new Map([[7, [owner]]]), lengthUnitScale: 1, modelPrecision: 1e-7 }
    const first = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts({ id: 7 }, [0, 1], settings)
    const second = CylinderSplineCuts.resolvePeriodicCylinderOwnerCuts({ id: 7 }, [0, 1], settings)
    assert.deepStrictEqual(first, [])
    assert.deepStrictEqual(second, first)
    // A face without two wires selects no seam. Only the first, uncached owner visit builds its face.
    assert.equal(boundReads, 1)
})
