import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlacedTopologyBounds } from '../../../src/mesh/bounds/placed-topology.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

let diagnosticPromise

/** Builds topology from a code-owned STEP input. */
function fixtureTopology(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
    return PlanarTopology.build(linked, node.representation)
}

for (const angle of [0.37, 1.13]) {
    test(`placed planar spline support bounds match reference transformed curves at angle ${angle}`, async () => {
        const points = [
            [0.2, 0.4, 0],
            [4.7, 0.9, 0],
            [3.9, 3.2, 0],
            [-0.7, 2.3, 0]
        ]
        const poles = [points[0], [1.8, -2.7, 0], points[1]]
        const c = Math.cos(angle),
            s = Math.sin(angle)
        const matrix = [
            [c, -s, 0, 31.7],
            [s, c, 0, -7.3],
            [0, 0, 1, 0],
            [0, 0, 0, 1]
        ]
        const base = createPlanarWireFixture(points, [[0, 1, 2, 3]], { edgeCurves: [{ type: 'bspline', poles }] })
        const placed = createPlanarWireFixture(
            points.map((point) => AffineTransform.point(point, matrix)),
            [[0, 1, 2, 3]],
            {
                edgeCurves: [{ type: 'bspline', poles: poles.map((point) => AffineTransform.point(point, matrix)) }]
            }
        )
        const topology = fixtureTopology(base.bytes)
        assert.equal(PlacedTopologyBounds.shouldUsePlacedTopologyBounds(topology), true)
        const box = PlacedTopologyBounds.resolvePlacedTopologyBounds(topology, matrix)
        const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE
        const referenceDirectory = path.dirname(referenceModulePath)
        diagnosticPromise ??= createRequire(import.meta.url)(referenceModulePath)({
            locateFile: (file) => path.join(referenceDirectory, file),
            print: () => {},
            printErr: () => {}
        })
        const reference = (await diagnosticPromise).ReadStepFileWithTrace(placed.bytes, null, {
            traceOnly: true,
            traceFullShape: true,
            recordOriginalMeshingPass: true
        })
        assert.equal(reference.success, true)
        const expected = reference.trace.meshingSettings
        for (const end of ['min', 'max']) {
            const values = expected[end === 'min' ? 'boundingBoxMin' : 'boundingBoxMax']
            for (let axis = 0; axis < 3; axis += 1) {
                const expanded = box[end][axis] + (end === 'min' ? -1 : 1) * expected.boundingBoxGap
                assert.ok(Math.abs(expanded - values[axis]) < 1e-10, `${end}[${axis}]: ${expanded} versus ${values[axis]}`)
            }
        }
    })
}
