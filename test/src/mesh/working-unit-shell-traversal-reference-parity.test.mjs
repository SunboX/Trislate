import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'

/**
 * Creates an array of planar strips sharing the same cubic edges in opposite directions.
 * Each spline dips below its starting point and crosses the previous lower trim.
 * The two incident faces must see the same edge repair before the next strip is read.
 * @param {number} count Number of adjacent strips, at least two.
 * @returns {Uint8Array} Two placements of the same connected shell in millimetres.
 */
function buildStripAssembly(count) {
    const model = new GeneratedStepFaces()
    const lower = Array.from({ length: count + 1 }, (_, index) => [10 * index, 0, 0])
    const upper = lower.map(([x]) => [x, 5, 0])
    const dividers = lower.map((point, index) => {
        if (index === 0 || index === count) {
            return model.line(point, upper[index])
        }
        const x = point[0]
        const curve = model.cubic([point, [x - 0.1, -0.07, 0], [x - 0.05, 1, 0], upper[index]])
        return model.edge(curve, point, upper[index])
    })
    for (let index = 0; index < count; index += 1) {
        const bottom = model.line(lower[index], lower[index + 1])
        const top = model.line(upper[index + 1], upper[index])
        model.face(model.plane(), [[bottom, dividers[index + 1], top, ...GeneratedStepFaces.reverse([dividers[index]])]])
    }
    return buildRepeatedStepInstanceFixture(model.bytes(), [
        { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        { origin: [0, 20, 0], xAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    ])
}

test('adjacent repairs preserve shared cubic trims and inch shell traversal across placements', { timeout: 600000 }, async () => {
    const count = 12
    const bytes = buildStripAssembly(count)
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const faceIds = [...linked.entities.values()].filter((entity) => entity.name === 'ADVANCED_FACE').map((entity) => entity.id)
    const expected = referenceBuild.TraceStepTopology(bytes, { linearUnit: 'inch', faceIds })
    assert.equal(expected.success, true)
    assert.equal(expected.shells.length, 2)
    const semantic = SemanticDocumentBuilder.build(linked)
    const faces = []
    const visited = new Set()

    /**
     * Visits each original representation once in assembly order.
     * @param {{representation?: object, children?: object[], reference?: object}|undefined} node Occurrence, product or absent target.
     * @returns {void} Appends transferred faces to the traversal.
     */
    function visit(node) {
        if (!node || visited.has(node)) {
            return
        }
        visited.add(node)
        if (node.representation) {
            faces.push(...PlanarTopology.build(linked, node.representation, { lengthUnitScale: 1 / 25.4 }).faces)
        }
        for (const child of node.children ?? []) {
            visit(child)
        }
        visit(node.reference)
    }
    for (const root of semantic.roots) {
        visit(root)
    }
    assert.equal(faces.length, count)
    for (const shell of expected.shells) {
        assert.deepEqual(
            faces.map((face) => face.id),
            shell.faceIds
        )
    }

    // Both owners of every interior divider must publish the same repair in source
    // units. The diagnostic trace reports its final shared tolerance in inches.
    const expectedEdges = new Map(
        expected.faces.flatMap((face) => face.wires.flatMap((wire) => wire.edges.map((edge) => [edge.sourceId, edge])))
    )
    const repairs = new Map()
    for (const face of faces) {
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const actual = edge.healedEdgeTolerance / 25.4
            if (edge.sourceEdgeId || !(actual > 1e-7)) {
                continue
            }
            const target = expectedEdges.get(edge.id)
            assert.ok(target, `missing shared edge ${edge.id}`)
            assert.ok(Math.abs(actual - target.tolerance) < 1e-9, `edge ${edge.id} has tolerance ${actual}, expected ${target.tolerance}`)
            const tolerances = repairs.get(edge.id) ?? []
            tolerances.push(actual)
            repairs.set(edge.id, tolerances)
        }
    }
    assert.equal(repairs.size, count - 1)
    for (const tolerances of repairs.values()) {
        assert.equal(tolerances.length, 2)
        assert.equal(tolerances[0], tolerances[1])
    }
})
