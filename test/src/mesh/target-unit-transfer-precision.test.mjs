import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'

test('derived shape gaps retain the reference face tolerance floor after target unit conversion', () => {
    const sourceUnit = { name: 'millimeter', scale: 1 }
    const box = { min: [-3, -2, -1], max: [4, 5, 6] }
    for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
        const scale = LengthUnitUtils.transferUnitScale(sourceUnit, linearUnit)
        for (const derivedGap of [2e-7, 2.4e-6, 8e-5, 0.003]) {
            const settings = SurfaceSampler.buildMeshingSettingsForBoundingBox([], { linearUnit }, sourceUnit, box, derivedGap, {
                skipTopologyMaps: true,
                minimumAverageDimension: 0
            })
            // STEP face construction makes faces at linear tolerance;
            // Shape bounding box expansion retains the larger face/edge tolerance as the gap.
            const gap = Math.max(derivedGap * scale, 1e-7)
            const minimum = box.min.map((coordinate) => coordinate * scale - gap)
            const maximum = box.max.map((coordinate) => coordinate * scale + gap)
            const average = (maximum[0] - minimum[0] + (maximum[1] - minimum[1]) + (maximum[2] - minimum[2])) / 3
            assert.equal(settings.boundingBoxGap, Math.max(derivedGap, 1e-7 / scale))
            assert.equal(settings.workingLinearDeflection, average * 0.001)
            assert.ok(Math.abs(settings.linearDeflection * scale - average * 0.001) < 1e-18)
        }
    }
})

test('missing STEP uncertainty uses the default precision in the requested working unit', () => {
    const sourceUnit = { name: 'inch', scale: 25.4 }
    for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
        const scale = LengthUnitUtils.transferUnitScale(sourceUnit, linearUnit)
        const expected = 0.001 / scale
        assert.equal(SurfaceSampler.resolveModelPrecisionInDocumentUnits(sourceUnit, scale), expected)
        assert.equal(SurfaceSampler.resolveRepairPrecisionInDocumentUnits(sourceUnit, scale), expected)
        const settings = SurfaceSampler.buildMeshingSettingsForBoundingBox([], { linearUnit }, sourceUnit, { min: [0, 0, 0], max: [1, 2, 3] }, 1e-7, {
            skipTopologyMaps: true
        })
        assert.equal(settings.modelPrecision, expected)
        assert.equal(settings.repairPrecision, expected)
        assert.equal(settings.workingRepairPrecision, 0.001)
    }
})

test('declared STEP uncertainty remains in source coordinates across target unit changes', () => {
    const sourceUnit = { name: 'inch', scale: 25.4, precision: 2e-5 }
    for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
        const scale = LengthUnitUtils.transferUnitScale(sourceUnit, linearUnit)
        assert.equal(SurfaceSampler.resolveModelPrecisionInDocumentUnits(sourceUnit, scale), sourceUnit.precision)
        assert.equal(
            SurfaceSampler.resolveRepairPrecisionInDocumentUnits(sourceUnit, scale),
            Number((sourceUnit.precision * scale).toPrecision(6)) / scale
        )
    }
})

test('a conversion factor adjacent to one still scales reference projected curve and surface poles', async () => {
    const { BsplinePcurveWalk } = await import('../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs')
    const point = [0.1875, 0.216999999999986, 2.5e-17]
    const curve = { controlPoints: [point] }
    const surface = { controlPoints: [[point]] }
    for (const scale of [1 + Number.EPSILON, 1 - Number.EPSILON / 2]) {
        const result = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, {
            lengthUnitScale: scale,
            modelPrecision: 0.001 / scale,
            workingModelPrecision: 0.001
        })
        const expected = point.map((component) => component * scale)
        assert.deepEqual(result.curve.controlPoints[0], expected)
        assert.deepEqual(result.surface.controlPoints[0][0], expected)
        assert.equal(result.options.modelPrecision, 0.001)
        assert.deepEqual(curve.controlPoints[0], point)
    }
})

test('synthetic STEP import keeps missing and declared uncertainty distinct in every target unit', async () => {
    const { createPlanarWireFixture } = await import('../helpers/planar-wire-fixture.mjs')
    const { ReadStepFile } = await import('../../../src/index.mjs')
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [2, 0, 0],
            [2, 1, 0],
            [0, 1, 0]
        ],
        [[0, 1, 2, 3]],
        { millimetersPerUnit: 25.4, lengthUnitName: 'generic length' }
    )
    const declaredSource = new TextDecoder().decode(bytes)
    for (const declared of [false, true]) {
        const source = declared ? declaredSource : declaredSource.replace(/GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT\(\(#[0-9]+\)\)/, '')
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            const jobs = []
            const result = await ReadStepFile(
                new TextEncoder().encode(source),
                { linearUnit },
                {
                    parallelMesh: {
                        async runMeshJobs(inputs, runJob) {
                            jobs.push(...inputs)
                            return Promise.all(inputs.map(runJob))
                        }
                    }
                }
            )
            assert.equal(result.success, true)
            assert.ok(jobs.length > 0)
            for (const job of jobs) {
                const settings = job.options.meshingSettings
                const expected = declared ? 1e-7 : 0.001 / settings.lengthUnitScale
                assert.equal(settings.modelPrecision, expected)
            }
        }
    }
})

test('face precision correction uses the edge midpoint box and does not leak between connected owners', async () => {
    const { resolveFaceRepairSettings } = await import('../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs')
    /** Builds one generic retained quadratic edge on an otherwise unused support. */
    function faceWithCurve(poles) {
        return {
            bounds: [
                {
                    edges: [
                        {
                            curve: {
                                name: 'B_SPLINE_CURVE_WITH_KNOTS',
                                linkedArgs: [
                                    '',
                                    2,
                                    poles.map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] })),
                                    '.UNSPECIFIED.',
                                    '.F.',
                                    '.F.',
                                    [3, 3],
                                    [0, 1]
                                ]
                            },
                            transferredParameterRange: [0, 1],
                            start: poles[0],
                            end: poles.at(-1)
                        }
                    ]
                }
            ]
        }
    }
    const settings = { lengthUnitScale: 1, modelPrecision: 0.1, repairPrecision: 0.1, workingRepairPrecision: 0.1 }
    const small = faceWithCurve([
        [0, 0, 0],
        [0.02, 0.04, 0],
        [0.04, 0, 0]
    ])
    const corrected = resolveFaceRepairSettings(small, settings)
    assert.equal(corrected.workingRepairPrecision, (Math.sqrt(0.04 ** 2 + 0.02 ** 2) / 2) * 1.00001)
    assert.equal(corrected.modelPrecision, settings.modelPrecision)
    const large = faceWithCurve([
        [0, 0, 0],
        [1, 2, 0],
        [2, 0, 0]
    ])
    assert.equal(resolveFaceRepairSettings(large, corrected).repairPrecision, settings.repairPrecision)
    const collapsed = faceWithCurve([
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0]
    ])
    assert.equal(resolveFaceRepairSettings(collapsed, settings), settings)
})

test('face precision measures reference line distances independently of the STEP vector magnitude', async () => {
    const { resolveFaceRepairSettings } = await import('../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs')
    const settings = { lengthUnitScale: 1, modelPrecision: 0.02, repairPrecision: 0.02, workingRepairPrecision: 0.02 }
    const face = {
        bounds: [
            {
                edges: [
                    {
                        curve: {
                            name: 'LINE',
                            linkedArgs: [
                                '',
                                { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] },
                                { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }, 0.1] }
                            ]
                        },
                        start: [0, 0, 0],
                        end: [0.1, 0, 0],
                        transferredParameterRange: [0, 0.1]
                    }
                ]
            }
        ]
    }
    // Topology repair sees a 0.1 long 3D line edge, whose half-size exceeds precision.
    assert.equal(resolveFaceRepairSettings(face, settings), settings)
})
