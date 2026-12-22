import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import {
    snapshotLackingPcurveTolerances,
    withLackingPcurveTolerances
} from '../../../src/mesh/sampler/pcurves/lacking-pcurve-tolerances.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('wire-stage tolerance retention excludes unrelated owners and survives later shared growth', () => {
    const state = {
        edgeToleranceById: new Map([[1, 1e-7], [2, 2e-7], [3, 3e-7]]),
        vertexToleranceById: new Map([[4, 4e-7], [5, 5e-7], [6, 6e-7], [7, 7e-7]])
    }
    const snapshot = snapshotLackingPcurveTolerances([
        { id: 1, startVertexId: 4, endVertexId: 5 },
        { id: 2, startVertexId: 5, endVertexId: 6 }
    ], state)
    assert.deepEqual([...snapshot.edgeToleranceById], [[1, 1e-7], [2, 2e-7]])
    assert.deepEqual([...snapshot.vertexToleranceById], [[4, 4e-7], [5, 5e-7], [6, 6e-7]])
    state.edgeToleranceById.set(1, 0.1)
    state.vertexToleranceById.set(5, 0.2)
    const first = withLackingPcurveTolerances(state, snapshot)
    const second = withLackingPcurveTolerances(state, snapshot)
    first.edgeToleranceById.set(1, 0.3)
    first.vertexToleranceById.set(5, 0.4)
    assert.equal(second.edgeToleranceById.get(1), 1e-7)
    assert.equal(second.vertexToleranceById.get(5), 5e-7)
    assert.equal(state.edgeToleranceById.get(1), 0.1)
    assert.equal(state.vertexToleranceById.get(5), 0.2)
    assert.equal(withLackingPcurveTolerances(state, null), state)
})

test('a tolerance snapshot is reused only for the same complete pcurve inputs', () => {
    const edges = [{ id: 1, startVertexId: 2, endVertexId: 3, start: [0, 0, 0], end: [1, 0, 0] }]
    const pcurve = { type: 'bspline_curve', degree: 1, controlPoints: [[0, 0], [1, 0]], knotVector: [0, 0, 1, 1] }
    const chains = [[{ parameter: 0, pcurve }, { parameter: 1, pcurve }]]
    const state = { edgeToleranceById: new Map([[1, 1e-7]]), vertexToleranceById: new Map([[2, 2e-7], [3, 3e-7]]) }
    const snapshot = snapshotLackingPcurveTolerances(edges, state, chains)
    assert.notEqual(withLackingPcurveTolerances(state, snapshot, structuredClone(edges), structuredClone(chains)), state)
    pcurve.controlPoints[1][1] = -0
    assert.equal(withLackingPcurveTolerances(state, snapshot, edges, chains), state)
    pcurve.controlPoints[1][1] = 0
    chains[0][1].parameter = 0.9
    assert.equal(withLackingPcurveTolerances(state, snapshot, edges, chains), state)
    chains[0][1].parameter = 1
    edges[0].end[0] = 2
    assert.equal(withLackingPcurveTolerances(state, snapshot, edges, chains), state)
})

test('a private conical seam retains the same chronological tolerances as an independently replayable wire', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const options of [{}, { rotated: true, reversedFirst: true }]) {
        const bytes = buildExplicitConicalSeamFixture(options)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const { representation } = SemanticDocumentBuilder.build(linked).roots[0]
        /** Rebuilds the seam wire within the active transfer ownership scope. */
        const snapshot = () => PlanarTopology.build(linked, representation).faces[0].bounds[0].lackingTolerances
        const ordinary = StepGeometryScope.withScope(snapshot)
        const privateWire = StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(snapshot))
        assert.notEqual(ordinary.pcurves, null)
        assert.equal(privateWire.pcurves, null)
        assert.ok(ordinary.edgeToleranceById.size && ordinary.vertexToleranceById.size)
        assert.deepEqual(privateWire.edgeToleranceById, ordinary.edgeToleranceById)
        assert.deepEqual(privateWire.vertexToleranceById, ordinary.vertexToleranceById)
        for (const params of [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.015 }]) {
            assert.deepStrictEqual(await ReadStepFile(bytes, params), reference.ReadStepFile(bytes, params))
        }
    }
})
