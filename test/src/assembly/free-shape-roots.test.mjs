import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/** Builds varied, code-owned planar surfaces with a damaged product metadata chain. */
function damagedProductSource(points, damage, options) {
    const { bytes } = createPlanarWireFixture(points, [points.map((_, index) => index)], options)
    return new TextDecoder().decode(bytes).replace(damage[0], damage[1])
}

for (const [label, damage] of [
    ['definition', ["PRODUCT_DEFINITION('','',", "PRODUCT_DEFINITION('','','',"]],
    ['definition shape', ["PRODUCT_DEFINITION_SHAPE('','',", "PRODUCT_DEFINITION_SHAPE('','','',"]]
]) {
    test(`transfers SDR geometry with damaged ${label} metadata and preserves reference geometry`, async () => {
        const referenceBuild = await referencePromise
        for (const [points, options] of [
            [
                [
                    [2, 3, 0],
                    [6, 3, 0],
                    [6, 5, 0],
                    [2, 5, 0]
                ],
                {}
            ],
            [
                [
                    [-7, -3, 0],
                    [2, -3, 0],
                    [0, 4, 0]
                ],
                {}
            ],
            [
                [
                    [2, 3, 0],
                    [6, 3, 0],
                    [6, 5, 0],
                    [2, 5, 0]
                ],
                { millimetersPerUnit: 25.4, lengthUnitName: 'inch' }
            ]
        ]) {
            const source = damagedProductSource(points, damage, options)
            const result = await ReadStepFile(source)
            const reference = referenceBuild.ReadStepFile(new TextEncoder().encode(source), null)
            assert.equal(reference.success, true)
            assert.equal(result.success, true)
            assert.equal(result.meshes.length, reference.meshes.length)
            for (let index = 0; index < result.meshes.length; index += 1) {
                // Includes positions, normals, oriented connectivity and unused nodes.
                const comparison = compareReferenceMesh(result.meshes[index], reference.meshes[index], { strictRender: true })
                assert.equal(comparison.connectivity.status, 'equal', JSON.stringify(comparison))
                assert.equal(comparison.triangleOrder.equal, true)
                assert.equal(comparison.exactAttributesEqual, true)
                assert.equal(comparison.retainedNodes.sourceUnused, comparison.retainedNodes.referenceUnused)
            }
        }
    })
}

test('keeps one free product root and preserves each assigned SDR occurrence', async () => {
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [8, 0, 0],
            [0, 3, 0]
        ],
        [[0, 1, 2]]
    )
    const source = new TextDecoder().decode(bytes)
    const duplicateSdr = source.replace(
        /(#\d+=SHAPE_DEFINITION_REPRESENTATION\([^;]+;)/,
        (record) => `${record}\n${record.replace(/^#\d+=/, '#10000=')}`
    )
    const duplicatedBytes = new TextEncoder().encode(duplicateSdr)
    const expectedDuplicates = (await referencePromise).ReadStepFile(duplicatedBytes, null)
    assert.equal(expectedDuplicates.root.children.length, 1)
    assert.equal(expectedDuplicates.root.children[0].children.length, 2)
    assert.deepEqual(await ReadStepFile(duplicatedBytes), expectedDuplicates)
    const noSdr = new TextEncoder().encode(source.replace(/^#\d+=SHAPE_DEFINITION_REPRESENTATION[^\n]+\n/gm, ''))
    const expected = (await referencePromise).ReadStepFile(noSdr, null)
    assert.deepEqual(expected, { success: false })
    assert.deepEqual(await ReadStepFile(noSdr), expected)
})
