import { geometryKind } from '../helpers/diagnostic-output.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { transferParametricEdge } from '../../../src/brep/transfer/parametric-edge-transfer.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

import { traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

/**
 * Builds a partial end cap sharing one of the two upper arcs of a periodic cylinder.
 * @param {number} phase Upper seam angle, in radians. Offsetting the two arc pairs forces the upper arc to split.
 * @returns {Uint8Array} Two adjacent faces sharing an arc with radial lines at its endpoints.
 */
function cappedCylinder(phase) {
    const step = new GeneratedStepFaces()
    const first = [3, 0, 0]
    const last = [-3, 0, 0]
    const origin = [0, 0, 0]
    const base = step.arc(origin, 3, first, last)
    const complement = step.arc(origin, 3, last, first)
    const top = [3 * Math.cos(phase), 3 * Math.sin(phase), 2]
    const other = [-top[0], -top[1], 2]
    const rim = [step.arc([0, 0, 2], 3, top, other), step.arc([0, 0, 2], 3, other, top)]
    step.face(step.add(`CYLINDRICAL_SURFACE('',${step.placement()},3.)`), [[base, complement], GeneratedStepFaces.reverse(rim)])
    step.face(step.plane(step.placement([0, 0, 2])), [[rim[1], step.line(top, [0, 0, 2]), step.line([0, 0, 2], other)]])
    return step.bytes()
}

for (const placement of [
    { permutation: [0, 1, 2], translation: [0, 0, 0] },
    { permutation: [1, 2, 0], translation: [1.3, -2.7, 4.1] },
    { permutation: [2, 0, 1], translation: [-0.7, 3.1, -2.3] }
]) {
    test(`periodic split vertices copy incident line ranges through topology replacement: ${JSON.stringify(placement)}`, async () => {
        const source = new TextDecoder().decode(cappedCylinder(1.1))
        const ids = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
        const bytes = buildStepFaceSubsetFixture(source, ids, placement)
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const { topology: expected, jobs: capturedJobs, faces } = await traceGeneratedMesh(bytes, { linearUnit })
            // Job inputs retain the original edge. The transfer trace exposes both intervals produced by seam repair.
            const shared = faces[1].bounds[0].edges.find((edge) => edge.curveType === 'CIRCLE')
            const arcs = expected.faces[1].wires[0].edges.filter((edge) => edge.sourceId === shared.id)
            assert.equal(arcs.length, 2)
            assert.notEqual(arcs[0].firstParameter, arcs[1].firstParameter)
            const expectedLines = new Map(
                expected.faces
                    .flatMap((face) => face.wires.flatMap((wire) => wire.edges))
                    .filter((edge) => geometryKind(edge.curveType) === 'Line')
                    .map((edge) => [edge.sourceId, [edge.firstParameter, edge.lastParameter]])
            )
            let checked = 0
            for (const job of capturedJobs) {
                for (const edge of job.faces.flatMap((face) => face.bounds.flatMap((bound) => bound.edges))) {
                    if (!expectedLines.has(edge.id)) {
                        continue
                    }
                    assert.deepEqual(
                        transferParametricEdge(edge, job.options.meshingSettings).range,
                        expectedLines.get(edge.id),
                        `unit=${linearUnit}, edge=${edge.id}`
                    )
                    checked += 1
                }
            }
            assert.equal(checked, 2, `unit=${linearUnit}, reference lines=${expectedLines.size}`)
        }
    })
}
