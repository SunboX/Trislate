import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { HealedWireHandoff } from '../../../src/mesh/sampler/bspline/wires/healed-wire-handoff.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { captureMeshRepairSnapshot } from '../helpers/mesh-repair-snapshot.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import assert from 'node:assert/strict'
import { buildCurvedStripShell } from '../helpers/curved-strip-shell.mjs'
import test from 'node:test'

/**
 * Produces two spline faces with a nonuniform shared edge.
 * @returns {Uint8Array} Input with an explicit repair precision in millimeters.
 */
function buildFixture() {
    const source = new TextDecoder().decode(buildCurvedStripShell())
    const ids = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
    return buildStepFaceSubsetFixture(source, ids, {}, { lengthPrecision: 0.03 })
}

/**
 * Builds fresh topology and settings inside the active private import.
 * @param {Uint8Array} bytes STEP subset bytes.
 * @returns {{faces: object[], settings: object}} Faces and settings with their own owner map.
 */
function buildModel(bytes) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(document, representation).faces
    const unit = StepUnits.resolveLength(document)
    const precision = StepUnits.resolveLengthPrecision(document, unit)
    const settings = buildMeshingSettings(faces, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 }, { ...unit, precision })
    return { faces, settings }
}

/**
 * Gets the owner record of the outer wire of a face.
 * @param {{faces: object[], settings: object}} model Shape.
 * @param {number} index Face index.
 * @returns {object} Owner record of the face.
 */
function ownerOf({ faces, settings }, index) {
    const { edges } = faces[index].bounds[0]
    return settings.edgeOwnerSamplingInputs.get(edges[0].id).find((owner) => owner.faceBoundEdges[0] === edges)
}

/**
 * Heals the outer wire of every face.
 * @param {object[][]} wires Outer edge arrays in face order.
 * @param {object} settings Settings that own the incidences of these wires.
 * @returns {object[]} Prepared wires in face order.
 */
function heal(wires, settings) {
    return wires.map((edges) =>
        SharedBsplineWireHealing.prepareBsplineSharedWireHealing(edges, settings, BsplineSurfaceWire.sampleRawPcurveChains, {})
    )
}

/**
 * Heals the original shape, optionally while one of its faces is being sampled.
 * @param {{faces: object[], settings: object}} model Original shape.
 * @param {number|null} active Index of the sampled face, whose support then has an active evaluation context.
 * @returns {{wires: object[], spans: number[]|null}} Prepared wires, and the adaptor spans that the sampled face continues with.
 */
function healOriginal(model, active) {
    const wires = model.faces.map((face) => face.bounds[0].edges)
    if (active === null) {
        return { wires: heal(wires, model.settings), spans: null }
    }
    const { surface } = ownerOf(model, active)
    return withBsplineSurfaceEvaluationContext(surface, (context) => {
        const entry = context.resolveSurface(surface)
        // A knot keeps the incoming span when it is valid, so this probe exposes a different span history.
        const middle = [surface.uKnotVector, surface.vKnotVector].map((knots) => knots[Math.floor(knots.length / 2)])
        entry.resolveAdaptorSpans(...middle)
        const healed = heal(wires, model.settings)
        return { wires: healed, spans: [...entry.resolveAdaptorSpans(...middle)] }
    })
}

/**
 * Repairs a private copy of all faces.
 * @param {{faces: object[], settings: object}} model Original shape.
 * @returns {object[]} Prepared private wires in face order.
 */
function healCopy(model) {
    const owners = model.settings.edgeOwnerSamplingInputs
    const component = new Map(model.faces.map((face, index) => [face.bounds[0].edges, ownerOf(model, index)]))
    const input = StepMeshingScope.capturePrivateStepGeometryInput(ownerOf(model, 0).surface)
    assert.ok(input)
    const snapshot = captureMeshRepairSnapshot(component, owners, model.settings, input)
    return heal(
        [...snapshot.faces.values()].map((face) => face.faceBoundEdges[0]),
        snapshot.settings
    )
}

/**
 * Lists everything that a consumer of healed wires can read, without object identities.
 * @param {{wires: object[], spans: number[]|null}} healed Prepared wires and final adaptor spans.
 * @param {{faces: object[], settings: object}} model Shape that owns them.
 * @returns {object} Comparable wires, spans, shared ranges and tolerances.
 */
function summarize({ wires, spans }, model) {
    return {
        spans,
        wires: wires.map((wire) => ({
            edges: wire.edges.map((edge) => ({ id: edge.id, degenerated: edge.degenerated, start: edge.start, end: edge.end })),
            chains: wire.chains,
            reversed: wire.computedOrientationReversed,
            natural: wire.computedNaturalBoundaryRequired,
            fixed: wire.fixedJunctionCount,
            inserted: wire.insertedJunctionCount
        })),
        ranges: model.faces.map((face) =>
            face.bounds[0].edges.map((edge) => [edge.id, edge.transferredParameterRange, edge.workingParameterRange])
        ),
        edgeTolerances: [...model.settings.edgeToleranceById],
        vertexTolerances: [...model.settings.vertexToleranceById]
    }
}

/**
 * Heals a shape with and without an earlier private copy and compares the results.
 * @param {Uint8Array} bytes STEP subset bytes.
 * @param {{prepare?: function(object): void, change?: function(object): void, active?: number|null}} [options={}] Change of the
 * shape before and between both runs, applied to the reference as well, and the face that is being sampled.
 * @returns {boolean[]} For every face, whether the original shape took the pcurves of its private copy.
 */
function compareWithReference(bytes, { prepare = () => {}, change = () => {}, active = null } = {}) {
    return StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            const reference = buildModel(bytes)
            prepare(reference)
            change(reference)
            const expected = healOriginal(reference, active)
            const model = buildModel(bytes)
            prepare(model)
            const copied = healCopy(model)
            change(model)
            const healed = healOriginal(model, active)
            assert.ok(expected.wires.every(Boolean))
            assert.deepEqual(summarize(healed, model), summarize(expected, reference))
            healed.wires.forEach((wire, index) => {
                for (const edge of wire.edges) {
                    assert.ok(edge.degenerated || model.faces[index].bounds[0].edges.includes(edge))
                    assert.ok(!copied[index].edges.includes(edge))
                }
                for (const point of wire.chains.flat().flatMap((sample) => [sample.position, sample.uv])) {
                    assert.ok(!copied[index].edges.some((edge) => point === edge.start || point === edge.end))
                }
            })
            // Both shapes share the underlying pcurves but keep separate mutable records.
            return healed.wires.map((wire, index) =>
                wire.chains.every((chain, edge) => chain[0].pcurve === copied[index].chains[edge][0].pcurve)
            )
        })
    )
}

test('the original shape takes the wires healed on its private copy', async () => {
    assert.deepEqual(compareWithReference(buildFixture()), [true, true])
})

test('a face that is being sampled is healed on its own adaptor', async () => {
    const bytes = buildFixture()
    assert.deepEqual(compareWithReference(bytes, { active: 0 }), [false, true])
    assert.deepEqual(compareWithReference(bytes, { active: 1 }), [true, false])
})

test('a different result of the sampled face ends the handoff for the faces after it', async (context) => {
    const bytes = buildFixture()
    const { confirms } = HealedWireHandoff.prototype
    const mock = context.mock.method(
        HealedWireHandoff.prototype,
        'confirms',
        /**
         * Compares the recorded result with one raised vertex tolerance.
         * @this {HealedWireHandoff}
         * @param {number} faceIndex Index of the healed face.
         * @param {object[]} repairs Intersection repairs of its wires.
         * @param {object} state Tolerance state after the face.
         * @returns {boolean} Whether the handoff accepts the changed result.
         */
        function confirmRaisedTolerance(faceIndex, repairs, state) {
            assert.equal(confirms.call(this, faceIndex, repairs, state), true)
            const [[id, tolerance]] = state.vertexToleranceById
            const vertexToleranceById = new Map(state.vertexToleranceById).set(id, tolerance * 2)
            return confirms.call(this, faceIndex, repairs, { ...state, vertexToleranceById })
        }
    )
    assert.deepEqual(compareWithReference(bytes, { active: 0 }), [false, false])
    assert.deepEqual(
        mock.mock.calls.map((call) => call.result),
        [false]
    )
})

test('changing a repair input causes the original wires to be processed again', async () => {
    const bytes = buildFixture()
    /**
     * Gets the first edge of the first face.
     * @param {{faces: object[]}} model Shape.
     * @returns {object} Edge occurrence.
     */
    const firstEdge = (model) => model.faces[0].bounds[0].edges[0]
    const changes = {
        'edge tolerance': (model) => model.settings.edgeToleranceById.set(firstEdge(model).id, 0.02),
        'vertex tolerance': (model) => model.settings.vertexToleranceById.set(firstEdge(model).startVertexId, 0.02),
        'edge field': (model) => (firstEdge(model).vertexTolerances = [0.01, 0.01]),
        'vertex array': (model) => (firstEdge(model).start = firstEdge(model).start.slice()),
        precision: (model) => (model.settings.repairPrecision = 0.02),
        'edge polygon': (model) => {
            const { id, start, end } = firstEdge(model)
            const polygon = { start, end, points: [start.slice(), end.slice()] }
            model.settings.edgePointOverrides = new Map(model.settings.edgePointOverrides ?? []).set(id, polygon)
        },
        'working provenance': (model) => {
            const { start } = firstEdge(model)
            WorkingPoint.retain(
                start,
                start.map((value) => value + 1e-9),
                1
            )
        }
    }
    for (const [name, change] of Object.entries(changes)) {
        assert.deepEqual(compareWithReference(bytes, { change }), [false, false], name)
    }
})

test('a two-wire neighbor with a possible seam or a rational support keeps the component out of the handoff', async () => {
    const bytes = buildFixture()
    /**
     * Declares a second wire on the first face and replaces its nearly closed support.
     * @param {{faces: object[], settings: object}} model Shape.
     * @param {{open?: boolean, rational?: boolean}} support Whether the support ends apart from its start, and whether one pole
     * has another weight.
     * @returns {void}
     */
    const declare = (model, { open = false, rational = false }) => {
        const owner = ownerOf(model, 0)
        const { surface } = owner
        owner.faceBoundCount = 2
        if (open) {
            surface.controlPoints = surface.controlPoints.map((row, index) =>
                index < surface.controlPoints.length - 1 ? row : row.map(([x, y, z]) => [x, y, z + 1])
            )
        }
        if (rational) {
            surface.weights = surface.controlPoints.map((row) => row.map(() => 1))
            surface.weights[1][1] = 1.5
        }
    }
    assert.deepEqual(compareWithReference(bytes, { prepare: (model) => declare(model, {}) }), [false, false])
    assert.deepEqual(compareWithReference(bytes, { prepare: (model) => declare(model, { open: true }) }), [true, true])
    assert.deepEqual(compareWithReference(bytes, { prepare: (model) => declare(model, { open: true, rational: true }) }), [false, false])
})

test('a wire without transferred pcurves is healed for each shape', async () => {
    const bytes = buildFixture()
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            const model = buildModel(bytes)
            for (const edge of model.faces.flatMap((face) => face.bounds[0].edges)) {
                delete edge.transferredOwnerPcurve
            }
            const copied = healCopy(model)
            const { wires } = healOriginal(model, null)
            wires.forEach((wire, index) => {
                assert.ok(wire.chains.some((chain, edge) => chain[0].pcurve !== copied[index].chains[edge][0].pcurve))
            })
        })
    )
})
