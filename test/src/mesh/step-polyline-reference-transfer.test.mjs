import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StoredPcurveGeometry } from '../../../src/mesh/sampler/pcurves/stored/geometry.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const stockPromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const tracePromise = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const vertices = [[0, 0, 0], [2.7, 0.41, 0], [3, 2.2, 0], [-0.45, 1.53, 0]]
const [start, end] = vertices
const polylines = [
    [start, end],
    [start, [0.28, -0.21, 0], [0.82, 0.29, 0], [2.15, -0.73, 0], end],
    [end, [1.81, -0.39, 0], [1.26, -0.61, 0], start],
    [start, [1.48, -0.62, 0], [1.48, -0.62, 0], end]
]

test('STEP polyline edges retain reference control points, parameter intervals and complete public meshes', async () => {
    const stock = await stockPromise
    const referenceBuild = await tracePromise
    for (const points of polylines) {
        const { bytes, faceId } = createPlanarWireFixture(vertices, [[0, 1, 2, 3]], {
            edgeCurves: [{ type: 'polyline', points }],
            faceSameSense: points[0] === start
        })
        const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
        const face = PlanarTopology.build(document, representation, { fixPlanarIntersections: false }).faces.find((owner) => owner.id === faceId)
        const edge = face.bounds[0].edges.find((item) => item.sourceCurveType === 'POLYLINE')
        const actual = AnalyticGeometry.describeCurve(edge.curve)
        const topology = referenceBuild.TraceStepTopology(bytes, { faceIds: [faceId], disableShapeProcessing: true })
        const reference = topology.faces[0].wires.flatMap((wire) => wire.edges).find((item) => item.sourceId === edge.id)
        const { localBspline: expected } = reference
        assert.equal(actual.degree, expected.degree)
        assert.equal(actual.periodic === true, expected.periodic)
        assert.deepEqual(actual.controlPoints, expected.controlPoints)
        assert.deepEqual(actual.domain, [reference.firstParameter, reference.lastParameter])
        assert.deepEqual(actual.knotVector, expected.knots.flatMap((knot, index) => Array(expected.multiplicities[index]).fill(knot)))
        const inch = { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0009, angularDeflection: 0.47 }
        for (const settings of [null, inch]) {
            const output = stock.ReadStepFile(bytes, settings)
            assert.ok(output.meshes[0].index.array.length >= 3)
            assert.deepEqual(await ReadStepFile(bytes, settings), output)
        }
    }
})

test('stored STEP polylines retain reference parametric coordinates on periodic surfaces in different output units', async () => {
    const stock = await stockPromise
    const referenceBuild = await tracePromise
    for (const [linearUnit, reversed] of [['millimeter', false], ['foot', true]]) {
        const bytes = buildPeriodicBsplineStoredPcurvesFixture({ linearPolylines: true, uvSwapped: reversed, reversed })
        const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const faces = [...document.entities.values()].filter((entity) => entity.name === 'ADVANCED_FACE')
        const topology = referenceBuild.TraceStepTopology(bytes, { linearUnit, faceIds: faces.map((face) => face.id), disableShapeProcessing: true })
        const edges = topology.faces.flatMap((face) => face.wires.flatMap((wire) => wire.edges))
        let stored = 0
        for (const edge of document.entities.values()) {
            if (edge.name !== 'EDGE_CURVE' || edge.linkedArgs[3].name !== 'SURFACE_CURVE') continue
            for (const pcurve of edge.linkedArgs[3].linkedArgs[2]) {
                const representation = pcurve.linkedArgs[2]
                const curve = representation.linkedArgs[1].find((item) => item.name === 'POLYLINE')
                if (!curve) continue
                const actual = StoredPcurveGeometry.describePcurve2d(curve)
                const expected = edges.find((value) => value.sourceId === edge.id).pcurveBspline
                assert.equal(actual.degree, expected.degree)
                assert.deepEqual(actual.controlPoints, expected.controlPoints)
                assert.deepEqual(actual.knotVector, expected.knots.flatMap((knot, i) => Array(expected.multiplicities[i]).fill(knot)))
                stored++
            }
        }
        assert.equal(stored, 2)
        const settings = { linearUnit }
        const expected = stock.ReadStepFile(bytes, settings)
        assert.ok(expected.meshes[0].index.array.length > 0)
        assert.deepEqual(await ReadStepFile(bytes, settings), expected)
    }
})
