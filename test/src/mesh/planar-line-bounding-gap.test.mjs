import { StepMeshBuilder } from '../../../src/mesh/mesh-builder.mjs'
import { measurePlanarLineTolerance } from '../../../src/mesh/sampler/planar/line-tolerance.mjs'
import { measureSharedParameterPcurveTolerance } from '../../../src/mesh/sampler/pcurves/shared-parameter-validation.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { createRequire } from 'node:module'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { resolvePlate } from '../helpers/planar-plate-fixtures.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

/**
 * Builds a plane face with a straight boundary whose endpoint is slightly off its support.
 *
 * @param {number} offset Endpoint displacement from the plane.
 * @returns {object[]} Generic topological face list.
 */
function buildDisplacedPlanarBoundary(offset) {
    const point = { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] }
    const axis = { name: 'DIRECTION', linkedArgs: ['', [0, 0, 1]] }
    const reference = { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
    const placement = { name: 'AXIS2_PLACEMENT_3D', linkedArgs: ['', point, axis, reference] }
    return [
        {
            surface: { entity: { name: 'PLANE', linkedArgs: ['', placement] } },
            bounds: [
                {
                    edges: [
                        {
                            id: -1,
                            curveType: 'LINE',
                            curve: null,
                            sourceCurveType: 'POLY_LOOP',
                            startVertexId: 1,
                            endVertexId: 2,
                            start: [1, 0, 0],
                            end: [1, 1, offset]
                        }
                    ]
                }
            ]
        }
    ]
}

test('planar straight boundaries retain the reference projection-validation tolerance', () => {
    // Measured by tracing a synthetic displaced four-vertex POLY_LOOP.
    assert.equal(MeshingBounds.resolveFacesBoxGap(buildDisplacedPlanarBoundary(0.002)), 0.00200002100000775)
    assert.equal(MeshingBounds.resolveFacesBoxGap(buildDisplacedPlanarBoundary(0)), 1e-7)
})

test('a projected straight line retains the interior maximum on the reference 23-station lattice', () => {
    const [c, s] = [0.9210609940028851, 0.3894183423086505]
    const plane = { type: 'plane', origin: [0, 0, 0], xAxis: [c, s, 0], yAxis: [-s, c, 0], zAxis: [0, 0, 1] }
    const [u, v] = [0.9582438755126972, 0.28595222510483553]
    const pcurve = { type: 'line', origin: [0, 0], direction: [u, v] }
    const line = { type: 'line', origin: [0, 0, 0], direction: [u * c - v * s, u * s + v * c, 0] }
    const first = -7
    const last = 1
    const expected = measureSharedParameterPcurveTolerance(line, plane, pcurve, { domain: [first, last] })
    assert.equal(measurePlanarLineTolerance(line, plane, pcurve, first, last), expected)
    for (const endpoint of [first, last]) {
        const dx = endpoint * line.direction[0] - (endpoint * u * c - endpoint * v * s)
        const dy = endpoint * line.direction[1] - (endpoint * u * s + endpoint * v * c)
        assert.ok(expected > Math.sqrt(dx * dx + dy * dy) * 1.00001)
    }
})

test('shared faceted boundaries preserve the first reference line origin across reversed owners', () => {
    const first = buildDisplacedPlanarBoundary(0.002)[0]
    const second = structuredClone(first)
    const edge = first.bounds[0].edges[0]
    const startPoint = edge.start
    edge.start = edge.end
    edge.end = startPoint
    edge.startVertexId = 2
    edge.endVertexId = 1
    second.bounds[0].edges[0].id = -2
    assert.equal(MeshingBounds.resolveFacesBoxGap([first, second]), 0.0020000200000000004)
})

/**
 * Measures the reference working-unit budget on a displaced polyloop before triangulation.
 * @returns {Promise<{linked: object,semantic: object,budget: object}>} Parsed model and measured budget.
 */
async function displacedPlate() {
    const { bytes, faceId } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0.002],
            [0, 1, 0]
        ],
        [[0, 1, 2, 3]],
        { faceted: true, lengthUncertainty: 0.003 }
    )
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const result = reference.ReadStepFileWithTrace(bytes, null, {
        traceOnly: true,
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        faceIds: [faceId]
    })
    assert.equal(result.success, true)
    return { ...resolvePlate(bytes), budget: result.trace.meshingSettings }
}

test('faceted planar projection tolerance contributes to the whole reference meshing budget', async () => {
    const { linked, semantic, budget } = await displacedPlate()
    const { faces, settings } = getRootFaces(linked, semantic)
    assert.ok(budget.boundingBoxGap > 0.002)
    assert.equal(MeshingBounds.resolveFacesBoxGap(faces), budget.boundingBoxGap)
    const referenceLinearDeflection = budget.linearDeflection
    assert.ok(Math.abs(settings.workingLinearDeflection - referenceLinearDeflection) <= Number.EPSILON)
})

test('public free-shape budgets preserve working-unit planar projection arithmetic', async () => {
    const { linked, semantic, budget } = await displacedPlate()
    const captured = new Error('Public meshing settings captured')
    let actual = null
    await assert.rejects(
        StepMeshBuilder.buildAsync(linked, semantic, null, {
            parallelMesh: {
                /**
                 * Captures the public budget without running unrelated face meshers.
                 * @param {object[]} jobs Prepared meshing jobs with working-unit settings.
                 * @returns {Promise<never>} Rejects with the sentinel once settings are available.
                 */
                runMeshJobs: async (jobs) => {
                    actual = jobs[0].options.meshingSettings.workingLinearDeflection
                    throw captured
                }
            }
        }),
        (error) => error === captured
    )
    assert.equal(actual, budget.linearDeflection)
})
