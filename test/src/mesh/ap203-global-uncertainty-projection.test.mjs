import { buildSplineNeighbors, linkGeneratedStep } from './generated-trim-geometry.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { BsplineProjectionResolution } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Creates a generic tensor-product surface used to exercise reference resolution bounds.
 *
 * @param {number[][]|null} [weights=null] Optional rational weights.
 * @returns {object} Synthetic B-spline surface descriptor.
 */
function createResolutionSurface(weights = null) {
    return {
        controlPoints: [
            [
                [0, 0, 0],
                [0, 2, 0],
                [0, 4, 1]
            ],
            [
                [2, 0, 0],
                [2, 2, 1],
                [2, 4, 1]
            ],
            [
                [5, 0, 1],
                [5, 2, 1],
                [5, 4, 2]
            ]
        ],
        uDegree: 2,
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vDegree: 2,
        vKnotVector: [0, 0, 0, 1, 1, 1],
        weights
    }
}

/**
 * Creates a non-square rational surface that exposes the transposed V-neighborhood walk.
 *
 * @returns {object} Synthetic B-spline surface descriptor.
 */
function createTransposedRationalVResolutionSurface() {
    return {
        type: 'bspline_surface',
        controlPoints: Array.from({ length: 5 }, (_, u) => Array.from({ length: 4 }, (_, v) => [u * u + v, u - v * v, u * v + u])),
        uDegree: 2,
        uKnotVector: [0, 0, 0, 1, 2, 3, 3, 3],
        vDegree: 2,
        vKnotVector: [0, 0, 0, 1, 2, 2, 2],
        weights: Array.from({ length: 5 }, (_, u) => Array.from({ length: 4 }, (_, v) => 1 + ((u + 2 * v) % 4) / 10))
    }
}

/**
 * Creates a rational ruled half-turn surface whose weights vary only by control-net column.
 *
 * The control grid stores U rows and V columns. The resolution calculation maps column
 * weight variation to rationality along U and row variation to rationality along V. It must
 * preserve that mapping even though the weights are constant along U.
 *
 * @returns {object} Synthetic B-spline surface descriptor in working units.
 */
function createColumnRationalResolutionSurface() {
    const scale = 25.400000000000002
    const base = [
        [50, 75, 0],
        [50, 75, -1.443375672974064],
        [48.75, 75, -2.165063509461096],
        [47.5, 75, -2.886751345948129],
        [46.25, 75, -2.165063509461097],
        [45, 75, -1.443375672974064],
        [45, 75, -3.061617e-16]
    ]
    const apex = [
        [47.5, 85, 0],
        [47.5, 85.00000000000001, 0],
        [47.5, 85, 0],
        [47.5, 85.00000000000001, 0],
        [47.5, 85, 0],
        [47.5, 85.00000000000001, 0],
        [47.5, 85, 0]
    ]

    return {
        type: 'bspline_surface',
        controlPoints: [base, apex].map((row) => row.map((point) => point.map((value) => value * scale))),
        uDegree: 1,
        uKnots: [0, 1],
        uMultiplicities: [2, 2],
        uKnotVector: [0, 0, 1, 1],
        vDegree: 2,
        vKnots: [0, 1.047197551196598, 2.094395102393195, Math.PI],
        vMultiplicities: [3, 2, 2, 3],
        vKnotVector: [0, 0, 0, 1.047197551196598, 1.047197551196598, 2.094395102393195, 2.094395102393195, Math.PI, Math.PI, Math.PI],
        weights: [
            [1, 0.866025403784439, 1, 0.866025403784439, 1, 0.866025403784439, 1],
            [1, 0.866025403784439, 1, 0.866025403784439, 1, 0.866025403784439, 1]
        ],
        uDomain: [0, 1],
        vDomain: [0, Math.PI]
    }
}

/**
 * Wraps all nested array levels and counts numeric element reads.
 *
 * @param {unknown} value Value to wrap recursively.
 * @param {{total: number}} accessCounts Mutable numeric-read counter.
 * @returns {unknown} Recursively wrapped value.
 */
function trackNumericArrayReads(value, accessCounts) {
    if (!Array.isArray(value)) {
        return value
    }

    const trackedValues = value.map((entry) => trackNumericArrayReads(entry, accessCounts))
    return new Proxy(trackedValues, {
        get(target, property, receiver) {
            if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
                accessCounts.total += 1
            }
            return Reflect.get(target, property, receiver)
        }
    })
}

/**
 * Creates a resolution surface whose control-net and weight reads are observable.
 *
 * @param {number[][]|null} [weights=null] Optional rational weights.
 * @returns {{surface: object, accessCounts: {total: number}}} Tracked surface and counter.
 */
function createTrackedResolutionSurface(weights = null) {
    const accessCounts = { total: 0 }
    const surface = createResolutionSurface(weights)
    surface.controlPoints = trackNumericArrayReads(surface.controlPoints, accessCounts)
    if (surface.weights) {
        surface.weights = trackNumericArrayReads(surface.weights, accessCounts)
    }
    return { surface, accessCounts }
}

test('B-spline reference resolution reuses non-rational derivative bounds per surface axis', () => {
    const { surface, accessCounts } = createTrackedResolutionSurface()
    const expectedU = BsplineProjectionResolution.resolveSurfaceAxisResolution(createResolutionSurface(), 0, 1)
    const expectedV = BsplineProjectionResolution.resolveSurfaceAxisResolution(createResolutionSurface(), 1, 1)

    withBsplineSurfaceEvaluationContext(surface, () => {
        const firstU = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 1)
        const readsAfterFirstU = accessCounts.total
        const secondU = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 2)

        assert.equal(firstU, expectedU)
        assert.equal(secondU, expectedU * 2)
        assert.equal(accessCounts.total, readsAfterFirstU)

        const firstV = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 1)
        const readsAfterFirstV = accessCounts.total
        const secondV = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 2)

        assert.equal(firstV, expectedV)
        assert.equal(secondV, expectedV * 2)
        assert.equal(readsAfterFirstV, readsAfterFirstU)
        assert.equal(accessCounts.total, readsAfterFirstV)
    })
})

test('B-spline reference resolution reuses rational derivative bounds and keeps surfaces isolated', () => {
    const weights = [
        [1, 1.25, 1.5],
        [1.5, 2, 2.5],
        [2, 2.75, 3.5]
    ]
    const firstTracked = createTrackedResolutionSurface(weights)
    const secondTracked = createTrackedResolutionSurface(weights)
    const expectedU = BsplineProjectionResolution.resolveSurfaceAxisResolution(createResolutionSurface(weights), 0, 1)
    const expectedV = BsplineProjectionResolution.resolveSurfaceAxisResolution(createResolutionSurface(weights), 1, 1)

    withBsplineSurfaceEvaluationContext(firstTracked.surface, () => {
        withBsplineSurfaceEvaluationContext(secondTracked.surface, () => {
            assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(firstTracked.surface, 0, 1), expectedU)
            const firstReadsAfterU = firstTracked.accessCounts.total
            assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(firstTracked.surface, 0, 2), expectedU * 2)
            assert.equal(firstTracked.accessCounts.total, firstReadsAfterU)

            assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(firstTracked.surface, 1, 1), expectedV)
            const firstReadsAfterV = firstTracked.accessCounts.total
            assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(firstTracked.surface, 1, 2), expectedV * 2)
            assert.equal(firstTracked.accessCounts.total, firstReadsAfterV)

            assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(secondTracked.surface, 0, 1), expectedU)
            assert.ok(secondTracked.accessCounts.total > 0)
        })
    })
})

test('B-spline resolution maps rationality across columns to the U direction', () => {
    const surface = createColumnRationalResolutionSurface()

    assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 0.00254), 4.5648120507511117e-6)
    assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 0.00254), 1.8777832778346354e-5)
})

test('B-spline V resolution preserves transposed indexing of rational candidates', () => {
    const surface = createTransposedRationalVResolutionSurface()

    assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 1), 0.019641855032959652)
})

test('B-spline reference extrema clips a sub-tolerance Newton overshoot to the parameter bound', () => {
    const surface = createColumnRationalResolutionSurface()
    const uResolution = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 0.00254)
    const result = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, [1270, 1905.0000000000002, 1.16647595e-13], {
        bounds: [
            [-uResolution, 1 + uResolution],
            [0, Math.PI]
        ]
    })

    assert.ok(result)
    assert.ok(Math.abs(result.uv[0] - 2.860803031820749e-17) <= 1e-30)
    assert.equal(result.uv[1], 0)
})

test('B-spline reference extrema continues along a free axis after clipping to a parameter bound', () => {
    const surface = createColumnRationalResolutionSurface()
    const uResolution = BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 0.00254)
    const result = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, [1143, 1905.0000000000002, 1.088711056e-13], {
        bounds: [
            [-uResolution, 1 + uResolution],
            [0, Math.PI]
        ]
    })

    assert.ok(result)
    assert.ok(Math.abs(result.uv[0] - -3.6009760794300324e-16) <= 1e-30)
    assert.equal(result.uv[1], Math.PI)
})

test('B-spline reference extrema keeps a geometrically closed non-periodic axis unextended', () => {
    const surface = createColumnRationalResolutionSurface()
    const result = BsplineSurfaceProjection.projectPointToSurface(surface, [1270, 1905.0000000000002, 1.16647595e-13], null, {
        precision: 0.00254
    })

    assert.equal(result[1], 0)
})

test('B-spline reference resolution distinguishes a cached zero bound from an uncomputed axis', () => {
    const unsupportedWeights = [
        [0, -1, -2],
        [-1, -2, -3],
        [-2, -3, -4]
    ]
    const { surface, accessCounts } = createTrackedResolutionSurface(unsupportedWeights)

    withBsplineSurfaceEvaluationContext(surface, () => {
        assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 1), 0)
        const readsAfterFirstU = accessCounts.total
        assert.ok(readsAfterFirstU > 0)
        assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 2), 0)
        assert.equal(accessCounts.total, readsAfterFirstU)

        assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 1), 0)
        assert.ok(accessCounts.total > readsAfterFirstU)
    })
})

test('global uncertainty supplies the model precision for meshing', async () => {
    const { linked, semantic } = linkGeneratedStep(buildSplineNeighbors().bytes)
    const topology = PlanarTopology.build(linked, semantic.roots[0].representation)
    const settings = buildMeshingSettings(topology.faces, null, semantic.units.length)

    assert.equal(semantic.units.length.precision, 1e-6)
    assert.equal(settings.modelPrecision, 1e-6)
})

test('topology-repair projection precision follows six-significant-digit parameter serialization', () => {
    assert.equal(SurfaceSampler.resolveRepairPrecisionInDocumentUnits({ precision: 9.457058902013e-4, scale: 1 }), 9.45706e-4)
    assert.equal(SurfaceSampler.resolveRepairPrecisionInDocumentUnits({ precision: 0.001 / 25.4, scale: 25.4 }), 0.001 / 25.4)
})

test('reference face-basis storage round-trips UVs through the working-unit range delta', () => {
    const rangeScale = {
        rangeU: [-4.4352581716226295e-13, 0.9999999999996454],
        rangeV: [9.755904695232778e-15, 0.9999999999999993],
        deltaU: 1.2801605352293761,
        deltaV: 0.32336726790745673,
        gridStepU: 0.05040002107202278,
        gridStepV: 0.012730994799506174
    }

    for (const [uv, stored] of [
        [[0.3333333333329787, 0.9999999999999957], [0.3333333333329787, 0.9999999999999958]],
        [[0.875, 0.33333333333333964], [0.8749999999999999, 0.33333333333333964]]
    ]) {
        const scaled = BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)
        assert.deepEqual(BsplineRangeScale.unscaleUvFromOrderedFaceBasis(scaled, rangeScale), stored)
    }
})

test('reference Delaunay replay retains scaled vertices between insertion batches', () => {
    const rangeScale = {
        rangeU: [-1.0628040692175416, 1.062805145800153],
        rangeV: [0.5057786097335912, 2.635813661385019],
        deltaU: 0.10001270232029069,
        deltaV: 0.15212618982239332,
        gridStepU: 0.003937507965365776,
        gridStepV: 0.0059892200717477665,
        workingUnitScale: 25.4,
        circleCellCounts: [3, 3]
    }
    const boundaryUvs = [
        [rangeScale.rangeU[0], rangeScale.rangeV[0]],
        [rangeScale.rangeU[1], rangeScale.rangeV[0]],
        [rangeScale.rangeU[1], rangeScale.rangeV[1]],
        [rangeScale.rangeU[0], rangeScale.rangeV[1]]
    ]
    const retainedUv = [0, 2.3561944901923444]
    const appendedUv = [-0.5, 1]
    const boundaryTriangulation = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(
        boundaryUvs,
        [retainedUv],
        rangeScale,
        'bowyer_watson',
        'replay'
    )
    const triangulation = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(
        boundaryUvs,
        boundaryTriangulation,
        [appendedUv],
        rangeScale,
        'replay',
        { applyReplayFrontierAdjust: false, cleanupAtEnd: false }
    )
    const expectedScaledUv = BsplineRangeScale.scaleUvToOrderedFaceBasis(retainedUv, rangeScale)

    assert.deepEqual(triangulation.insertedUvs, [appendedUv])
    assert.ok(
        triangulation.computedScaledPositions.some((uv) => Object.is(uv[0], expectedScaledUv[0]) && Object.is(uv[1], expectedScaledUv[1]))
    )
})

test('B-spline surface projected pcurve tolerance scales with STEP model precision', async () => {
    const { linked, semantic } = linkGeneratedStep(buildSplineNeighbors().bytes)
    const topology = PlanarTopology.build(linked, semantic.roots[0].representation)
    const face = topology.faces[0]
    assert.ok(face)

    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const defaultTolerance = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, [0.045, 1], 1e-7)
    const modelTolerance = BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, [0.045, 1], semantic.units.length.precision)

    assert.ok(Math.abs(modelTolerance[0] / defaultTolerance[0] - 10) <= 1e-12)
    assert.ok(Math.abs(modelTolerance[1] / defaultTolerance[1] - 10) <= 1e-12)
})

test('B-spline surface samples can preserve reference off-domain trim UVs', async () => {
    const { linked, semantic } = linkGeneratedStep(buildSplineNeighbors().bytes)
    const topology = PlanarTopology.build(linked, semantic.roots[0].representation)
    const face = topology.faces[0]
    assert.ok(face)

    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const uv = [0.04544398959112704, 1.0000000122616897]
    const referenceLikePoint = BsplineSurface.evaluatePoint(surface, uv, { clampUv: false })
    const clampedPoint = BsplineSurface.evaluatePoint(surface, uv)
    const surfaceSample = AnalyticGeometry.evaluateSurface(surface, uv, { clampUv: false })

    assert.ok(Math.hypot(...referenceLikePoint.map((value, axis) => value - clampedPoint[axis])) > 1e-8)
    assert.ok(Math.hypot(...surfaceSample.position.map((value, axis) => value - referenceLikePoint[axis])) <= 1e-12)
})
