import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { samplePlanarBoundWire } from '../helpers/planar-wire-samples.mjs'
import { createRequire } from 'node:module'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildSegmentedRing, resolvePlate } from '../helpers/planar-plate-fixtures.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Compares a complete one-face surface including the oriented triangle graph and normals.
 * @param {Uint8Array|string} input Generated geometry.
 * @returns {Promise<{positions: number[][],indices:number[]}>} Imported face.
 */
async function compareSurface(input) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
    const reference = await referencePromise
    const expected = extractPublicFace(reference.ReadStepFile(bytes, null).meshes[0], 0)
    const actual = extractPublicFace((await ReadStepFile(bytes, null)).meshes[0], 0)
    assertReferenceRenderedFace(actual, expected, { strictRender: true })
    return actual
}

test('keeps short planar arcs and compact cone cells on their reference frontier graph', async () => {
    const bytes = buildSegmentedRing(30, 0.07)
    const { linked, semantic } = resolvePlate(bytes)
    const {
        faces: [face],
        settings
    } = getRootFaces(linked, semantic)
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const outerBound = face.bounds.find((bound) => bound.edges.length === 30)
    assert.ok(outerBound.edges.every((edge) => edge.curveType === 'CIRCLE'))
    assert.equal(samplePlanarBoundWire(face, outerBound, surface, settings).length, 90)
    await compareSurface(bytes)
    const cone = await compareSurface(buildLineRevolutionTrimFixture({ directCone: true, taper: 0.05, height: 0.25 }))
    assert.equal(cone.indices.length / 3, 50)
    const revolution = await compareSurface(buildLineRevolutionTrimFixture({ splitRail: true }))
    assert.equal(revolution.positions.length, 144)
    assert.equal(revolution.indices.length / 3, 245)
})

test('keeps a shallow canonical cone patch boundary-only when the reference V split count is zero', async () => {
    const actual = await compareSurface(buildLineRevolutionTrimFixture({ taper: 0.01, angle: 0.45, height: 0.2 }))
    assert.equal(actual.positions.length, 34)
    assert.equal(actual.indices.length / 3, 32)
    assert.ok(actual.positions.every(([, , z]) => Math.abs(z - 3.7) < 1e-8 || Math.abs(z - 3.9) < 1e-8))
})
