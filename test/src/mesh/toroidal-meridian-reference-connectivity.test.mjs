import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Verifies retained nodes, normals and oriented connectivity of independent meridian wires. */
test('toroidal stored wires and separate meridians retain reference allocation across units and angles', async () => {
    const bytes = buildSplitMeridianTorusFixture({ rotated: true, firstMeridianPhase: 0.73, secondMeridianClosed: true })
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        for (const angularDeflection of [0.5, 0.37]) {
            const parameters = { linearUnit, angularDeflection }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            const parity = compareReferenceResults(actual, expected)
            assert.equal(
                parity.equal,
                true,
                JSON.stringify({
                    parameters,
                    meshes: parity.meshes
                        ?.filter((mesh) => !mesh.equal)
                        .map((mesh) => ({
                            index: mesh.meshIndex,
                            nodes: mesh.retainedNodes,
                            triangles: mesh.triangles,
                            connectivity: mesh.positionConnectivity?.status,
                            unmatched: mesh.unmatchedSourceNodes?.count
                        }))
                })
            )
        }
    }
})
