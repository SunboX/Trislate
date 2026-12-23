import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { WireHealingTolerances } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { inspectMeshRepairComponent } from '../../../src/mesh/sampler/wires/mesh-repair-snapshot.mjs'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'
import { publishRaisedIncidentTolerances } from '../../../src/mesh/sampler/wires/degenerated-surface-wire-edges.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Constructs a transferred plane with two physically distinct bounds for lifetime and Map mutation tests. */
function withReferenceIncidence(operation) {
    const doc = StepEntityLinker.link(
        parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=PLANE('',#4);ENDSEC;END-ISO-10303-21;`)
    )
    return StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const surface = AnalyticGeometry.describeSurface(doc.entities.get(5))
            const first = [{ id: 60, startVertexId: 10, endVertexId: 11 }]
            const second = [{ id: 61, startVertexId: 11, endVertexId: 12 }]
            const faces = [first, second].map((bound, i) => ({ faceId: i + 1, surface, boundEdges: bound, faceBoundEdges: [bound] }))
            const owners = new Map(faces.map((face, i) => [i + 60, [face]]))
            const settings = WireHealingTolerances.createShapeToleranceStorage(owners, true)
            return operation(owners, settings, new Map(faces.map((f) => [f.boundEdges, f])), StepMeshingScope.capturePrivateStepGeometryInput(surface))
        })
    )
}

test('a changed shape edge or vertex republishes each incident face once in physical traversal order', () => {
    const edge = (id, startVertexId, endVertexId) => ({ id, startVertexId, endVertexId })
    const a = { faceId: 6, faceBoundEdges: [[edge(10, 4, 5)], [edge(12, 6, 7), edge(13, 7, 6)]] }
    const b = { faceId: 2, boundEdges: [edge(18, 6, 15)] }
    const c = { faceId: 8, faceBoundEdges: [[edge(10, 5, 4), edge(15, 4, 13)]] }
    const d = { faceId: 1, boundEdges: [edge(22, 9, 11)] }
    const duplicate = { faceId: a.faceId, boundEdges: [edge(999, 50, 51)] }
    const owners = new Map([
        [10, [a, b, c, duplicate]],
        [22, [d]],
        [12, [a, c]]
    ])
    const originals = [a, b, c, d]
    let previousIndex = null
    for (const [raisedEdges, raisedVertices] of [
        [[10], []],
        [[], [6]],
        [
            [22, 10, 10],
            [6, 5]
        ],
        [[999], [50, 51]],
        [[], []]
    ]) {
        const expected = originals.filter((f) =>
            (f.faceBoundEdges ?? [f.boundEdges]).some((bound) =>
                bound.some(
                    (e) => raisedEdges.includes(e.id) || raisedVertices.includes(e.startVertexId) || raisedVertices.includes(e.endVertexId)
                )
            )
        )
        const seen = []
        previousIndex = publishRaisedIncidentTolerances(owners, raisedEdges, raisedVertices, (f) => seen.push(f), previousIndex)
        assert.deepEqual(seen, expected)
    }
})

test('edited tolerance maps, external readers and suspended private operations require the full reference rescan', () => {
    let escaped
    withReferenceIncidence((owners, settings) => {
        const observe = () => WireHealingTolerances.observeFaceTolerancePublication(owners, settings)
        escaped = observe
        const before = observe()
        assert.ok(before)
        assert.equal(observe(), before)
        for (const map of Object.values(settings)) {
            let generation = observe()
            map.set(1, 0.25)
            assert.notEqual(observe(), generation)
            generation = observe()
            map.delete(1)
            assert.notEqual(observe(), generation)
            map.set(2, 3)
            generation = observe()
            map.clear()
            assert.notEqual(observe(), generation)
        }
        const changed = { ...settings, vertexToleranceById: new Map() }
        assert.equal(WireHealingTolerances.observeFaceTolerancePublication(owners, changed), null)
        Object.defineProperty(settings.vertexToleranceById, 'get', { value: Map.prototype.get, configurable: true })
        assert.equal(observe(), null)
        delete settings.vertexToleranceById.get
        Object.defineProperty(owners, 'values', { value: Map.prototype.values, configurable: true })
        assert.equal(observe(), null)
        delete owners.values
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(observe), null)
        assert.ok(observe())
        assert.equal(WireHealingTolerances.observeFaceTolerancePublication(new Map(owners), settings), null)
        assert.equal(WireHealingTolerances.observeFaceTolerancePublication(owners, WireHealingTolerances.createShapeToleranceStorage(owners)), null)
    })
    assert.equal(escaped(), null)
})

test('each private mesh repair checker publishes its own tolerance changes and diagnostics preserve independent writable maps', () => {
    withReferenceIncidence((owners, settings, component, input) => {
        settings.edgeToleranceById.set(60, 0.1)
        const original = WireHealingTolerances.observeFaceTolerancePublication(owners, settings)
        let diagnostic
        inspectMeshRepairComponent(component, owners, settings, input, (faces, localOwners, local) => {
            // An arbitrary inspector retains the ordinary mutable reads until the internal mesh repair starts.
            assert.equal(WireHealingTolerances.observeFaceTolerancePublication(localOwners, local), null)
            WireHealingTolerances.recognizePrivateCheckerToleranceOwners(localOwners, local)
            const initial = WireHealingTolerances.observeFaceTolerancePublication(localOwners, local)
            assert.ok(initial)
            assert.notEqual(initial, original)
            Object.defineProperty(settings.edgeToleranceById, 'get', { value: Map.prototype.get, configurable: true })
            assert.equal(WireHealingTolerances.observeFaceTolerancePublication(localOwners, local), null)
            delete settings.edgeToleranceById.get
            local.edgeToleranceById.set(60, 0.4)
            assert.notEqual(WireHealingTolerances.observeFaceTolerancePublication(localOwners, local), initial)
            assert.equal(WireHealingTolerances.observeFaceTolerancePublication(owners, settings), original)
            assert.equal(settings.edgeToleranceById.get(60), 0.1)
            diagnostic = () => WireHealingTolerances.observeFaceTolerancePublication(localOwners, local)
            return new Map([...faces.keys()].map((key) => [key, false]))
        })
        assert.ok(diagnostic())
        const copy = captureMeshRepairSnapshot(component, owners, settings, input)
        assert.equal(WireHealingTolerances.observeFaceTolerancePublication(copy.owners, copy.settings), null)
        copy.settings.edgeToleranceById.set(60, 5)
        assert.equal(settings.edgeToleranceById.get(60), 0.1)
    })
})

test('disconnected transferred spline faces retain public reference tessellation across physical units and caller-owned jobs', async () => {
    const reference = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print: () => {}, printErr: () => {} })
    const bytes = buildMultiFaceFixture(4)
    for (const params of [
        null,
        { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.003, angularDeflection: 0.8 },
        { linearUnit: 'inch' }
    ]) {
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.deepEqual(await ReadFile('step', bytes, params), expected)
        let jobsDispatched = 0
        const actual = await ReadFile('step', bytes, params, {
            parallelMesh: {
                async runMeshJobs(jobs, run) {
                    jobsDispatched += jobs.length
                    return await Promise.all(jobs.map((job) => run(structuredClone(job))))
                }
            }
        })
        assert.ok(jobsDispatched > 0)
        assert.deepEqual(actual, expected)
    }
})
