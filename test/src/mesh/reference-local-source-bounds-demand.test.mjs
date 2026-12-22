import { OccurrenceMeshingSettings } from '../../../src/mesh/settings/occurrence-settings.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * The reference natural sphere has a singular vertex loop. The source-coordinate
 * support walk also reads its explicit point, while the working surface bounds
 * come directly from sphere bounds calculation.
 * @param {number} radius Sphere radius in source coordinates.
 * @param {Function} readVertex Supplies the source singularity when computing the shape bounds.
 * @returns {object} Topological sphere face.
 */
function sphereFace(radius, readVertex) {
    const origin = { name: 'CARTESIAN_POINT', linkedArgs: ['', [0, 0, 0]] }
    const axis = { name: 'AXIS2_PLACEMENT_3D', linkedArgs: ['', origin, null, null] }
    return {
        surface: { entity: { name: 'SPHERICAL_SURFACE', linkedArgs: ['', axis, radius] } },
        bounds: [{
            loopType: 'vertex',
            edges: [],
            /** Exposes the source-coordinate support walk. */
            get vertex() {
                return readVertex()
            }
        }]
    }
}

test('a transferred finite shape uses local working bounds before touching source-only geometry', () => {
    let sourceReads = 0
    const radius = 1.375
    const face = sphereFace(radius, () => {
        sourceReads++
        return [0, 0, radius]
    })
    const faces = [face]
    const scale = 1 / 25.4
    const options = { pcurveBoundingFaces: faces, workingLengthScale: scale, deferPlacedSourceBounds: true }
    const parts = new Map()
    const shape = OccurrenceMeshingSettings.withFaceGapCache(() => OccurrenceMeshingSettings.buildDocumentMeshingScope(new Map([[1, { faces }], [2, { faces: [] }]]), [], options, parts))
    const doc = OccurrenceMeshingSettings.resolveDocumentFaceBounds(faces, parts, options, shape.localWorkingBox, true)
    assert.equal(OccurrenceMeshingSettings.meshingScopeFallbackBox(shape), null)
    assert.deepStrictEqual(shape.storedWorkingBox, { min: Array(3).fill(-radius * scale), max: Array(3).fill(radius * scale) })
    assert.deepStrictEqual(doc.workingBox, shape.storedWorkingBox)
    assert.equal(doc.gap, 1e-7)
    assert.equal(sourceReads, 0)

    const source = doc.box
    assert.deepStrictEqual(source, { min: Array(3).fill(-radius), max: Array(3).fill(radius) })
    assert.strictEqual(doc.box, source)
    assert.deepStrictEqual(shape.box, source)
    assert.equal(sourceReads, 1)
})

test('the diagnostic source union preserves signed zeros, void parts and independent arrays', () => {
    let reads = 0
    const first = { min: [-0, 0, -1e100], max: [-0, 0, 1e100] }
    const second = { min: [0, -0, 3], max: [0, -0, 7] }
    const parts = new Map([first, { min: Array(3).fill(Infinity), max: Array(3).fill(-Infinity) }, second].map((box, index) => [
        index,
        {
            /** Counts reads of each independent unplaced representation. */
            get box() {
                reads++
                Object.defineProperty(this, 'box', { value: box, writable: true })
                return box
            }
        }
    ]))
    const working = { min: [-1e100, -1, -1e100], max: [1e100, 1, 1e100] }
    const result = OccurrenceMeshingSettings.resolveDocumentFaceBounds([], parts, {}, working, true)
    assert.equal(reads, 0)
    assert.deepStrictEqual(result.box, { min: [-0, -0, -1e100], max: [0, 0, 1e100] })
    assert.equal(reads, parts.size)
    result.box.min[0] = -2
    assert.ok(Object.is(first.min[0], -0))
    assert.ok(Object.is(second.min[0], 0))
    assert.equal(reads, parts.size)
})
