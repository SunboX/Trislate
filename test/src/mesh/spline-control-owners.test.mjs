import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { buildSplineNeighbors, traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildEccentricPeriodicBsplineBandFixture } from '../helpers/eccentric-periodic-bspline-band-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildTrimmedBsplineBoundaryFixture } from '../helpers/trimmed-bspline-boundary-fixture.mjs'

const placement = { permutation: [2, 0, 1], translation: [3, -7, 4] }

/**
 * Compares a transferred spline with every defining coefficient of the diagnostic curve.
 * @param {object} curve Owner's 2D spline expressed using three-component poles.
 * @param {object} expected Topological pcurve, with distinct knots and their multiplicities.
 * @returns {void}
 */
function checkCoefficients(curve, expected) {
    assert.equal(curve.degree, expected.degree)
    assert.deepEqual(curve.controlPoints.map((pole) => pole.slice(0, 2)), expected.controlPoints)
    assert.deepEqual(curve.knotVector, expected.knots.flatMap((knot, i) => Array(expected.multiplicities[i]).fill(knot)))
}

for (const options of [{ speed: 1 }, { speed: 1.5, inches: true, reversed: true }, { speed: 2, placement }, { speed: 2.5, height: 5 }]) {
    const { bytes, sharedId, faceIds } = buildSplineNeighbors(options)
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`shared ridge retains both pcurve domains and the same directed edge polygon ${JSON.stringify({ options, linearUnit })}`, async () => {
            const { faces, settings, topology, trace } = await traceGeneratedMesh(bytes, { linearUnit })
            assert.deepEqual(faces.map((face) => face.id), faceIds)
            const owners = []
            for (const face of faces) {
                const edge = face.bounds[0].edges.find((candidate) => candidate.id === sharedId)
                const transferred = transferParametricEdge(edge, settings)
                const owner = topology.faces.find((item) => item.sourceId === face.id)
                const expected = owner.wires[0].edges.find((item) => item.sourceId === sharedId)
                assert.deepEqual(transferred.range, [expected.firstParameter, expected.lastParameter])
                const curve = edge.transferredOwnerPcurve.pcurve
                if (options.speed === 1) {
                    assert.equal(curve.type, 'line')
                } else {
                    assert.equal(curve.degree, 3)
                    checkCoefficients(curve, expected.pcurveBspline)
                    assert.deepEqual(curve.domain, transferred.range)
                }
                const traced = trace.faces.find((candidate) => candidate.faceId === face.id)
                const polygon = traced.edgePolygons.find((item) => item.edgeId === sharedId)
                assert.ok(polygon.nodes.length > 10)
                const points = polygon.nodes.map((index) => traced.points[index])
                for (const [i, parameter] of polygon.parameters.entries()) {
                    const evaluated = transferred.value3d(parameter)
                    const error = Math.hypot(...evaluated.map((value, axis) => value - points[i][axis]))
                    assert.ok(error < 1e-10)
                }
                owners.push({ polygon, points })
            }
            assert.notEqual(owners[0].polygon.reversed, owners[1].polygon.reversed)
            assert.deepEqual(owners[0].polygon.parameters, owners[1].polygon.parameters)
            assert.deepEqual(owners[0].points, owners[1].points)
        })
    }
}

for (const speed of [1, 1.5, 2]) {
    test(`angular refinement preserves the shared edge parameters before polygon reuse at speed ${speed}`, async () => {
        const { bytes, sharedId } = buildSplineNeighbors({ speed })
        let previous = 0
        for (const angularDeflection of [2, 0.5, 0.2]) {
            const { faces, settings, trace } = await traceGeneratedMesh(bytes, {
                linearDeflectionType: 'absolute_value', linearDeflection: 0.35, angularDeflection
            })
            let count
            for (const face of faces) {
                const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                const edge = face.bounds[0].edges.find((candidate) => candidate.id === sharedId)
                const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, {
                    ...settings, edgePointOverrides: null, edgeSegmentOverrides: null
                }, { parameterOrder: 'curve' })
                const traced = trace.faces.find((candidate) => candidate.faceId === face.id)
                const polygon = traced.edgePolygons.find((item) => item.edgeId === sharedId)
                assert.deepEqual(samples.map(({ parameter }) => parameter), polygon.parameters)
                assert.ok(samples.length > previous)
                count = samples.length
            }
            previous = count
        }
    })
}

for (const options of [
    { holes: [] },
    { reverseCurves: true, rotate: true, vInteriorKnot: 0.43 },
    { holes: [[0.24, 0.22, 0.65, 0.62]], height: 3.1, reversed: true }
]) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`knot insertion and directed inner wires preserve spline control nodes ${JSON.stringify({ options, linearUnit })}`, async () => {
            const input = buildMultiwireBsplineFixture(options)
            const { faces: [face], trace, traced, result, settings } = await traceGeneratedMesh(input, { linearUnit })
            assert.equal(face.bounds.length, 1 + (options.holes?.length ?? 2))
            assert.equal(settings.workingLinearDeflection, trace.meshingSettings.linearDeflection)
            assert.equal(traced.edgePolygons.length, 4 * face.bounds.length)
            assert.ok(traced.surfaceNodes.length >= 4)
            assert.ok(traced.controlNodes.some((node) => node.source === 'triangle_center'))
            assert.ok(traced.controlNodes.some((node) => node.source === 'link_midpoint_deflection'))
            assert.ok(traced.controlNodes.some((node) => node.iteration > 1))
            assert.equal(result.meshes[0].attributes.position.array.length, 3 * traced.points.length)
            assert.equal(result.meshes[0].index.array.length, traced.triangles.length)
            // Confirm geometrically that no triangle centroid enters an excluded parameter rectangle.
            for (const hole of options.holes ?? [[0.17, 0.22, 0.38, 0.64], [0.62, 0.31, 0.83, 0.79]]) {
                for (let i = 0; i < traced.triangles.length; i += 3) {
                    const [a, b, c] = traced.triangles.slice(i, i + 3).map((id) => traced.uvNodes[id])
                    const [u, v] = a.map((value, axis) => (value + b[axis] + c[axis]) / 3)
                    assert.ok(u <= hole[0] || u >= hole[2] || v <= hole[1] || v >= hole[3])
                }
            }
        })
    }
}

for (const uvSwapped of [true, false]) {
    for (const linearPolylines of [true, false]) {
        test(`definitional curves stay attached to their own inner wire ${JSON.stringify({ uvSwapped, linearPolylines })}`, async () => {
            const bytes = buildPeriodicBsplineStoredPcurvesFixture({ uvSwapped, linearPolylines })
            const { faces: [face], topology } = await traceGeneratedMesh(bytes, { linearDeflectionType: 'absolute_value', linearDeflection: 0.05 })
            const stored = face.bounds.flatMap((bound) => bound.edges).filter((edge) => edge.pcurve)
            assert.equal(stored.length, 4)
            for (const edge of stored) {
                assert.equal(edge.pcurve.sourceEntity.linkedArgs[2].name, 'DEFINITIONAL_REPRESENTATION')
                assert.equal(edge.pcurve.surfaceId, face.surface.entity.id)
                const candidate = topology.faces[0].wires.flatMap((wire) => wire.edges).find((entry) => entry.sourceId === edge.id)
                assert.ok(candidate.pcurveSamples.length >= 2)
                if (edge.curveType === 'CIRCLE') {
                    assert.equal(candidate.pcurveBspline.degree, 3)
                }
            }
        })
    }
}

for (const [name, bytes] of [
    ['parabola and STEP lines', buildConicTrimmedBsplineFixture({ swapped: true, splineRails: false })],
    ['hyperbola and spline rails', buildConicTrimmedBsplineFixture({ swapped: true, hyperbola: true })],
    ['trim beyond rational end poles', buildTrimmedBsplineBoundaryFixture({ rational: true })],
    ['transposed periodic rails', buildPeriodicBsplineCircleBandFixture({ uvSwapped: true, splineRails: true, planarCaps: true })],
    ['eccentric narrow strip', buildEccentricPeriodicBsplineBandFixture({ gap: 0.12 })],
    ['quarter-turn opening', buildPeriodicBsplineInnerWiresFixture()]
]) {
    for (const linearDeflection of [0.05, 0.015]) {
        test(`${name} retains projected wire topology and oriented triangles at deflection ${linearDeflection}`, async () => {
            const { traced, topology } = await traceGeneratedMesh(bytes, { linearDeflectionType: 'absolute_value', linearDeflection })
            assert.ok(traced.frontierTriangles.length >= 6)
            assert.ok(traced.classifierWires.length >= 4)
            assert.ok(topology.faces[0].wires.flatMap((wire) => wire.edges).some((edge) => edge.pcurveSamples.length >= 2))
            assert.ok(traced.edgePolygons.every((polygon) => polygon.parameters.length === polygon.nodes.length))
        })
    }
}
