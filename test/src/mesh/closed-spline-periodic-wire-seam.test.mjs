import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PeriodicCircleSeam } from '../../../src/mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/** Removes repeated endpoints of adjacent replacement edges while retaining their geometric locations. */
function distinctPoints(points) {
    return points.filter((point, index) => points.slice(0, index).every((other) =>
        Math.hypot(...point.map((value, axis) => value - other[axis])) > 1e-9
    ))
}

test('a single closed rational spline supplies reference periodic-wire winding and seam intervals', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })
    const dist = await require(REFERENCE_MODULE)()
    for (const options of [
        {},
        { firstAngle: 1.7, secondAngle: 0.2, secondRailTilt: 0.23 },
        { firstAngle: 2.4, secondAngle: 1.1, scale: 1.7, rotated: true }
    ]) {
        const bytes = buildSeparateCircularCylinderFixture({ ...options, secondRailSpline: true })
        const publicResult = dist.ReadStepFile(bytes, null)
        assert.deepStrictEqual(await ReadStepFile(bytes, null), publicResult)
        const topology = referenceBuild.TraceStepTopology(bytes, { faceIds: [12] })
        assert.equal(topology.success, true)
        const pieces = topology.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => edge.sourceId === 30)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        // Intersect the transferred winding rails before face repair installs its seam.
        const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false })
        const settings = buildMeshingSettings(faces, null, semantic.units.length)
        const edge = faces[0].bounds[0].edges[0]
        const samples = PeriodicCircleSeam.sampleMissingSeamEdge(edge, AnalyticGeometry.describeCurve(edge.curve), settings)
        if (pieces.length === 1) {
            assert.equal(samples, null, 'a seam already at the circular vertex must not introduce an interval')
            continue
        }
        assert.ok(samples)
        const trace = referenceBuild.ReadStepFileWithTrace(bytes, null, {
            faceIds: [12], edgeIds: [30], outputFaceIds: [1], recordOutputFaces: true, traceOnly: true
        })
        const reference = publicResult.meshes[0]
        assert.deepEqual(trace.trace.outputFaces[0].points.flat(), reference.attributes.position.array)
        assert.deepEqual(trace.trace.outputFaces[0].triangles, reference.index.array)
        const expected = distinctPoints(trace.trace.edges.find((candidate) => candidate.edgeId === 30).finalPoints)
        const actual = distinctPoints(samples)
        assert.equal(actual.length, expected.length)
        for (const point of actual) {
            assert.ok(expected.some((other) => Math.hypot(...point.map((value, axis) => value - other[axis])) < 1e-9))
        }
    }
})
