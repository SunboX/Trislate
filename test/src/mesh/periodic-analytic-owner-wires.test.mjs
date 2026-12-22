import assert from 'node:assert/strict'
import test from 'node:test'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { buildConeSector, buildSlots } from './generated-slot-and-sector.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'

const budgets = [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.5 },
    { linearUnit: 'millimeter' },
    { linearUnit: 'inch' }
]

for (const [cylindrical, centers, phase] of [
    [false, [0], 0], [false, [-1.5, 1.5], 0], [true, [-0.48], 0.12], [true, [-2.3, 0, 2.3], 1.31]
]) {
    const bytes = buildSlots(cylindrical, centers, phase)
    const support = cylindrical ? 'cylinder' : 'disk'
    for (const budget of budgets) {
        test(`${support} retains both spline arcs of each of ${centers.length} slots ${JSON.stringify(budget)}`, async () => {
            const { faces: [face], traced, topology, result } = await traceGeneratedMesh(bytes, budget)
            assert.equal(face.bounds.length, centers.length + 1)
            assert.equal(topology.faces[0].wires.length, centers.length + 1)
            const loops = face.bounds.slice(1)
            for (const loop of loops) {
                assert.equal(loop.edges.length, 2)
                for (const edge of loop.edges) {
                    const polygon = traced.edgePolygons.find((candidate) => candidate.edgeId === edge.id)
                    assert.ok(polygon.parameters.length > 6)
                    assert.equal(polygon.parameters.length, polygon.nodes.length)
                    const expected = topology.faces[0].wires.flatMap((wire) => wire.edges).find((candidate) => candidate.sourceId === edge.id)
                    assert.equal(expected.pcurveBspline.degree, 3)
                }
                const [first, second] = loop.edges
                assert.deepEqual(first.start, second.end)
                assert.deepEqual(first.end, second.start)
            }
            // Every sampled point lies on one of the boundaries. Euler's formula for a triangulated
            // disk with h holes gives F = V + 2h - 2, counting each boundary vertex once.
            const mesh = result.meshes[0]
            assert.equal(mesh.index.array.length / 3, mesh.attributes.position.array.length / 3 + 2 * centers.length - 2)
            assert.equal(traced.frontierTriangles.length, mesh.index.array.length)
        })
    }
}

for (const apex of [false, true]) {
    for (const reversed of [false, true]) {
        const bytes = buildConeSector(reversed ? Math.PI : 2.4, apex, reversed)
        for (const budget of budgets) {
            test(`cone sectors preserve the complete notch or the collapsed apex ${JSON.stringify({ apex, reversed, budget })}`, async () => {
                const { traced, topology, faces: [face] } = await traceGeneratedMesh(bytes, budget)
                const transferred = topology.faces[0].wires[0].edges
                assert.equal(face.bounds[0].edges.length, apex ? 3 : 8)
                assert.equal(transferred.filter((edge) => edge.degenerated).length, apex ? 1 : 0)
                assert.equal(traced.edgePolygons.length, apex ? 4 : 8)
                assert.ok(traced.triangles.length > traced.frontierTriangles.length)
                if (apex) {
                    const pole = transferred.find((edge) => edge.degenerated)
                    assert.deepEqual(pole.vertices[0], pole.vertices[1])
                    assert.ok(Math.abs(pole.uvEndpoints[0][0] - pole.uvEndpoints[1][0]) > 2)
                }
            })
        }
    }
}

for (const options of [{}, { reversedFirst: true, faceSameSense: false }, { tilt: [0.3, 0.2] }]) {
    const bytes = buildExplicitConicalSeamFixture(options)
    for (const budget of budgets) {
        test(`both branches of an explicit cone seam retain their own UV nodes ${JSON.stringify({ options, budget })}`, async () => {
            const { traced } = await traceGeneratedMesh(bytes, budget)
            const seams = traced.edgePolygons.filter((edge) => edge.edgeId === 32)
            assert.equal(seams.length, 2)
            const [a, b] = seams
            assert.notEqual(a.reversed, b.reversed)
            assert.deepEqual(a.parameters, b.parameters)
            for (const [i, id] of a.nodes.entries()) {
                const other = b.nodes[i]
                assert.notEqual(id, other)
                assert.deepEqual(traced.points[id], traced.points[other])
                const [u, v] = traced.uvNodes[id]
                const [otherU, otherV] = traced.uvNodes[other]
                assert.ok(Math.abs(Math.abs(u - otherU) - 2 * Math.PI) < 1e-12)
                assert.ok(Math.abs(v - otherV) < 1e-12)
            }
        })
    }
}

for (const [name, bytes] of [
    ['phased cone latitudes', buildConicalLatitudeFixture({ rotated: true, faceSameSense: false, upperFirst: true })],
    ['apex sharing a cylinder rail', buildSeparateCircularCylinderFixture({ apexPredecessor: true })],
    ['reversed cone transition', buildSeparateCircularCylinderFixture({ coneContinuation: true, coneSharedEdgeSense: false })],
    ['opposed cylinder axis', buildSeparateCircularCylinderFixture({ surfaceAxis: [0, 0, -1] })],
    ['periodic spline rail', buildSeparateCircularCylinderFixture({ secondRailSpline: true })],
    ['spline rail with adjacent cone', buildSeparateCircularCylinderFixture({ secondRailSpline: true, rotated: true, coneContinuation: true })],
    ['collapsed rail with three owners', buildDegenerateSharedConeFixture({ rotated: true })],
    ['spherical cap with a closed spline latitude', buildClosedSphericalSplineFixture()],
    ['spherical lune with reversed arc', buildMixedSphericalTrimStep(true)]
]) {
    for (const budget of budgets) {
        test(`${name} preserves terminal samples and the complete triangle graph ${JSON.stringify(budget)}`, async () => {
            const { traced, faces, trace, topology } = await traceGeneratedMesh(bytes, budget)
            assert.equal(trace.faces.length, faces.length)
            assert.ok(traced.edgePolygons.length >= 2)
            for (const face of trace.faces) {
                const edges = topology.faces.find((item) => item.sourceId === face.faceId).wires.flatMap((wire) => wire.edges)
                for (const polygon of face.edgePolygons) {
                    assert.equal(polygon.parameters.length, polygon.nodes.length)
                    assert.ok(polygon.nodes.every((node) => node >= 0 && node < face.points.length))
                    assert.ok(edges.some((edge) => edge.sourceId === polygon.edgeId))
                }
            }
        })
    }
}

for (const splitArc of [false, true]) {
    const bytes = buildSharedSphereCylinderFixture({ splitArc, firstAngle: splitArc ? 0.37 : 0 })
    for (const budget of budgets) {
        test(`spherical pcurves share curved edge polygons with adjacent cylinders ${JSON.stringify({ splitArc, budget })}`, async () => {
            const { trace, topology } = await traceGeneratedMesh(bytes, budget)
            const [sphere, ...cylinders] = trace.faces
            assert.equal(cylinders.length, splitArc ? 4 : 3)
            for (const polygon of sphere.edgePolygons) {
                const shared = cylinders.flatMap((face) => face.edgePolygons).filter((entry) => entry.edgeId === polygon.edgeId)
                assert.equal(shared.length, 1)
                assert.deepEqual(shared[0].parameters, polygon.parameters)
                const pcurve = topology.faces[0].wires[0].edges.find((edge) => edge.sourceId === polygon.edgeId).pcurveBspline
                assert.equal(pcurve.degree, 3)
                assert.ok(pcurve.controlPoints.length > 4)
            }
        })
    }
}

for (const sharedSplineSegments of [2, 4, 7]) {
    const bytes = buildToroidalRectangleFixture({ sharedSplineSegments })
    for (const budget of budgets) {
        test(`one ${sharedSplineSegments}-span spline and three arcs define the torus grid ${JSON.stringify(budget)}`, async () => {
            const { faces: [face], traced, topology } = await traceGeneratedMesh(bytes, budget)
            const edges = face.bounds[0].edges
            assert.equal(edges.filter((edge) => edge.curveType === 'CIRCLE').length, 3)
            assert.equal(topology.faces[0].wires[0].edges.filter((edge) => edge.pcurveBspline?.degree === 3).length, 1)
            assert.ok(traced.surfaceUParams.length > 2)
            assert.ok(traced.surfaceVParams.length > 2)
            assert.ok(traced.surfaceNodes.length > 4)
        })
    }
}

for (const splitWireFirst of [true, false]) {
    test(`split torus meridians retain filtered parameter order with the split wire first = ${splitWireFirst}`, async () => {
        const bytes = buildSplitMeridianTorusFixture({ splitWireFirst, rotated: splitWireFirst })
        const { traced, faces: [face] } = await traceGeneratedMesh(bytes, budgets[0])
        assert.deepEqual(face.bounds.map((bound) => bound.edges.length).sort(), [1, 2])
        assert.ok(traced.surfaceNodes.length > 10)
        for (const parameters of [traced.surfaceUParams, traced.surfaceVParams]) {
            assert.ok(parameters.length > 2)
            assert.ok(parameters.every((value, i) => i === 0 || value > parameters[i - 1]))
        }
    })
}
