import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Displaces a shared topological vertex without changing the underlying curves. */
function displaceSharedVertex(bytes, gap) {
    let source = new TextDecoder().decode(bytes)
    const vertex = source.match(/VERTEX_POINT\('',#(\d+)\)/)
    assert.ok(vertex)
    const point = new RegExp(`#${vertex[1]}=CARTESIAN_POINT\\('',\\(([^,]+),([^,]+),([^\\)]+)\\)\\);`)
    assert.match(source, point)
    source = source.replace(point, (_match, x, y, z) => `#${vertex[1]}=CARTESIAN_POINT('',(${Number(x) + gap},${y},${z}));`)
    return new TextEncoder().encode(source)
}

test('shared circular edges propagate reference vertex tolerances to adjacent cylinder faces', async () => {
    for (const radius of [0.3, 2.7]) {
        for (const firstAngle of [0, 0.4]) {
            for (const splitArc of [false, true]) {
                for (const gap of [0, 0.02]) {
                    for (const linearUnit of ['millimeter', 'inch']) {
                        const bytes = displaceSharedVertex(buildSharedSphereCylinderFixture({ radius, firstAngle, splitArc }), gap)
                        const params = {
                            linearDeflectionType: 'absolute_value',
                            linearDeflection: 0.01,
                            angularDeflection: 0.5,
                            linearUnit
                        }
                        const expected = reference.ReadStepFile(bytes, params)
                        const actual = await ReadStepFile(bytes, params)
                        assert.equal(expected.success, true)
                        assert.deepStrictEqual(actual, expected, JSON.stringify({ radius, firstAngle, splitArc, gap, linearUnit }))
                    }
                }
            }
        }
    }
})
