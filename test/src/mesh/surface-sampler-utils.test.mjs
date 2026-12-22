import { RuledFaceSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/patches/face-base.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { MeshingBoundingGap } from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { EdgeSamplingSettings } from '../../../src/mesh/sampler/sampling/edge-settings.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'

import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { ConeRange } from '../../../src/mesh/sampler/bands/conical/cone-range.mjs'
import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-chain-utils.mjs'
import { RingStitchingUtils } from '../../../src/mesh/sampler/bands/ring-stitching-utils.mjs'
import { createBsplineCurveEntity } from './synthetic-spline-boundary.helpers.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('meshing settings measure dimensions from the reference gap-expanded box', () => {
    const settings = SurfaceSampler.buildMeshingSettingsForBoundingBox(
        [],
        null,
        { name: 'millimeter', scale: 1, unitConversionFactor: 1 },
        {
            min: [-2.5, -3.817309653443, -0.9159494390597],
            max: [2.5, 3.817309653443, 0.8400000000000061]
        },
        0.00013452051345439798,
        { skipTopologyMaps: true }
    )

    assert.equal(settings.averageBoundingBoxSize, 4.797125289675477)
    assert.equal(settings.linearDeflection, 0.0047971252896754765)
})

test('RingStitchingUtils maps stitched local ring indices to global triangle indices', () => {
    const positions = [
        [0, 0, 0],
        [0, 1, 0],
        [1, 0, 0],
        [1, 1, 0]
    ]
    const normals = positions.map(() => [0, 0, 1])
    const indices = []

    RingStitchingUtils.pushTriangles(indices, positions, normals, [0, 1], [2, 3])

    assert.deepEqual(indices, [0, 2, 1, 1, 2, 3])
})

test('EdgeSampleChainUtils orders pcurve wires by UV endpoint gaps', () => {
    const chains = EdgeSampleChainUtils.orderConnectedWire([
        createEdgeSampleChain([4.735511720491889, -0.7115431397604164], [4.735511720491894, -1.688456641404563]),
        createEdgeSampleChain([4.735510214765557, -1.688456641404563], [5.38524245222838, -1.4173835297157864]),
        createEdgeSampleChain([5.385242757418294, -1.4173833482932394], [5.385243171862505, -0.9826156271859299]),
        createEdgeSampleChain([5.3852431219155665, -0.9826155974630124], [4.735510695124868, -0.7115431397604164])
    ])

    assert.deepEqual(
        chains.map((chain) => [chain.sourceIndex, chain.reversed]),
        [
            [1, false],
            [2, false],
            [3, false],
            [0, false]
        ]
    )
})

test('EdgeSampleChainUtils preserves pcurve endpoint ownership during mesh repair', () => {
    const chains = EdgeSampleChainUtils.healOrderedWire(
        EdgeSampleChainUtils.orderConnectedWire([
            createEdgeSampleChain([4.735511720491889, -0.7115431397604164], [4.735511720491894, -1.688456641404563]),
            createEdgeSampleChain([4.735510214765557, -1.688456641404563], [5.38524245222838, -1.4173835297157864]),
            createEdgeSampleChain([5.385242757418294, -1.4173833482932394], [5.385243171862505, -0.9826156271859299]),
            createEdgeSampleChain([5.3852431219155665, -0.9826155974630124], [4.735510695124868, -0.7115431397604164])
        ])
    )

    assert.deepEqual(chains[0].samples[0].uv, [4.735511720491894, -1.688456641404563])
    assert.deepEqual(chains[0].samples.at(-1).uv, [5.385242757418294, -1.4173833482932394])
    assert.deepEqual(chains[1].samples[0].uv, chains[0].samples.at(-1).uv)
    assert.deepEqual(chains[2].samples[0].uv, chains[1].samples.at(-1).uv)
    assert.deepEqual(chains[3].samples[0].uv, chains[2].samples.at(-1).uv)
    assert.deepEqual(chains[3].samples.at(-1).uv, chains[0].samples[0].uv)
})

test('LengthUnitUtils converts supported length units through millimeters', () => {
    assert.equal(LengthUnitUtils.scaleInMillimeters('inch'), 25.4)
    assert.equal(LengthUnitUtils.conversionFactor('meter', 'millimeter'), 1000)
    assert.ok(Math.abs(LengthUnitUtils.convertValue(2, 'foot', 'inch') - 24) < 1e-12)
    assert.equal(LengthUnitUtils.workingUnitScale(25.4), 25.4)
    assert.equal(LengthUnitUtils.workingUnitScale(25.4, 25.400000000000002), 25.400000000000002)
    assert.equal(LengthUnitUtils.workingUnitScale(1000), 1000)
})

test('reference bounding-box-ratio edge settings retain the final gapped box dimension', () => {
    const settings = {
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflectionRatio: 0.001,
        averageBoundingBoxSize: 1.6063382548603267,
        boundingBoxGap: 0.0000024607634584135096,
        linearDeflection: 0.0016063382548603268,
        minimumCurveLength: 0.00016063382548603268
    }

    assert.deepEqual(EdgeSamplingSettings.resolveEdgeGateBoundingBoxRatioMeshingSettings(settings), settings)
})

test('ordered curve-on-surface tolerances reuse shared cache entries for equivalent owner surfaces', () => {
    const edge = {
        id: 101,
        pcurve: { id: 202 },
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0.25, 0.08],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const surface = {
        type: 'plane',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1]
    }
    const toleranceCache = new Map()

    const first = MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, surface, {
        linearDeflection: 0.01,
        toleranceCache
    })
    const cacheSizeAfterFirstCall = toleranceCache.size
    const second = MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, cloneSurfaceDescriptor(surface), {
        linearDeflection: 0.01,
        toleranceCache
    })

    assert.equal(cacheSizeAfterFirstCall, 1)
    assert.deepEqual(second, first)
    assert.equal(toleranceCache.size, cacheSizeAfterFirstCall)
})

test('ordered curve-on-surface tolerances reuse invariant projected gaps across deflections', () => {
    const edge = {
        id: 303,
        pcurve: { id: 404 },
        curve: createBsplineCurveEntity([
            [0, 0, 0],
            [0.5, 0.25, 0.08],
            [1, 0, 0]
        ]),
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const surface = {
        type: 'plane',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1]
    }
    const toleranceCache = new Map()
    const projectionGapCache = new Map()

    MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, surface, {
        linearDeflection: 0.01,
        toleranceCache,
        projectionGapCache
    })
    MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, cloneSurfaceDescriptor(surface), {
        linearDeflection: 0.02,
        toleranceCache,
        projectionGapCache
    })

    assert.equal(toleranceCache.size, 2)
    // The reference planar-owner projection now provides the tolerance directly.
    assert.equal(projectionGapCache.size, 0)
    MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, { linearDeflection: 0.01, projectionGapCache })
    MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, cloneSurfaceDescriptor(surface), { linearDeflection: 0.02, projectionGapCache })
    assert.equal(projectionGapCache.size, 1)
})

test('reference circular edge parameter sweep follows oriented periodic curve interval', () => {
    const circle = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 1
    }
    const start = [Math.cos(1.5), Math.sin(1.5), 0]
    const end = [Math.cos(-1.5), Math.sin(-1.5), 0]

    assert.ok(
        Math.abs(
            CircularRailSampling.resolveTransferredEdgeRange(
                {
                    start,
                    end,
                    curveMatchesEdgeOrientation: true
                },
                circle
            ).sweep -
                (Math.PI * 2 - 3)
        ) < 1e-12
    )
    assert.ok(
        Math.abs(
            CircularRailSampling.resolveTransferredEdgeRange(
                {
                    start: end,
                    end: start,
                    curveMatchesEdgeOrientation: false
                },
                circle
            ).sweep +
                (Math.PI * 2 - 3)
        ) < 1e-12
    )
})

test('circular edge sampling retains seam offsets beyond the linear tolerance', () => {
    const radius = 0.05
    const startParameter = -3.843718485763813e-6
    const endParameter = 1.1798619163868475
    const circle = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const edge = {
        id: 42,
        start: pointOnCylinder(radius, startParameter, 0),
        end: pointOnCylinder(radius, endParameter, 0),
        curveMatchesEdgeOrientation: true
    }
    const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle)

    assert.ok(Math.abs(range.startParameter - (startParameter + Math.PI * 2)) < 1e-14)
    assert.ok(Math.abs(range.endParameter - (endParameter + Math.PI * 2)) < 1e-14)
})

test('circular seam vertices snap within an angular tolerance equal to the linear tolerance divided by the radius', () => {
    const radius = 0.05
    const endParameter = 8.125524802494599e-7
    const circle = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const edge = {
        id: 43,
        start: pointOnCylinder(radius, -2.5670568737977524, 0),
        end: pointOnCylinder(radius, endParameter, 0),
        curveMatchesEdgeOrientation: true
    }
    const range = CircularRailSampling.resolveTransferredEdgeRange(edge, circle)

    assert.equal(range.endParameter, Math.PI * 2)
})

test('reference circular edge seam adjustment is independent of transferred edge tolerance', () => {
    const radius = 0.057
    const startParameter = 3.402718262356699e-8
    const endParameter = 1.572078246716707
    const circle = {
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const edge = {
        id: 43,
        start: pointOnCylinder(radius, startParameter, 0),
        end: pointOnCylinder(radius, endParameter, 0),
        curveMatchesEdgeOrientation: true
    }
    const baseRange = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, {
        modelPrecision: 1e-7,
        edgeToleranceById: new Map()
    })
    const elevatedRange = CircularRailSampling.resolveTransferredEdgeRange(edge, circle, {
        modelPrecision: 1e-7,
        edgeToleranceById: new Map([[edge.id, 3e-6]])
    })

    assert.deepEqual(elevatedRange, baseRange)
    assert.equal(elevatedRange.startParameter, 0)
    assert.equal(elevatedRange.endParameter, endParameter)
})

test('circular rails use the curve sample count without the open-band minimum', () => {
    const settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings({
        linearDeflection: 0.01423915454007462,
        angularDeflection: 0.5,
        averageBoundingBoxSize: 14.23915454007462,
        occurrenceLinearDeflection: 0.00711957727003731,
        occurrenceAverageBoundingBoxSize: 14.23915454007462,
        occurrenceMinimumCurveLength: 0.0014239154540074623
    })
    const radius = 0.0996729089464
    const arcAngle = 1.579473004113858

    assert.equal(settings.usesEdgeGateMeshingSettings, true)
    assert.equal(CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, arcAngle, settings), 7)

    const occurrenceScopedSettings = {
        ...settings,
        usesEdgeGateMeshingSettings: undefined,
        linearDeflection: settings.occurrenceLinearDeflection
    }
    assert.equal(CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, arcAngle, occurrenceScopedSettings), 7)
})

test('closed circular edges use the precise curve tessellation budget', async () => {
    const radius = 4.057292938998
    const settings = {
        linearDeflection: 0.02,
        angularDeflection: 0.5,
        occurrenceLinearDeflection: 0.01079392387975753,
        occurrenceMinimumCurveLength: 0.001079392387975753
    }
    const edge = {
        id: 1,
        curveType: 'CIRCLE',
        curve: createCircleEntity(radius, 0),
        start: [radius, 0, 0],
        end: [radius, 0, 0],
        sameSense: true
    }

    const points = RuledEdgeSampling.sampleEdgePoints(edge, { type: 'torus' }, settings, false, false, false, 1, 0, false, false, [], [edge])
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)

    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const expected = reference.TraceCircularCurveTessellation({
        radius, first: 0, last: Math.PI * 2,
        linearDeflection: edgeSettings.linearDeflection,
        angularDeflection: edgeSettings.angularDeflection,
        minimumLength: edgeSettings.minimumCurveLength
    })
    assert.equal(expected.success, true)
    // Curve tessellation retains both parameters of a closed curve. The later
    // frontier allocator merges the shared topological endpoint identity.
    assert.equal(points.length, expected.parameters.length)
    assert.equal(points.length - 1, CircularRailSampling.resolveCurveLevelCircleSegmentCount(radius, Math.PI * 2, edgeSettings))
})

test('conical interior rows follow the subdivision steps of the cone', () => {
    const settings = {
        linearDeflection: 0.01079392387975753,
        angularDeflection: 0.5,
        minimumCurveLength: 0.001079392387975753
    }

    for (const [first, second, angularSteps, slantSteps] of [
        [{ radius: 2.4599489598127, height: 0.683423802245547 }, { radius: 1.76245774111977, height: 0 }, 34, 3],
        [{ radius: 4.05729335750919, height: 9.31818756526028 }, { radius: 4.81972928911283, height: 7.82407022190034 }, 47, 3]
    ]) {
        const radiusChange = second.radius - first.radius
        const slant = Math.hypot(first.height - second.height, radiusChange)
        const surface = { type: 'cone', radius: first.radius, semiAngle: Math.asin(radiusChange / slant) }
        const { du, dv } = ConeRange.splitSteps(surface, settings, [0, Math.PI * 2], [0, slant])
        assert.ok(Math.abs((Math.PI * 2) / du - angularSteps) < 1e-9, `angular steps ${(Math.PI * 2) / du}`)
        assert.ok(Math.abs(slant / dv - slantSteps) < 1e-9, `slant steps ${slant / dv}`)
    }
})

test('reference edge-gate cylinder strips keep oriented periodic circle rail intervals', () => {
    const radius = 0.15
    const startAngle = 1.5
    const endAngle = -1.5
    const upperStart = pointOnCylinder(radius, startAngle, 1)
    const upperEnd = pointOnCylinder(radius, endAngle, 1)
    const lowerStart = pointOnCylinder(radius, endAngle, 0)
    const lowerEnd = pointOnCylinder(radius, startAngle, 0)
    const upperCircle = {
        id: 1,
        curveType: 'CIRCLE',
        curve: createCircleEntity(radius, 1),
        start: upperStart,
        end: upperEnd,
        sameSense: true,
        curveMatchesEdgeOrientation: true
    }
    const lowerCircle = {
        id: 2,
        curveType: 'CIRCLE',
        curve: createCircleEntity(radius, 0),
        start: lowerStart,
        end: lowerEnd,
        sameSense: false,
        curveMatchesEdgeOrientation: false
    }
    const firstConnector = {
        id: 3,
        curveType: 'LINE',
        start: upperEnd,
        end: lowerStart
    }
    const secondConnector = {
        id: 4,
        curveType: 'LINE',
        start: lowerEnd,
        end: upperStart
    }
    const surface = {
        type: 'cylinder',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings({
        linearDeflection: 0.01423915454007462,
        angularDeflection: 0.5,
        averageBoundingBoxSize: 14.23915454007462,
        occurrenceLinearDeflection: 0.01423915454007462,
        edgeOwnerSurfaceTypes: new Map([
            [upperCircle.id, new Set(['plane', 'cylinder'])],
            [lowerCircle.id, new Set(['plane', 'cylinder'])],
            [firstConnector.id, new Set(['cylinder'])],
            [secondConnector.id, new Set(['cylinder'])]
        ])
    })

    const sample = RuledFaceSampling.sample(
        {
            id: 101,
            sameSense: false,
            bounds: [
                {
                    edges: [upperCircle, firstConnector, lowerCircle, secondConnector]
                }
            ]
        },
        surface,
        settings
    )

    assert.equal(sample.positions.length, 30)
    assert.equal(sample.indices.length / 3, 28)
})

test('reference boundary cylinder strips keep opposed reversed plane-shared rails on one half', () => {
    const radius = 0.3517851460570001
    const firstCircle = {
        id: 11,
        curveType: 'CIRCLE',
        curve: createCircleEntity(radius, 0, [0, 0, 1]),
        start: [0, radius, 0],
        end: [0, -radius, 0],
        sameSense: false
    }
    const secondCircle = {
        id: 12,
        curveType: 'CIRCLE',
        curve: createCircleEntity(radius, 0.02, [0, 0, -1]),
        start: [0, -radius, 0.02],
        end: [0, radius, 0.02],
        sameSense: false
    }
    const firstConnector = {
        id: 13,
        curveType: 'LINE',
        start: firstCircle.end,
        end: secondCircle.start,
        sameSense: true
    }
    const secondConnector = {
        id: 14,
        curveType: 'LINE',
        start: secondCircle.end,
        end: firstCircle.start,
        sameSense: false
    }
    const surface = {
        type: 'cylinder',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius
    }
    const settings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings({
        linearDeflection: 0.01423915454007462,
        angularDeflection: 0.5,
        averageBoundingBoxSize: 14.23915454007462,
        occurrenceLinearDeflection: 0.01423915454007462,
        occurrenceAverageBoundingBoxSize: 14.23915454007462,
        occurrenceMinimumCurveLength: 0.0014239154540074623,
        edgeOwnerSurfaceTypes: new Map([
            [firstCircle.id, new Set(['plane', 'cylinder'])],
            [secondCircle.id, new Set(['plane', 'cylinder'])],
            [firstConnector.id, new Set(['cylinder'])],
            [secondConnector.id, new Set(['cylinder'])]
        ])
    })

    const sample = RuledFaceSampling.sample(
        {
            id: 102,
            sameSense: false,
            bounds: [
                {
                    edges: [firstCircle, firstConnector, secondCircle, secondConnector]
                }
            ]
        },
        surface,
        settings
    )
    const xCoordinates = sample.positions.map((position) => position[0])

    assert.ok(Math.max(...xCoordinates) <= 1e-9)
    assert.ok(Math.min(...xCoordinates) < -radius * 0.98)
})

test('classifyPointAgainstPolygon2DCode reports interior and boundary in one polygon pass', () => {
    const square = [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2]
    ]
    const notched = [
        [-0, -1],
        [3, -1],
        [3, 2],
        [1.5, 0.5],
        [0, 2]
    ]
    for (const [polygon, point, code] of [
        [square, [1, 1], 1],
        [square, [2, 1], 2],
        [square, [3, 1], 0],
        [notched, [-0, -1], 2],
        [notched, [1.5, -1], 2],
        [notched, [3, 2], 2],
        [notched, [0.25, 0.25], 1],
        [notched, [1.5, 1.25], 0],
        [notched, [3.5, 0], 0],
        [notched, [0, 0], 2]
    ]) {
        assert.equal(PlanarGeometry.classifyPointAgainstPolygon2DCode(point, polygon), code, String(point))
        assert.equal(PlanarGeometry.pointInsidePolygon(point, polygon), code !== 0, String(point))
    }
})

/**
 * Creates a two-point pcurve sample chain with coincident placeholder positions.
 *
 * @param {number[]} startUv First pcurve endpoint.
 * @param {number[]} endUv Last pcurve endpoint.
 * @returns {{position: number[], uv: number[]}[]} Synthetic edge sample chain.
 * @private
 */
function createEdgeSampleChain(startUv, endUv) {
    return [
        { position: [0, 0, 0], uv: startUv },
        { position: [0, 0, 0], uv: endUv }
    ]
}

/**
 * Creates a minimal STEP circle entity at a cylinder V level.
 *
 * @param {number} radius Circle radius.
 * @param {number} zValue Circle center Z coordinate.
 * @param {number[]} [zAxis=[0, 0, 1]] Unit normal of the circle plane.
 * @returns {object} STEP-like circle entity.
 * @private
 */
function createCircleEntity(radius, zValue, zAxis = [0, 0, 1]) {
    return {
        name: 'CIRCLE',
        linkedArgs: [
            '',
            {
                name: 'AXIS2_PLACEMENT_3D',
                linkedArgs: [
                    '',
                    { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, zValue]] },
                    { name: 'DIRECTION', linkedArgs: ['', zAxis] },
                    { name: 'DIRECTION', linkedArgs: ['', [1, 0, 0]] }
                ]
            },
            radius
        ]
    }
}

/**
 * Resolves one cylinder point from radius, angle, and axial coordinate.
 *
 * @param {number} radius Cylinder radius.
 * @param {number} angle Angular parameter.
 * @param {number} zValue Axial coordinate.
 * @returns {number[]} Point on the cylinder.
 * @private
 */
function pointOnCylinder(radius, angle, zValue) {
    return [Math.cos(angle) * radius, Math.sin(angle) * radius, zValue]
}

/**
 * Clones an analytic surface descriptor while preserving its structural values.
 *
 * @param {object} surface Surface descriptor.
 * @returns {object} Structurally equivalent surface descriptor.
 * @private
 */
function cloneSurfaceDescriptor(surface) {
    return {
        ...surface,
        origin: surface.origin.slice(),
        xAxis: surface.xAxis.slice(),
        yAxis: surface.yAxis.slice(),
        zAxis: surface.zAxis.slice()
    }
}
