import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStep } from '../../../src/step/parser.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createStyledFace } from '../helpers/styled-face-fixture.mjs'

/** Creates independently linked, deliberately generic colored planar topology. */
function document() {
    const bytes = createStyledFace('BOTH', true)
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const representation = [...semantic.nodes.values()].find((n) => n.kind === 'part' && n.representation)?.representation
    assert.ok(representation)
    return { bytes, linked, representation }
}

test('document indexes preserve independent representation colors and ordinary topology', () => {
    const { linked, representation } = document()
    const indexed = PlanarTopology.createDocumentInputs(linked)
    const expected = PlanarTopology.build(linked, representation)
    const first = PlanarTopology.build(linked, representation, { topologyDocumentInputs: indexed })
    const second = PlanarTopology.build(linked, representation, { topologyDocumentInputs: indexed })
    assert.deepEqual(first, expected)
    assert.deepEqual(second, expected)
    assert.equal(first.faces[0].color.red, 0.25)
    assert.notEqual(first.faces[0].color, second.faces[0].color)
    first.faces[0].color.red = 0.91
    assert.equal(second.faces[0].color.red, 0.25)
    assert.equal(PlanarTopology.build(linked, representation, { topologyDocumentInputs: indexed }).faces[0].color.red, 0.25)
})

test('foreign document inputs cannot supply another document colors or graph', () => {
    const a = document(),
        b = document()
    const indexed = PlanarTopology.createDocumentInputs(a.linked)
    const color = [...b.linked.entities.values()].find((e) => e.name === 'COLOUR_RGB')
    color.linkedArgs[1] = 0.875
    const expected = PlanarTopology.build(b.linked, b.representation)
    const actual = PlanarTopology.build(b.linked, b.representation, { topologyDocumentInputs: indexed })
    assert.deepEqual(actual, expected)
    assert.equal(actual.faces[0].color.red, 0.875)
    const rebuilt = PlanarTopology.createDocumentInputs(b.linked)
    assert.deepEqual(PlanarTopology.build(b.linked, b.representation, { topologyDocumentInputs: rebuilt }), expected)
})

test('the document-index context does not escape into mesh job transport', async () => {
    const { bytes } = document()
    let jobs
    await ReadStepFile(bytes, null, {
        parallelMesh: {
            /** Captures transport inputs before any mesh job is dispatched. */
            runMeshJobs(entries) {
                jobs = entries
                return []
            }
        }
    })
    assert.ok(jobs.length)
    const copy = structuredClone(jobs)
    const visited = new WeakSet()
    /** Walks worker-facing data without revisiting linked STEP graph cycles. */
    function inspect(value) {
        if (!value || typeof value !== 'object' || visited.has(value)) return
        visited.add(value)
        assert.equal(Object.hasOwn(value, 'topologyDocumentInputs'), false)
        if (value instanceof Map) {
            for (const [key, item] of value) {
                inspect(key)
                inspect(item)
            }
        } else for (const item of Object.values(value)) inspect(item)
    }
    inspect(copy)
})
