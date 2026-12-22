import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { WireHealingTolerances } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { inspectMeshRepairComponent } from '../../../src/mesh/sampler/wires/mesh-repair-snapshot.mjs'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'
import {
    snapshotLackingPcurveTolerances,
    withLackingPcurveTolerances
} from '../../../src/mesh/sampler/pcurves/lacking-pcurve-tolerances.mjs'

/** Builds a supplied straight pcurve on a plane within the private import's descriptor lifetime. */
function withTransferredSurface(operation) {
    const entities = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=PLANE('',#4);
        #6=CARTESIAN_POINT('',(0.,0.));#7=DIRECTION('',(1.,0.));#8=VECTOR('',#7,1.);#9=LINE('',#6,#8);
        #10=DEFINITIONAL_REPRESENTATION('',(#9),$);#11=PCURVE('',#5,#10);
        #12=VECTOR('',#3,1.);#13=LINE('',#1,#12);
        ENDSEC;END-ISO-10303-21;`)).entities
    return StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const surface = AnalyticGeometry.describeSurface(entities.get(5))
        return operation(surface, StepMeshingScope.capturePrivateStepGeometryInput(surface), entities)
    }))
}

test('the private checker retains supplied geometry and materializes independent generated pcurves', () => {
    withTransferredSurface((surface, input, entities) => {
        assert.ok(input)
        const supplied = { curve: entities.get(9), sourceEntity: entities.get(11) }
        const curve = { type: 'bspline_curve', degree: 1, controlPoints: [[-0, 0], [2, 0]], knotVector: [0, 0, 1, 1], domain: [0, 1] }
        const generated = { id: 1, curve: entities.get(13) }
        const sourceEdge = { id: 2, pcurve: supplied }
        const stored = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [generated], chains: [[{ pcurve: curve }]] }], 1, surface).get(generated)
        generated.transferredOwnerPcurve = stored
        const bound = [generated, sourceEdge]
        const owner = { faceId: 5, surface, boundEdges: bound, faceBoundEdges: [bound] }
        const component = new Map([[bound, owner]])
        const owners = new Map(bound.map((edge) => [edge.id, [owner]]))
        const snapshot = captureMeshRepairSnapshot(component, owners, {}, input)
        const [first, second] = snapshot.owners.get(1)[0].boundEdges
        assert.notEqual(second.pcurve, supplied)
        assert.equal(second.pcurve.curve, supplied.curve)
        assert.equal(second.pcurve.sourceEntity, supplied.sourceEntity)
        assert.equal(first.transferredOwnerPcurve, stored)
        RetainedOwnerPcurve.resolveOwnerPcurve(first, {}, surface).controlPoints[0][0] = 9
        assert.ok(Object.is(RetainedOwnerPcurve.resolveOwnerPcurve(generated, {}, surface).controlPoints[0][0], -0))
        const external = captureMeshRepairSnapshot(component, owners, {})
        const externalSource = external.owners.get(1)[0].boundEdges[1].pcurve
        assert.notEqual(externalSource.sourceEntity, supplied.sourceEntity)
        assert.notEqual(externalSource.curve.linkedArgs, supplied.curve.linkedArgs)
        assert.notEqual(external.owners.get(1)[0].boundEdges[0].transferredOwnerPcurve, stored)
    })
})

test('private wire gap repair reuses current incident tolerances only while every wire-local value agrees', () => {
    withTransferredSurface((surface, input) => {
        const state = { edgeToleranceById: new Map([[10, 0.25]]), vertexToleranceById: new Map([[1, -0], [2, 0.1]]) }
        const edges = [{ id: 10, startVertexId: 1, endVertexId: 2 }]
        const curve = { type: 'line', origin: [0, 0], direction: [1, 0], domain: [0, 1] }
        const chains = [[{ parameter: 0, pcurve: curve }, { parameter: 1, pcurve: curve }]]
        const snapshot = snapshotLackingPcurveTolerances(edges, state, chains)
        state.edgeToleranceById.set(11, 2)
        assert.equal(withLackingPcurveTolerances(state, snapshot, edges, chains, input), state)
        state.vertexToleranceById.set(1, 0)
        const chronological = withLackingPcurveTolerances(state, snapshot, edges, chains, input)
        assert.notEqual(chronological, state)
        assert.ok(Object.is(chronological.vertexToleranceById.get(1), -0))
        chains[0][1].parameter = 0.5
        assert.equal(withLackingPcurveTolerances(state, snapshot, edges, chains, input), state)
    })
})

/** Creates one converted face and a shared edge for inspecting isolated mesh repair state. */
function createCheckerTopology(surface) {
    const edge = { id: 7, startVertexId: 10, endVertexId: 11, start: [-0, 0, 0], end: [1, 0, 0] }
    const bound = [edge]
    const face = { faceId: 1, surface, edge, boundEdges: bound, faceBoundEdges: [bound] }
    const component = new Map([[bound, face]])
    const owners = new Map([[edge.id, [face]]])
    return { edge, bound, component, owners }
}

test('the checker preserves chronological shape tolerances and independently mutable owner aliases', () => {
    let held
    let source
    withTransferredSurface((surface, input) => {
        const { edge, bound, component, owners } = createCheckerTopology(surface)
        const settings = WireHealingTolerances.createShapeToleranceStorage(owners)
        source = settings.edgeToleranceById
        settings.vertexToleranceById = source
        source.set(7, -0).set(19, Infinity).set(3, NaN)
        const provenance = Symbol('topological tolerance map')
        Object.defineProperty(edge, provenance, { value: source })

        /** Performs the synchronous check and records the private handle seen by its face and edge. */
        function check() {
            let local
            const failures = inspectMeshRepairComponent(component, owners, settings, input, (faces, incidents, state) => {
                const face = incidents.get(7)[0]
                local = state.edgeToleranceById
                assert.equal(face.edge[provenance], local)
                assert.equal(state.vertexToleranceById, local)
                assert.notEqual(local, source)
                assert.equal(faces.get(face.boundEdges), face)
                assert.notEqual(face.surface, surface)
                return new Map([[face.boundEdges, true]])
            })
            assert.equal(failures.get(bound), true)
            return local
        }

        const first = check()
        const sibling = check()
        const sourceIt = source.keys()
        assert.deepEqual(sourceIt.next(), { done: false, value: 7 })
        source.set(7, 0).delete(19)
        source.set(41, 17)
        assert.deepEqual([...sourceIt], [3, 41])
        const current = check()
        assert.ok(Object.is(first.get(7), -0))
        assert.ok(Object.is(sibling.get(7), -0))
        assert.ok(Object.is(current.get(7), 0))
        assert.equal(current.has(19), false)

        const entries = first.entries()
        assert.deepEqual(entries.next().value, [7, -0])
        first.delete(19)
        assert.equal(first.set(29, 11), first)
        assert.deepEqual([...entries], [[3, NaN], [29, 11]])
        assert.deepEqual([...first.values()], [-0, NaN, 11])
        const seen = []
        sibling.forEach((value, id, map) => {
            assert.equal(map, sibling)
            seen.push([id, value])
            if (id === 19) map.set(47, 10)
        })
        assert.deepEqual(seen, [[7, -0], [19, Infinity], [3, NaN], [47, 10]])
        first.clear()
        source.clear()
        assert.equal(first.size, 0)
        assert.deepEqual([...current], [[7, 0], [3, NaN], [41, 17]])
        assert.equal(sibling.size, 4)

        source.set(7, -0)
        held = check()
        StepMeshingScope.withoutPrivateStepMeshingInputs(() => {
            const full = captureMeshRepairSnapshot(component, owners, settings, input)
            assert.equal(Object.getPrototypeOf(full.settings.edgeToleranceById), Map.prototype)
            assert.deepEqual(structuredClone(full.settings.edgeToleranceById), new Map([[7, -0]]))
            assert.equal(Object.getPrototypeOf(WireHealingTolerances.createShapeToleranceStorage(owners).edgeToleranceById), Map.prototype)
            inspectMeshRepairComponent(component, owners, settings, input, (_faces, _owners, state) => {
                assert.equal(Object.getPrototypeOf(state.edgeToleranceById), Map.prototype)
                return new Map()
            })
        })
    })
    source.set(7, 16)
    assert.ok(Object.is(held.get(7), -0))
    held.set(9, 13)
    assert.equal(source.has(9), false)
})

test('foreign and nonnumeric tolerance maps preserve mutable keys, cycles and graph aliases', () => {
    withTransferredSurface((surface, input) => {
        const { component, owners } = createCheckerTopology(surface)
        const settings = WireHealingTolerances.createShapeToleranceStorage(owners)
        for (const source of [settings.edgeToleranceById, new Map()]) {
            const key = { id: 41 }
            const value = { source }
            source.set(key, value)
            const current = { ...settings, edgeToleranceById: source, vertexToleranceById: source }
            inspectMeshRepairComponent(component, owners, current, input, (_faces, _owners, state) => {
                const local = state.edgeToleranceById
                const [[copiedKey, copiedValue]] = local
                assert.equal(Object.getPrototypeOf(local), Map.prototype)
                assert.equal(state.vertexToleranceById, local)
                assert.notEqual(copiedKey, key)
                assert.notEqual(copiedValue, value)
                assert.equal(copiedValue.source, local)
                local.clear()
                assert.equal(source.size, 1)
                return new Map()
            })
        }
    })
})

test('a foreign repeated wire retains its individual geometry reads inside a real STEP lifetime', () => {
    withTransferredSurface((surface, input, entities) => {
        const { edge, bound, component, owners } = createCheckerTopology(surface)
        const owner = owners.get(edge.id)[0]
        owners.get(edge.id).push({ ...owner })
        const settings = WireHealingTolerances.createShapeToleranceStorage(owners)
        let reads = 0
        Object.defineProperty(edge, 'curve', {
            get() {
                reads += 1
                return entities.get(13)
            },
            configurable: true
        })

        const inspect = (faces, copies) => {
            const [first, second] = copies.get(edge.id)
            assert.equal(first.boundEdges, second.boundEdges)
            assert.equal(first.edge, second.edge)
            assert.notEqual(first.edge, edge)
            first.edge.start[0] = 8
            assert.ok(Object.is(edge.start[0], -0))
            assert.equal(faces.get(first.boundEdges), first)
            return new Map([[first.boundEdges, true]])
        }
        inspectMeshRepairComponent(component, owners, settings, input, inspect)
        const originalReads = reads
        assert.ok(originalReads > 0)
        reads = 0
        assert.equal(inspectMeshRepairComponent(component, owners, settings, input, inspect, true).get(bound), true)
        assert.equal(reads, originalReads)
    })
})
