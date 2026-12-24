import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

import { createBsplineCurveEntity, createSplitSplineBoundaryFixture } from './synthetic-spline-boundary.helpers.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('lazily projects a cylindrical B-spline predecessor before reading its endpoint seed', () => {
    for (const radius of [1, 2]) {
        const first = {
            id: 101,
            curve: createBsplineCurveEntity([
                [radius, 0, 0],
                [radius, 0, 0.5],
                [radius, 0, 1]
            ]),
            curveMatchesEdgeOrientation: true,
            start: [radius, 0, 0],
            end: [radius, 0, 1]
        }
        const next = {
            id: 102,
            curve: createBsplineCurveEntity([
                [radius, 0, 1],
                [radius, 0, 1.5],
                [radius, 0, 2]
            ]),
            curveMatchesEdgeOrientation: true,
            start: [radius, 0, 1],
            end: [radius, 0, 2]
        }
        const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius }
        const owner = { faceId: 103, surface, faceBoundEdges: [[first, next]], boundEdges: [first, next] }
        const settings = {
            lengthUnitScale: 1,
            modelPrecision: 1e-7,
            edgeOwnerSamplingInputs: new Map([[first.id, [owner]], [next.id, [owner]]])
        }

        // A cloned worker job has the same wire but no process-local projection cache.
        for (const state of [{ next, surface, settings }, structuredClone({ next, surface, settings })]) {
            assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(state.next, state.settings, state.surface), [[0, 1], null])
        }
    }
})

test('stored pcurve projection follows the reference per-wire endpoint cache instead of edge orientation', () => {
    const firstEdge = {
        id: 1,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        curveMatchesEdgeOrientation: true,
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const reversedWalkEdge = {
        id: 2,
        curve: createBsplineCurveEntity([
            [2, 0, 0],
            [1.5, 0, 0],
            [1, 0, 0]
        ]),
        curveMatchesEdgeOrientation: true,
        start: [2, 0, 0],
        end: [1, 0, 0]
    }
    const owner = {
        faceId: 10,
        surface: { type: 'bspline_surface' },
        faceBoundEdges: [[firstEdge, reversedWalkEdge]],
        boundEdges: [firstEdge, reversedWalkEdge]
    }
    const settings = {
        lengthUnitScale: 1,
        edgeOwnerSamplingInputs: new Map([
            [firstEdge.id, [owner]],
            [reversedWalkEdge.id, [owner]]
        ])
    }

    assert.equal(BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(firstEdge, settings), false)
    assert.equal(BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(reversedWalkEdge, settings), true)
})

test('stored pcurve projection continues nearby endpoints from the previous reference cache UV', () => {
    const firstEdge = {
        id: 11,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const continuedEdge = {
        id: 12,
        curve: createBsplineCurveEntity([
            [1.00005, 0, 0],
            [1.5, 0, 0],
            [2, 0, 0]
        ]),
        start: [1.00005, 0, 0],
        end: [2, 0, 0]
    }
    const owner = {
        faceId: 20,
        surface: { type: 'bspline_surface' },
        faceBoundEdges: [[firstEdge, continuedEdge]],
        boundEdges: [firstEdge, continuedEdge]
    }
    const settings = {
        lengthUnitScale: 25.4,
        modelPrecision: 0.0001,
        edgeOwnerSamplingInputs: new Map([
            [firstEdge.id, [owner]],
            [continuedEdge.id, [owner]]
        ])
    }

    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(firstEdge, settings, [
        [0.25, 0.5],
        [0.75, 1.5]
    ])

    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(continuedEdge, settings), [[0.75, 1.5], null])
})

test('stored pcurve projection tests the previous curve end before its start at a closed endpoint', () => {
    const closedEdge = {
        id: 13,
        curve: createBsplineCurveEntity([
            [1, 0, 0],
            [0, 1, 0],
            [1, 0, 0]
        ]),
        start: [1, 0, 0],
        end: [1, 0, 0]
    }
    const continuedEdge = {
        id: 14,
        curve: createBsplineCurveEntity([
            [2, 0, 0],
            [1.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [2, 0, 0],
        end: [1, 0, 0]
    }
    const owner = {
        faceId: 21,
        surface: { type: 'bspline_surface' },
        faceBoundEdges: [[closedEdge, continuedEdge]],
        boundEdges: [closedEdge, continuedEdge]
    }
    const settings = {
        lengthUnitScale: 1,
        modelPrecision: 1e-7,
        edgeOwnerSamplingInputs: new Map([
            [closedEdge.id, [owner]],
            [continuedEdge.id, [owner]]
        ])
    }

    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(closedEdge, settings, [
        [Math.PI * 2, 1],
        [0, 1]
    ])

    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(continuedEdge, settings), [null, [0, 1]])
})

test('stored pcurve projection reverses the endpoint cache walk for an opposed face bound', () => {
    const firstSourceEdge = {
        id: 21,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const secondSourceEdge = {
        id: 22,
        curve: createBsplineCurveEntity([
            [2, 0, 0],
            [1.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [2, 0, 0],
        end: [1, 0, 0]
    }
    const owner = {
        faceId: 30,
        surface: { type: 'bspline_surface' },
        faceBoundSameSenses: [false],
        faceBoundEdges: [[firstSourceEdge, secondSourceEdge]],
        boundEdges: [firstSourceEdge, secondSourceEdge]
    }
    const settings = {
        lengthUnitScale: 1,
        edgeOwnerSamplingInputs: new Map([
            [firstSourceEdge.id, [owner]],
            [secondSourceEdge.id, [owner]]
        ])
    }

    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(secondSourceEdge, settings, [
        [0.25, 0.5],
        [0.75, 1.5]
    ])

    assert.equal(BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(firstSourceEdge, settings), true)
    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(firstSourceEdge, settings), [null, [0.75, 1.5]])
})

test('stored pcurve projection preserves source order when both face and bound senses are opposed', () => {
    const firstSourceEdge = {
        id: 25,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const secondSourceEdge = {
        id: 26,
        curve: createBsplineCurveEntity([
            [2, 0, 0],
            [1.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [2, 0, 0],
        end: [1, 0, 0]
    }
    const owner = {
        faceId: 35,
        faceSameSense: false,
        surface: { type: 'bspline_surface' },
        faceBoundSameSenses: [false],
        faceBoundEdges: [[firstSourceEdge, secondSourceEdge]],
        boundEdges: [firstSourceEdge, secondSourceEdge]
    }
    const settings = {
        lengthUnitScale: 1,
        edgeOwnerSamplingInputs: new Map([
            [firstSourceEdge.id, [owner]],
            [secondSourceEdge.id, [owner]]
        ])
    }

    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(firstSourceEdge, settings, [
        [0.25, 0.5],
        [0.75, 1.5]
    ])

    assert.equal(BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(firstSourceEdge, settings), false)
    assert.equal(BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(secondSourceEdge, settings), true)
    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(secondSourceEdge, settings), [null, [0.75, 1.5]])
})

test('stored pcurve projection prepares an opposed-bound predecessor before resolving its endpoint seed', async () => {
    const firstSourceEdge = {
        id: 31,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curveMatchesEdgeOrientation: true,
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const secondSourceEdge = {
        id: 32,
        curve: createBsplineCurveEntity([
            [2, 0, 0],
            [1.5, 0, 0],
            [1, 0, 0]
        ]),
        curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
        curveMatchesEdgeOrientation: true,
        start: [2, 0, 0],
        end: [1, 0, 0]
    }
    const surface = {
        type: 'bspline_surface',
        sourceKind: 'direct',
        controlPoints: [
            [
                [0, 0, 0],
                [0, 2, 0]
            ],
            [
                [2, 0, 0],
                [2, 2, 0]
            ]
        ],
        uDegree: 1,
        vDegree: 1,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [2, 2],
        vMultiplicities: [2, 2],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        uPeriodic: false,
        vPeriodic: false,
        uClosed: false,
        vClosed: false,
        weights: null
    }
    const owner = {
        faceId: 40,
        surface,
        faceBoundSameSenses: [false],
        faceBoundEdges: [[firstSourceEdge, secondSourceEdge]],
        boundEdges: [firstSourceEdge, secondSourceEdge]
    }
    const settings = {
        lengthUnitScale: 1,
        modelPrecision: 1e-7,
        edgeOwnerSamplingInputs: new Map([
            [firstSourceEdge.id, [owner]],
            [secondSourceEdge.id, [owner]]
        ])
    }

    const fixture = createSplitSplineBoundaryFixture()
    const reference = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const result = reference.ReadStepFileWithTrace(new TextEncoder().encode(fixture.source), null, {
        faceIds: [fixture.faceId],
        edgeIds: [fixture.predecessorEdgeId],
        traceOnly: true,
        recordControlReplay: false,
        recordSurfaceReplay: false,
        recordFrontierReplay: false
    })
    assert.equal(result.success, true)
    const predecessor = result.trace.edges.find((edge) => edge.edgeId === fixture.predecessorEdgeId)
    assert.equal(predecessor?.pcurveDegree, 1)
    // Reference line fitting retains the raw projection residual in its pcurve and endpoint cache;
    // the mathematically exact support-boundary coordinate is not the cached numerical result.
    const referenceEndpoint = predecessor.pcurvePoles.at(-1)
    assert.deepEqual(referenceEndpoint, [0.5, -1.202109158743303e-17])
    assert.deepEqual(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(firstSourceEdge, settings, surface), [null, referenceEndpoint])
})

test('stored projection endpoint seeds retain their transferred UV coordinates through cache copies', async () => {
    const { WorkingUv } = await import('../../../src/mesh/sampler/geometry/working-point.mjs')
    const first = {
        id: 101,
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0, 0],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const next = {
        id: 102,
        curve: createBsplineCurveEntity([
            [1, 0, 0],
            [1.5, 0, 0],
            [2, 0, 0]
        ]),
        start: [1, 0, 0],
        end: [2, 0, 0]
    }
    const owner = { faceId: 100, surface: { type: 'bspline_surface' }, faceBoundEdges: [[first, next]] }
    for (const lengthUnitScale of [1 / 25.4, 1 / 304.8]) {
        const settings = {
            lengthUnitScale,
            modelPrecision: 1e-7,
            edgeOwnerSamplingInputs: new Map([
                [101, [owner]],
                [102, [owner]]
            ])
        }
        const scale = [1, lengthUnitScale],
            working = [0.61, 0.0182376512098601]
        const end = WorkingUv.retain([working[0], working[1] / lengthUnitScale], working, scale)
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(first, settings, [[0, 0], end])
        const seeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(next, settings)
        assert.deepEqual(WorkingUv.read(seeds[0], scale), working)
        assert.notEqual(seeds[0], end)
        seeds[0][0] = -1
        assert.deepEqual(WorkingUv.read(BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(next, settings)[0], scale), working)
    }
})

test('a wire with thousands of projected edges is prepared without nested calls', () => {
    const count = 12_000
    const edges = Array.from({ length: count }, (unused, index) => {
        const [start, middle, end] = [0, 0.5, 1].map((share) => [1, 0, index + share])
        return { id: index + 1, curve: createBsplineCurveEntity([start, middle, end]), curveMatchesEdgeOrientation: true, start, end }
    })
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const owner = { faceId: count + 1, surface, faceBoundEdges: [edges], boundEdges: edges }
    const settings = {
        lengthUnitScale: 1,
        modelPrecision: 1e-7,
        edgeOwnerSamplingInputs: new Map(edges.map(({ id }) => [id, [owner]]))
    }
    const seeds = BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edges.at(-1), settings, surface)
    assert.deepEqual(seeds, [[0, count - 1], null])
})
