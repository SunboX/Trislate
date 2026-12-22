import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SphericalCircleOwnerCuts } from '../../../src/mesh/sampler/sphere/patches/boundaries/circle-owner-cuts.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { WireHealingTolerances } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildSphericalCircularWireFixture } from '../helpers/spherical-circular-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Compares physical pcurve descriptors and ranges without including their independently owned evaluators. */
function physicalCurves(result) {
    return result && [...result.edges].map(([id, edge]) => [
        id,
        edge.cuts,
        edge.pieces.map(({ domain, sourceDomain, pcurve }) => [domain, sourceDomain, pcurve])
    ])
}

test('a spherical pole edge is reused only for the unchanged transferred wire and preserves working vertex registration', async () => {
    const require = createRequire(import.meta.url)
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await require(referencePath)({ print() {}, printErr() {} })
    const radius = 3
    const translation = [0, 0, 0]
    const fixtures = [
        buildCircularSphericalTrimFixture({ radius, translation, axis: [0, 0, 1] }),
        buildClosedSphericalCircleFixture({ radius, translation }),
        buildSphericalCircularWireFixture({ radius })
    ]
    const parameters = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 1 }
    const settings = []
    for (const bytes of fixtures) {
        await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Reads the same model precision and tolerances passed to a normal worker job. */
                async runMeshJobs(jobs) {
                    settings.push(jobs[0].options.meshingSettings)
                    return jobs.map((job) => ({ ...job, mesh: null }))
                }
            }
        })
    }

    withMeshEvaluationScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const variants = fixtures.map((bytes, index) => {
            const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const root = SemanticDocumentBuilder.build(document).roots[0]
            const { faces } = PlanarTopology.build(document, root.representation, { lengthUnitScale: 1 })
            const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs(faces)
            const owner = [...owners.values()].flat().find((entry) => entry.surface.type === 'sphere')
            const computedFace = reference.TraceStepTopology(bytes, { faceIds: [owner.faceId], linearUnit: parameters.linearUnit }).faces[0]
            const vertexToleranceById = WireHealingTolerances.createShapeToleranceStorage(owners).vertexToleranceById
            for (const [id, value] of settings[index].vertexToleranceById) vertexToleranceById.set(id, value)
            return {
                owner,
                edges: owner.faceBoundEdges[0].slice(),
                settings: { ...settings[index], edgeOwnerSamplingInputs: owners, vertexToleranceById },
                computedFace
            }
        })
        const subject = variants[0].owner
        const current = variants[0].settings
        const owners = current.edgeOwnerSamplingInputs
        const tolerances = current.vertexToleranceById
        assert.ok(WireHealingTolerances.hasShapeToleranceReader(owners, tolerances))
        assert.equal(WireHealingTolerances.hasShapeToleranceReader(new Map(owners), tolerances), false)
        assert.equal(WireHealingTolerances.hasShapeToleranceReader(owners, new Map(tolerances)), false)
        const checker = WireHealingTolerances.createHealerToleranceCopies(current, owners).get(tolerances)
        assert.ok(checker)
        assert.equal(WireHealingTolerances.hasShapeToleranceReader(owners, checker), false)
        // A foreign subclass or instance-level reader can observe each call. Leave its full transfer intact.
        let reads = 0
        const counted = {
            configurable: true,
            /** Tracks observable reads of a caller-replaced Map operation. */
            get() {
                reads++
                return Map.prototype.get
            }
        }
        Object.defineProperty(tolerances, 'get', counted)
        assert.equal(WireHealingTolerances.hasShapeToleranceReader(owners, tolerances), false)
        assert.equal(reads, 0)
        assert.equal(SphericalCircleOwnerCuts.resolveOwnerTransfer(subject, current), null)
        assert.ok(reads > 0)
        delete tolerances.get
        const ordinary = { ...current, vertexToleranceById: new Map(tolerances) }
        for (let pass = 0; pass < 2; pass++) assert.equal(SphericalCircleOwnerCuts.resolveOwnerTransfer(subject, ordinary), null)
        const prototype = Object.getPrototypeOf(tolerances)
        const edited = Object.create(prototype, { get: counted })
        Object.setPrototypeOf(tolerances, edited)
        try {
            assert.equal(WireHealingTolerances.hasShapeToleranceReader(owners, tolerances), false)
            assert.equal(SphericalCircleOwnerCuts.resolveOwnerTransfer(subject, current), null)
        } finally {
            Object.setPrototypeOf(tolerances, prototype)
        }
        const vertex = subject.edge.startVertexId
        const original = tolerances.get(vertex)
        for (const tol of [0, -0, 0.03, original]) {
            tolerances.set(vertex, tol)
            assert.ok(Object.is(tolerances.get(vertex), tol))
            const fresh = StepMeshingScope.withoutPrivateStepMeshingInputs(() => SphericalCircleOwnerCuts.resolveOwnerTransfer(subject, current))
            assert.deepEqual(physicalCurves(SphericalCircleOwnerCuts.resolveOwnerTransfer(subject, current)), physicalCurves(fresh))
        }
        assert.ok(Object.is(checker.get(vertex), original))
        const wire = subject.faceBoundEdges[0]
        const location = [[1, 0, 0, 2], [0, 1, 0, 3], [0, 0, 1, 4], [0, 0, 0, 1]]
        for (const index of [0, 0, 1, 1, 0, 2, 0]) {
            const variant = variants[index]
            wire.splice(0, wire.length, ...variant.edges)
            const owner = { ...variant.owner, surface: subject.surface, faceBoundEdges: subject.faceBoundEdges }
            const result = SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, variant.settings)
            const uncached = StepMeshingScope.withoutPrivateStepMeshingInputs(() => SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, variant.settings))
            assert.deepEqual(physicalCurves(result), physicalCurves(uncached))
            const referenceEdges = variant.computedFace.wires.flatMap((entry) => entry.edges)
            if (index === 0) {
                assert.equal(result, null)
                assert.ok(referenceEdges.some((edge) => edge.degenerated))
                // Mesh endpoint sampling preserves a physical vertex's previously evaluated point
                // while replacing a placed polygon registration. A repeated query has the same effects.
                const point = wire.flatMap((edge) => [edge.start, edge.end]).find((endpoint) => Math.abs(endpoint[2]) < radius / 2)
                const working = point.map((coordinate, axis) => coordinate + (axis + 1) * 0.001)
                WorkingPoint.retain(point, working, 1, [9, 8, 7], location, true)
                assert.deepEqual(WorkingPoint.readRegistered(point, 1, location), [9, 8, 7])
                assert.equal(SphericalCircleOwnerCuts.resolveOwnerTransfer(owner, variant.settings), null)
                assert.deepEqual(WorkingPoint.read(point, 1), working)
                assert.equal(WorkingPoint.isRetainedPhysicalVertex(point, 1), true)
                assert.equal(WorkingPoint.readRegistered(point, 1, location), null)
            } else {
                assert.ok(result)
                for (const [id, entry] of result.edges) {
                    for (const { domain, pcurve } of entry.pieces) {
                        const edge = referenceEdges.find(
                            (child) => child.sourceId === id && child.firstParameter === domain[0] && child.lastParameter === domain[1]
                        )
                        assert.ok(edge)
                        if (edge.pcurveBspline) {
                            assert.deepEqual(pcurve.controlPoints.map((point) => point.slice(0, 2)), edge.pcurveBspline.controlPoints)
                        }
                    }
                }
            }
        }
    }))
})
