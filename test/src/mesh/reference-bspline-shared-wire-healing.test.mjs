import { buildSplineNeighbors } from './generated-trim-geometry.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'

import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('shared wire healing keeps the directed B-spline trim and both face pcurves', async () => {
    const { bytes, sharedId, faceIds } = buildSplineNeighbors({ speed: 2, lengthPrecision: 0.03 })
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    const reference = referenceBuild.TraceStepTopology(bytes, { faceIds })
    assert.equal(reference.success, true)
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(document, representation, { fixPlanarIntersections: false }).faces
    const unit = StepUnits.resolveLength(document)
    const precision = StepUnits.resolveLengthPrecision(document, unit)
    const settings = buildMeshingSettings(faces, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 }, { ...unit, precision })
    assert.deepEqual(faces.map((face) => face.id), faceIds)
    for (const face of faces) {
        const edges = face.bounds[0].edges
        const shared = edges.find((edge) => edge.id === sharedId)
        const retainedEdges = edges
        for (const edge of retainedEdges) {
            edge.workingParameterRange = transferParametricEdge(edge, settings).range.slice()
            edge.workingParameterScale = settings.lengthUnitScale
        }
        const referenceEdges = reference.faces.find((entry) => entry.sourceId === face.id).wires[0].edges
        const prepared = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(edges, settings, BsplineSurfaceWire.sampleRawPcurveChains)
        assert.deepEqual(prepared.edges.map((edge) => edge.id).toSorted((a, b) => a - b),
            referenceEdges.map((edge) => edge.sourceId).toSorted((a, b) => a - b))
        assert.ok(referenceEdges.every((edge) => !edge.degenerated))
        for (const edge of retainedEdges) {
            const expected = referenceEdges.find((candidate) => candidate.sourceId === edge.id)
            assert.deepEqual(edge.workingParameterRange, [expected.firstParameter, expected.lastParameter])
        }
        const transferredCurve = referenceEdges.find((edge) => edge.sourceId === shared.id)
        const range = [transferredCurve.firstParameter, transferredCurve.lastParameter]
        assert.deepEqual(shared.workingParameterRange, range)
        const curve = AnalyticGeometry.describeCurve(shared.curve)
        const chain = prepared.chains[prepared.edges.findIndex((edge) => edge.id === shared.id)]
        assert.deepEqual(chain[0].pcurve.domain, range)
        const parameters = shared.curveMatchesEdgeOrientation ? range : range.toReversed()
        assert.deepEqual([chain[0].parameter, chain.at(-1).parameter], parameters)
        for (const [i, vertex] of [shared.start, shared.end].entries()) {
            const endpoint = parameters[i] === range[0] ? 0 : 1
            const uv = (i === 0 ? chain[0] : chain.at(-1)).uv
            assert.ok(Math.hypot(...uv.map((value, axis) => value - transferredCurve.uvEndpoints[endpoint][axis])) < 1e-10)
            const point = BsplineCurve.evaluatePoint(curve, parameters[i])
            assert.ok(Math.hypot(...point.map((value, axis) => value - vertex[axis])) <= precision)
        }
        const replay = BsplineSurfaceWire.sampleWireReplay(face.bounds[0], AnalyticGeometry.describeSurface(face.surface.entity), settings, {
            faceSameSense: face.sameSense, closePcurveGaps: true
        })
        assert.equal(replay.classifierLoop.length, replay.meshBoundaryLoop.length)
        assert.ok(replay.constraintEdges.length > 0)
        assert.ok(replay.constraintEdges.every(([first, last]) => first !== last))
    }
})
