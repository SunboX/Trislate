import { buildJoinedBand, traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { BsplineFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/bspline-face-bounds.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { EdgeSamplingSettings } from '../../../src/mesh/sampler/sampling/edge-settings.mjs'
import { BsplineGridControls } from '../../../src/mesh/sampler/bspline/grids/trimmed-grid-controls.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Reports whether one triangle-index buffer references the requested vertex index.
 *
 * @param {number[]} indices Flat triangle-index buffer.
 * @param {number} vertexIndex Target vertex index.
 * @returns {boolean} `true` when at least one triangle uses the vertex.
 */
function triangleIndicesReferenceVertex(indices, vertexIndex) {
    for (let index = 0; index < (indices ?? []).length; index += 1) {
        if (indices[index] === vertexIndex) {
            return true
        }
    }

    return false
}

test('constrained triangulation restores a missing boundary edge closed by a unique two-edge frontier path', () => {
    const triangles = StructuredBsplinePolygon.restoreMissingBoundaryConstraintTriangles(
        [
            [0, 4, 3],
            [4, 1, 2],
            [4, 2, 3]
        ],
        4,
        5
    )

    assert.deepEqual(triangles.at(-1), [0, 1, 4])
})

test('reference range splitter uses classifier pcurve coordinates', () => {
    const surface = {
        uDomain: [0, Math.PI * 2],
        vDomain: [0, 1],
        uPeriodic: true
    }
    const boundaryLoop = [
        { uv: [0, 0], rangeUv: [-1.5e-15, 0] },
        { uv: [Math.PI * 2, 0], rangeUv: [Math.PI * 2 - 1e-15, 0] },
        { uv: [Math.PI * 2, 1], rangeUv: [Math.PI * 2 - 1e-15, 1] },
        { uv: [0, 1], rangeUv: [-1.5e-15, 1] }
    ]

    assert.deepEqual(BsplineRangeScale.resolveSurfaceRange(surface, boundaryLoop.map((sample) => sample.uv), 0), surface.uDomain)
})

test('reference NURBS continuity parameters exclude knots outside the exact classifier range', () => {
    const knot = 0.04825110118047036
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, knot, 1, 1],
        controlPoints: [[[0, 0, 0], [0, knot, 0], [0, 1, 0]], [[1, 0, 0], [1, knot, 0], [1, 1, 0]]]
    }
    const samples = [{ uv: [0, Number.EPSILON] }, { uv: [1, 1] }]
    const settings = { linearDeflection: 0.000001, minimumCurveLength: 0.0000001 }
    assert.deepEqual(BsplineGridControls.buildComplexBsplineRangeParams(surface, samples, settings, 1, { preservePrecision: true }), [knot, 1])
})

test('replay constrained triangulation inserts interior points into the live triangle graph', () => {
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    const interiorUvs = [[0.5, 0.5]]

    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, {
        constraintMode: 'replay'
    })

    assert.equal(triangulation.positions.length, 5, 'Replay triangulation should retain the requested interior point')
    assert.ok(
        triangleIndicesReferenceVertex(triangulation.indices, boundaryUvs.length),
        'Replay triangulation should reference the inserted interior point in at least one triangle'
    )
})

test('replay constrained triangulation reports the reference insertion outcome when requested', () => {
    const boundaryUvs = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1]
    ]
    const interiorUvs = [[0.5, 0.5]]

    const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, {
        constraintMode: 'replay',
        collectReplayOutcomes: true
    })

    assert.deepEqual(triangulation.replayOutcomes, [
        {
            pointIndex: boundaryUvs.length,
            uv: interiorUvs[0],
            outcome: 'inserted'
        }
    ])
})

test('replay circle construction follows reference stored-radius arithmetic', () => {
    const positions = [
        [1.0400152763703858, -4.065136927164134e-17],
        [-12.15242851812466, -2.1600716165121407],
        [14.312500131636801, -2.1600716165121407]
    ]

    const circumcircle = DelaunayTriangles.describeCircumcircle2D(positions[0], positions[1], positions[2])

    assert.deepEqual(circumcircle.center, [1.0800358067560707, -41.610291640494765])
    assert.equal(circumcircle.radiusSquared, 1731.4179720498807)
})

test('reference range splitter keeps in-domain border extrema without snapping to the surface domain', () => {
    const domainMax = 6.2831853071796
    const discreteMax = 6.283185307179578

    assert.deepEqual(
        BsplineRangeScale.resolveSurfaceRange(
            {
                uDomain: [0, domainMax]
            },
            [
                [0, 0],
                [discreteMax, 0]
            ],
            0
        ),
        [0, discreteMax]
    )
})

test('reference range splitter clips an overlong unwrapped analytic extrusion to one reference period', async () => {
    const rangeMin = 6.149165312581966
    const rangeMax = 12.432350619761554

    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    const expected = referenceBuild.TraceDefaultRangeSplitterRange({
        periodic: true, support: 'ellipse_extrusion', rangeU: [rangeMin, rangeMax], rangeV: [0, 1]
    })
    assert.equal(expected.success, true)
    assert.deepEqual(
        BsplineRangeScale.resolveSurfaceRange(
            {
                type: 'linear_extrusion',
                basisCurve: {
                    type: 'ellipse',
                    domain: [0, Math.PI * 2]
                }
            },
            [
                [rangeMin, 0],
                [rangeMax, 1]
            ],
            0
        ),
        expected.rangeU
    )
})

test('reference range splitter uses the transferred working scale for non-integral document units', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 1,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [0, 0, 0, 0.3, 0.3, 0.3],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 0.3],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [0.5, 0, 0.3],
                [0.5, 1, 0.3]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
    const rangeScale = BsplineRangeScale.buildSurfaceRangeScale(
        surface,
        [
            [0, 0],
            [0.3, 0],
            [0.3, 1],
            [0, 1]
        ],
        { lengthUnitScale: 25.4 }
    )

    assert.equal(rangeScale.gridStepU, 0.011174234264704243)
})

test('periodic direct B-spline range overflow follows the reference exact-period clamp', () => {
    const rangeMin = -1.3834498324628976e-15
    const period = 6.2831853071796

    assert.deepEqual(
        BsplineRangeScale.resolveSurfaceRange(
            {
                type: 'bspline_surface',
                uDomain: [0, period],
                uPeriodic: true
            },
            [
                [rangeMin, 0],
                [6.283185307179601, 1]
            ],
            0
        ),
        [rangeMin, rangeMin + period]
    )
})

test('replay circle selection uses reference stored-radius roundtrip for near-tangent points', () => {
    const positions = [
        [1.0400152763703858, -4.065136927164134e-17],
        [-12.15242851812466, -2.1600716165121407],
        [14.312500131636801, -2.1600716165121407]
    ]
    const tangentCandidate = [1.1200563371417487, -2.5119835373721462e-17]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], tangentCandidate),
        false,
        'Reference stores the circle radius and squares it during inspection, so this near-tangent point is outside'
    )
})

test('replay circle selection excludes super-fan vertex from the replay cavity', () => {
    const positions = [
        [1.0800358067560714, 19.98471380222504],
        [0, 0],
        [-12.152428518124664, -2.160071616512143]
    ]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], [0, 0]),
        false,
        'The shipped referenceBuild stored-radius roundtrip leaves this super-fan point outside the shot circle'
    )
})

test('replay circle selection excludes cocircular rectangle corners', () => {
    const positions = [
        [1.552551472211857, 0.8326964083010439],
        [1.552551472211857, 0.4163482041505244],
        [1.6200537101341117, 0.4163482041505244]
    ]
    const fourthCorner = [1.6200537101341117, 0.8326964083010439]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], fourthCorner),
        false,
        'The shipped referenceBuild stored-radius roundtrip excludes this nominally cocircular corner'
    )
})

test('replay circle selection excludes wide cocircular rectangle corners', () => {
    const positions = [
        [2.1600716135121489, 6.5414653308849404],
        [0, 6.8430806272269393],
        [0, 6.5414653308849404]
    ]
    const fourthCorner = [2.1600716135121489, 6.8430806272269393]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], fourthCorner),
        false,
        'The shipped referenceBuild stored-radius and face-basis roundtrip excludes the fourth corner'
    )
})

test('replay circle selection keeps boundary cocircular rectangles', () => {
    const positions = [
        [2.1600716135121405, 3.1038315925099758],
        [0, 3.8147965338940932],
        [0, 3.1038315925099758]
    ]
    const fourthCorner = [2.1600716135121405, 3.8147965338940932]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], fourthCorner),
        true,
        'The shipped referenceBuild stored-radius roundtrip keeps this borderline rectangle in the shot-circle cavity'
    )
})

test('replay circle selection excludes face-basis replay rectangle corners', () => {
    const positions = [
        [0, 6.033260618176113],
        [2.1600716135121427, 5.688742239469071],
        [0, 5.688742239469071]
    ]
    const fourthCorner = [2.1600716135121427, 6.033260618176113]

    assert.equal(
        DelaunayTriangles.triangleCircumcircleContainsPoint(positions, [0, 1, 2], fourthCorner),
        false,
        'The shipped referenceBuild circle arithmetic excludes this nominally cocircular replay corner'
    )
})

for (const options of [{}, { offset: 0.25, rotated: true }, { reverse: true, scale: 1.75 }]) {
    test(`periodic spline rails and seam preserve the original frontier graph ${JSON.stringify(options)}`, async () => {
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 }
        const { faces: [face], jobs: [job], settings, traced } = await traceGeneratedMesh(buildJoinedBand(options), params)
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const boundarySettings = {
            ...settings,
            supportTransform: job.options.matrix,
            workingSurfaceTransform: settings.occurrenceWorkingSurfaceTransform
        }
        const wire = BsplineSurfaceWire.sampleWireReplay(
            face.bounds[0], surface, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(boundarySettings), {
                faceSameSense: face.sameSense !== false,
                closePcurveGaps: true
            }
        )
        const [uMin, uMax] = surface.uDomain
        assert.equal(surface.uPeriodic, true)
        assert.equal(surface.controlPoints.length, 8)
        assert.deepEqual(surface.uKnotVector.slice(0, 3), [uMin - Math.PI / 2, uMin, uMin])
        assert.deepEqual(surface.uKnotVector.slice(-3), [uMax, uMax, uMax + Math.PI / 2])
        assert.deepEqual(BsplineFaceBounds.resolveSurfaceTrimmedUvBounds(face, surface), { uMin, uMax, vMin: 0, vMax: 1 })
        for (const v of [0, 0.33, 1]) {
            const start = CachedSurfaceEvaluation.evaluateCachedPoint(surface, [uMin, v])
            const end = CachedSurfaceEvaluation.evaluateCachedPoint(surface, [uMax, v])
            assert.ok(Math.hypot(...start.map((value, axis) => value - end[axis])) < 2e-14)
        }

        // Surface parameters follow the stored pcurve, while 3D positions follow the original circle.
        assert.deepEqual(wire.classifierLoop.map((point) => point.uv), traced.classifierWires.at(-1))
        const seam = wire.classifierLoop.filter(({ uv: [u] }) => u === uMin)
        assert.ok(seam.some(({ parameter, uv }) => parameter > 0 && parameter < 1 && parameter !== uv[1]))
        assert.ok(seam.some(({ uv }) => uv[1] < 0 && uv[1] > -1e-12))
        const circles = face.bounds[0].edges.filter((edge) => edge.curveType === 'CIRCLE').map((edge) => AnalyticGeometry.describeCurve(edge.curve))
        assert.equal(circles.length, 2)
        const rails = wire.classifierLoop.filter(({ uv: [u] }) => u > uMin + 1e-8 && u < uMax - 1e-8)
        assert.ok(rails.length > 40)
        for (const { parameter, position } of rails) {
            assert.ok(circles.some((circle) => {
                const expected = AnalyticGeometry.evaluateCirclePoint(circle, parameter)
                return Math.hypot(...position.map((x, i) => x - expected[i])) < 1e-12
            }))
        }

        const uvs = wire.meshBoundaryLoop.map((sample) => sample.uv)
        const range = BsplineRangeScale.buildSurfaceRangeScale(surface, uvs, boundarySettings)
        assert.deepEqual([range.gridStepU, range.gridStepV], traced.rangeSplitterDelta)
        const graph = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(uvs, [], range, 'bowyer_watson', 'replay', {
            constraintEdges: wire.constraintEdges,
            constraintBoundaryEdges: wire.boundaryConstraintEdges,
            applyReplayFrontierAdjust: true
        })
        // The trace retains three temporary enclosing vertices. Compare every live UV in allocation order
        // and the unmodified oriented triangle stream, including the diagonals along both seam copies.
        const active = new Set(traced.frontierTriangles)
        const expected = traced.frontierUvNodes.filter((_, index) => active.has(index))
        assert.equal(expected.length, uvs.length)
        assert.equal(graph.indices.length, (uvs.length - 2) * 3)
        assert.deepEqual(graph.indices, traced.frontierTriangles)
        for (const [i, [u, v]] of uvs.entries()) {
            assert.ok(Math.hypot(u - expected[i][0], v - expected[i][1]) < 1e-13, `Frontier UV at node ${i}`)
        }
    })
}
