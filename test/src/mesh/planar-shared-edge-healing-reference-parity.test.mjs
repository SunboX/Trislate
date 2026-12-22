import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'

import { buildSplinePrism } from '../../helpers/spline-prism.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_DIAGNOSTIC_MODULE)

test('directed spline trims preserve a closed shell and the shared planar intervals on both owners', async () => {
    const bytes = buildSplinePrism(0.25, true)
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'ADVANCED_BREP_SHAPE_REPRESENTATION')
    const solid = representation.linkedArgs[1][0]
    const shell = solid.linkedArgs[1]
    const faceIds = shell.linkedArgs[1].map((face) => face.id)
    assert.equal(faceIds.length, 6)
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const expected = reference.TraceStepTopology(bytes, { faceIds })
    assert.equal(expected.success, true)
    const actual = PlanarTopology.build(document, representation)
    const group = actual.groups.find((group) => group.item.id === solid.id)
    assert.equal(group.faces.length, faceIds.length)
    assert.equal(group.hasFreeBoundary, false)
    assert.deepEqual(
        group.faces.map((face) => face.id),
        expected.shells.find((entry) => entry.sourceId === shell.id).faceIds
    )
    const owners = new Map()
    for (const face of group.faces) {
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const usedBy = owners.get(edge.id) ?? []
            usedBy.push(face.id)
            owners.set(edge.id, usedBy)
        }
    }
    assert.equal(owners.size, 12)
    assert.ok([...owners.values()].every((ids) => new Set(ids).size === 2))
    const planes = group.faces.filter((face) => face.surface.type === 'PLANE')
    assert.equal(planes.length, 2)
    const planeIds = new Set(planes.map((face) => face.id))
    for (const face of group.faces) {
        const referenceEdges = expected.faces.find((item) => item.sourceId === face.id).wires.flatMap((wire) => wire.edges)
        const edges = face.bounds.flatMap((bound) => bound.edges).filter((edge) => edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS')
        assert.equal(edges.length, planeIds.has(face.id) ? 4 : 2)
        for (const edge of edges) {
            const referenceEdge = referenceEdges.find((other) => other.sourceId === edge.id)
            assert.ok(referenceEdge)
            assert.equal(owners.get(edge.id).filter((id) => planeIds.has(id)).length, 1)
            // The reversed basis spans t=1.75 to t=-0.25 on [2,5]. The trimmed edge runs from t=0 to t=1.
            assert.deepEqual(edge.transferredParameterRange, [2.375, 3.875])
            assert.ok(Math.abs(edge.transferredParameterRange[0] - referenceEdge.firstParameter) < 1e-8)
            assert.ok(Math.abs(edge.transferredParameterRange[1] - referenceEdge.lastParameter) < 1e-8)
            for (const point of [edge.start, edge.end]) {
                assert.ok(referenceEdge.vertices.some((vertex) => Math.hypot(...vertex.map((value, axis) => value - point[axis])) < 1e-8))
            }
        }
    }
    for (const plane of planes) {
        const computedPlane = expected.faces.find((face) => face.sourceId === plane.id)
        const wires = transferPlanarFaceWires(plane, { lengthUnitScale: 1, modelPrecision: 0.03 })
        assert.equal(wires.length, computedPlane.wires.length)
        for (const [i, wire] of wires.entries()) {
            const referenceEdges = computedPlane.wires[i].edges
            // A closed EDGE_LOOP has a cyclically arbitrary starting edge.
            const first = wire.findIndex((edge) => edge.id === referenceEdges[0].sourceId)
            assert.ok(first >= 0)
            assert.deepEqual(
                wire
                    .slice(first)
                    .concat(wire.slice(0, first))
                    .map((edge) => [edge.id, edge.reversed]),
                referenceEdges.map((edge) => [edge.sourceId, edge.reversed])
            )
        }
    }
})
