import { buildSplineNeighbors } from './generated-trim-geometry.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'

/**
 * Builds two adjacent B-spline faces sharing a trimmed edge, with meshing settings whose
 * edge and vertex tolerance maps are pre-seeded by the caller.
 * @param {(settings: object) => void} seed Writes initial meshing tolerances before healing.
 * @param {object} [parameters] Meshing parameters passed to the settings builder.
 * @returns {Promise<{faces: object[], settings: object}>} Fresh topology and settings.
 */
async function buildSharedWireCase(seed, parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 }) {
    const { bytes } = buildSplineNeighbors({ lengthPrecision: 0.03, speed: 2 })
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(document, representation, { fixPlanarIntersections: false }).faces
    const unit = StepUnits.resolveLength(document)
    const precision = StepUnits.resolveLengthPrecision(document, unit)
    const settings = buildMeshingSettings(faces, parameters, { ...unit, precision })
    for (const face of faces) {
        for (const edge of face.bounds[0].edges) {
            edge.workingParameterRange = transferParametricEdge(edge, settings).range.slice()
            edge.workingParameterScale = settings.lengthUnitScale
        }
    }
    settings.edgeToleranceById = new Map()
    settings.vertexToleranceById = new Map()
    seed(settings)
    return { faces, settings }
}

/**
 * Heals both faces in order and returns each prepared wire.
 * @param {{faces: object[], settings: object}} healingCase Topology and settings from `buildSharedWireCase`.
 * @returns {object[]} Prepared wires in face order.
 */
function healAll({ faces, settings }) {
    return faces.map((face) =>
        SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
            face.bounds[0].edges,
            settings,
            BsplineSurfaceWire.sampleRawPcurveChains
        )
    )
}

/**
 * Lists a tolerance map's entries in insertion order with exact numeric spelling, including signed zero.
 * @param {Map<number, number>} map Tolerance map.
 * @returns {string[]} One `id=value` entry per key.
 */
function entries(map) {
    return [...map].map(([id, value]) => `${id}=${Object.is(value, -0) ? '-0' : value}`)
}

test('healed tolerance publication only raises meshing tolerances and is reproducible in insertion order', async () => {
    const first = await buildSharedWireCase(() => {})
    const wires = healAll(first)
    assert.ok(wires.every((wire) => wire !== null))
    assert.ok(first.settings.edgeToleranceById.size > 0)
    assert.ok(first.settings.vertexToleranceById.size > 0)
    const healedEdges = new Set(wires.flatMap((wire) => wire.edges.map((edge) => edge.id)))
    for (const [id, tolerance] of first.settings.edgeToleranceById) {
        assert.ok(healedEdges.has(id), `edge ${id} belongs to the healed component`)
        assert.ok(Number.isFinite(tolerance) && tolerance > 0)
    }

    // A second, independent topology must publish the same values in the same key order.
    const second = await buildSharedWireCase(() => {})
    healAll(second)
    assert.deepEqual(entries(second.settings.edgeToleranceById), entries(first.settings.edgeToleranceById))
    assert.deepEqual(entries(second.settings.vertexToleranceById), entries(first.settings.vertexToleranceById))

    // Publication is a monotone maximum: a larger pre-existing value survives, a smaller one is raised,
    // and pre-seeded keys keep their original insertion position.
    const [firstEdgeId, firstEdgeTolerance] = [...first.settings.edgeToleranceById][0]
    const [firstVertexId, firstVertexTolerance] = [...first.settings.vertexToleranceById][0]
    const seeded = await buildSharedWireCase((settings) => {
        settings.edgeToleranceById.set(-1, 7)
        settings.edgeToleranceById.set(firstEdgeId, firstEdgeTolerance * 4)
        settings.vertexToleranceById.set(firstVertexId, firstVertexTolerance / 4)
    })
    healAll(seeded)
    const seededEdges = [...seeded.settings.edgeToleranceById]
    assert.deepEqual(seededEdges[0], [-1, 7])
    assert.deepEqual(seededEdges[1], [firstEdgeId, firstEdgeTolerance * 4])
    assert.equal(seeded.settings.vertexToleranceById.get(firstVertexId), firstVertexTolerance)
    assert.equal([...seeded.settings.vertexToleranceById.keys()][0], firstVertexId)
    for (const [id, tolerance] of first.settings.edgeToleranceById) {
        if (id !== firstEdgeId) {
            assert.equal(seeded.settings.edgeToleranceById.get(id), tolerance)
        }
    }
})

test('a prepared wire records the sampling budget of the settings that sampled it', async () => {
    const healingCase = await buildSharedWireCase(() => {})
    const { settings } = healingCase
    const [prepared] = healAll(healingCase)
    const budget = [settings.linearDeflection, settings.angularDeflection, settings.minimumCurveLength, settings.lengthUnitScale].join('|')
    assert.equal(prepared.samplingBudget, budget)

    // The same budget reuses the retained polygon; a different budget resamples every changed interval.
    const face = healingCase.faces[0]
    const again = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
        face.bounds[0].edges,
        settings,
        BsplineSurfaceWire.sampleRawPcurveChains
    )
    assert.deepEqual(
        again.chains.map((chain) => chain.length),
        prepared.chains.map((chain) => chain.length)
    )
    const finer = { ...settings, linearDeflection: settings.linearDeflection / 8 }
    const resampled = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
        face.bounds[0].edges,
        finer,
        BsplineSurfaceWire.sampleRawPcurveChains
    )
    assert.equal(
        resampled.samplingBudget,
        [finer.linearDeflection, finer.angularDeflection, finer.minimumCurveLength, finer.lengthUnitScale].join('|')
    )
    assert.ok(
        resampled.chains.reduce((sum, chain) => sum + chain.length, 0) >= prepared.chains.reduce((sum, chain) => sum + chain.length, 0)
    )
})

test('each change of a healed tolerance is published once, however many separate faces the model has', async (t) => {
    const { edgeToleranceById } = BsplineWireTolerances.createWireToleranceState([], { lengthUnitScale: 1 })
    const { mock } = t.mock.method(Object.getPrototypeOf(edgeToleranceById), 'changedSince')
    const count = 12
    const result = await ReadStepFile(buildMultiFaceFixture(count), null)
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, count)

    // The faces share no edge, so their wires are healed and published one after the other with a common state.
    const listed = new Map()
    for (const call of mock.calls) {
        listed.set(call.this, (listed.get(call.this) ?? []).concat(call.result))
    }
    const common = [...listed].filter(([tolerances]) => tolerances.size === count * 4)
    assert.equal(common.length, 2, 'one state for the edges and one for the vertices')
    for (const [tolerances, identities] of common) {
        assert.equal(identities.length, tolerances.changeCount)
        assert.deepEqual([...new Set(identities)], [...tolerances.keys()])
    }
})
