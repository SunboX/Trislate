import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Builds a circular trim with an independently displaced topological vertex. */
function buildFixture({ phase, sameSense, curveSense, gap, singleEdge, placement }) {
    const bytes = buildClosedSphericalCircleFixture({ phase, sameSense, singleEdge, ...placement })
    let source = new TextDecoder().decode(bytes)
    const point = /#20=CARTESIAN_POINT\('',\(([^,]+),([^,]+),([^\)]+)\)\);/
    assert.match(source, point)
    source = source.replace(point, (_match, x, y, z) =>
        `#20=CARTESIAN_POINT('',(${Number(x) + gap},${y},${z}));`
    )
    if (!curveSense) {
        source = source.replace(/(#(?:8|18)=EDGE_CURVE\('[^']*',#[0-9]+,#[0-9]+,#[0-9]+,)\.T\./g, '$1.F.')
    }
    return new TextEncoder().encode(source)
}

test('circular edge endpoint deflection matches reference before and after periodic seam splits', async () => {
    for (const phase of [0.23, 1.11]) {
        for (const sameSense of [true, false]) {
            for (const curveSense of [true, false]) {
                for (const singleEdge of [true, false]) {
                    for (const gap of [0, 0.05]) {
                        for (const linearUnit of ['millimeter', 'inch']) {
                            const placement = singleEdge
                                ? { translation: [3, -2, 5], permutation: [1, 2, 0] }
                                : { translation: [0, 0, 0] }
                            const bytes = buildFixture({ phase, sameSense, curveSense, gap, singleEdge, placement })
                            const params = {
                                linearDeflectionType: 'absolute_value',
                                linearDeflection: 0.01,
                                angularDeflection: 0.5,
                                linearUnit
                            }
                            const expected = reference.ReadStepFile(bytes, params)
                            const actual = await ReadStepFile(bytes, params)
                            assert.equal(expected.success, true)
                            assert.deepStrictEqual(actual, expected, JSON.stringify({ phase, sameSense, curveSense, singleEdge, gap, linearUnit }))
                        }
                    }
                }
            }
        }
    }
})
