import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStep } from '../../../src/step/parser.mjs'
import { sampleGeometricSetSurfaceFace } from '../../../src/mesh/sampler/geometric-sets/surface-faces.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { buildNaturalBsplineSurfaceFixture as buildSyntheticSurfaceStep } from '../helpers/natural-bspline-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
let importerPromise

/**
 * Shares one external reference reader across the geometry comparisons.
 * @returns {Promise<{ReadStepFile: (data: Uint8Array, options: object|null) => object}>} Initialized STEP reader.
 */
function referenceImporter() {
    importerPromise ??= require(REFERENCE_MODULE)()
    return importerPromise
}

/** Returns one reference face with its local vertex pool. */
function computedFace(mesh, index) {
    const face = mesh.brep_faces[index]
    const indices = mesh.index.array.slice(face.first * 3, (face.last + 1) * 3)
    const nodes = [...new Set(indices)]
    const remap = new Map(nodes.map((node, offset) => [node, offset]))
    return {
        positions: nodes.map((node) => mesh.attributes.position.array.slice(node * 3, node * 3 + 3)),
        normals: nodes.map((node) => mesh.attributes.normal.array.slice(node * 3, node * 3 + 3)),
        indices: indices.map((node) => remap.get(node))
    }
}

/** Indexes neighboring reference float32 positions for complete, scalable geometric comparisons. */
function indexReferencePositions(positions, tolerance) {
    const bins = new Map()
    positions.forEach((point, index) => {
        const key = point.map((value) => Math.floor(value / tolerance)).join(',')
        const bin = bins.get(key) ?? []
        bin.push(index)
        bins.set(key, bin)
    })
    /** Finds all reference vertices in the tolerance-sized neighboring spatial bins. */
    return (point) => {
        const cell = point.map((value) => Math.floor(value / tolerance))
        const matches = []
        for (let x = -1; x <= 1; x += 1) {
            for (let y = -1; y <= 1; y += 1) {
                for (let z = -1; z <= 1; z += 1) {
                    for (const index of bins.get([cell[0] + x, cell[1] + y, cell[2] + z].join(',')) ?? []) {
                        const distance = Math.hypot(...point.map((value, axis) => value - positions[index][axis]))
                        if (distance < tolerance) {
                            matches.push({ index, distance })
                        }
                    }
                }
            }
        }
        return matches
    }
}

/** Compares complete geometric triangle connectivity after tolerant reference float32 vertex matching. */
function assertSameGeometry(sample, expected, scale = 1) {
    sample = computedFace(MeshGroupWriter.write([{ face: { sameSense: true }, sample }], {
        name: 'surface', color: null, positionScale: scale,
        matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]
    }), 0)
    assert.equal(sample.positions.length, expected.positions.length, 'reference vertex count')
    assert.equal(sample.indices.length, expected.indices.length, 'reference triangle count')
    const findReferencePositions = indexReferencePositions(expected.positions, 1e-5)
    const referenceCanonical = expected.positions.map((point) => Math.min(...findReferencePositions(point).map(({ index }) => index)))
    const remap = sample.positions.map((point, index) => {
        const matches = findReferencePositions(point).sort((a, b) => a.distance - b.distance || a.index - b.index)
        assert.ok(matches.length > 0, `Reference vertex at ${point}`)
        assert.ok(matches.some(({ index: node }) =>
            Math.hypot(...expected.normals[node].map((value, axis) => value - sample.normals[index][axis])) < 1e-5),
            `Reference normal at ${point}: JS ${sample.normals[index]}, reference ${expected.normals[matches[0].index]}`)
        return referenceCanonical[matches[0].index]
    })
    // Distinct natural-edge UVs can coincide on a folded surface. Compare their complete
    // geometric triangle multiset while retaining the independent reference vertex-count check.
    assert.equal(new Set(remap).size, new Set(referenceCanonical).size, 'reference geometric vertex coverage')
    /** Serializes triangle vertex sets independently of allocation and cyclic index order. */
    const triangleKeys = (indices, mapping = null) => {
        const keys = []
        for (let index = 0; index < indices.length; index += 3) {
            keys.push(indices.slice(index, index + 3).map((node) => mapping ? mapping[node] : node).sort((a, b) => a - b).join(','))
        }
        return keys.sort()
    }
    assert.deepEqual(triangleKeys(sample.indices, remap), triangleKeys(expected.indices, referenceCanonical))
}

test('matches reference standalone surface geometry after transformation, scaling and tolerance changes', async () => {
    const importer = await referenceImporter()
    for (const [scale, moved, deflection] of [[1, false, 0.03], [3.7, true, 0.03], [1, false, 0.008]]) {
        const bytes = buildSyntheticSurfaceStep(scale, moved)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const { faces, settings } = getRootFaces(linked, SemanticDocumentBuilder.build(linked))
        assert.equal(faces.length, 1)
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: deflection * scale, angularDeflection: 0.5 }
        const reference = importer.ReadStepFile(bytes, params)
        assert.equal(reference.success, true)
        const sample = sampleGeometricSetSurfaceFace(faces[0], AnalyticGeometry.describeSurface(faces[0].surface.entity), {
            ...settings, linearDeflection: params.linearDeflection, minimumCurveLength: params.linearDeflection * 0.1, angularDeflection: 0.5
        })
        assertSameGeometry(sample, computedFace(reference.meshes[0], 0))
    }
})
