import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'

import { parseStep } from '../../../src/step/parser.mjs'
import { materializeFaceOccurrences } from '../helpers/explicit-face-occurrences.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

/**
 * Extracts face groups through the production semantic/topology path without tessellating them.
 *
 * @param {string} source STEP exchange contents.
 * @returns {number[][]} Ordered source face IDs for each transferred part group.
 */
function readSourceFaceGroups(source) {
    const linked = StepEntityLinker.link(parseStep(source))
    const semantic = SemanticDocumentBuilder.build(linked)
    return [...semantic.nodes.values()]
        .filter((node) => node.kind === 'part' && node.representation)
        .flatMap((node) => PlanarTopology.build(linked, node.representation).groups.map((group) => group.faces.map((face) => face.id)))
}

import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

/**
 * Wraps every box face as an occurrence. Opposite uses reverse the supporting face
 * and its outer bound first, keeping the oriented shell geometrically unchanged.
 * @returns {Uint8Array} Closed solid with mixed occurrence senses.
 */
function orientedSolid() {
    const input = new TextDecoder().decode(buildBoxFixture({ size: [5, 9, 13] }))
    const reversed = new Set()
    const uses = new Map()
    let source = input.replace(/#(\d+)=ADVANCED_FACE\('',\(#(\d+)\),#(\d+),\.T\.\);/g, (text, id, bound, plane) => {
        const inverse = uses.size % 2 === 0
        if (inverse) {
            reversed.add(bound)
        }
        const use = Number(id) + 700
        uses.set(id, use)
        const basis = inverse ? `#${id}=ADVANCED_FACE('',(#${bound}),#${plane},.F.);` : text
        return `${basis}\n#${use}=ORIENTED_FACE('',*,#${id},.${inverse ? 'F' : 'T'}.);`
    })
    assert.equal(uses.size, 6)
    source = source.replace(/#(\d+)=FACE_OUTER_BOUND\([^;]+;/g, (text, id) => (reversed.has(id) ? text.replace('.T.', '.F.') : text))
    source = source.replace(/CLOSED_SHELL\([^;]+;/g, (text) => text.replace(/#(\d+)/g, (_, id) => `#${uses.get(id)}`))
    return new TextEncoder().encode(source)
}

/**
 * Builds neighboring faceted planar regions using different polygon traversal origins.
 * @returns {Uint8Array} Open shell of nontriangular polygon loops.
 */
function facetedShell() {
    const writer = new GeneratedStepFaces()
    for (let i = 0; i < 4; i++) {
        writer.polyLoopFace(
            [
                [i, 0, 0],
                [i + 1, 0, 0],
                [i + 1, 2, 0],
                [i, 2, 0]
            ],
            [0, 1, 2, 3].map((j) => (i + j) % 4)
        )
    }
    // Adjacent polygon loops must name the same point entities on their common side.
    const source = new TextDecoder().decode(writer.bytes())
    const points = new Map()
    const vertices = new Map()
    for (const [, id, xyz] of source.matchAll(/#(\d+)=CARTESIAN_POINT\('',\(([^)]+)\)\);/g)) {
        if (!points.has(xyz)) {
            points.set(xyz, id)
        }
        vertices.set(id, points.get(xyz))
    }
    const joined = source.replace(/POLY_LOOP\([^;]+;/g, (loop) => loop.replace(/#(\d+)/g, (_, id) => '#' + vertices.get(id)))
    return new TextEncoder().encode(joined)
}

const importer = await require(referenceModulePath)({ print() {}, printErr() {} })
for (const [family, bytes] of [
    ['mixed oriented occurrences', orientedSolid()],
    ['faceted polygon loops', facetedShell()],
    [
        'annular bore and shoulders',
        buildSteppedSleeveFixture({
            sections: [
                [4, 2],
                [6, 1],
                [3, 4]
            ],
            bore: 1.75,
            phase: 0.41
        })
    ],
    ['small conical apex', buildDegenerateSharedConeFixture({ rotated: true })],
    ['periodic rails', buildSplitPeriodicBsplineBandFixture({ railSplits: [[1], [1, 3]], reverseFace: true })],
    ['inner wire with transposed axes', buildPeriodicBsplineInnerWiresFixture({ uvSwapped: true })]
]) {
    test(`shell traversal for ${family} is independent of entity numbering`, () => {
        const original = new TextDecoder().decode(bytes)
        for (const source of [original, original.replace(/#(\d+)/g, (_, id) => `#${1000000 - Number(id) * 3}`)]) {
            const reference = importer.TraceStepTopology(materializeFaceOccurrences(new TextEncoder().encode(source)), null)
            assert.equal(reference.success, true)
            assert.ok(reference.shells.length > 0)
            assert.ok(reference.shells.every((shell) => shell.faceIds.length > 1))
            assert.deepEqual(
                readSourceFaceGroups(source),
                reference.shells.map((shell) => shell.faceIds)
            )
        }
    })
}
