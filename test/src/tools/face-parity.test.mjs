import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildFaceParityInput, compareFaceParity, compareTransferredResults } from '../../../tools/lib/face-parity.mjs'

/**
 * Builds a minimal public mesh with high vertex indices.
 *
 * @returns {object} Public import result.
 */
function buildHighIndexSquareResult() {
    const positions = new Float64Array((70003 + 1) * 3)
    setPosition(positions, 1, 0, 0, 0)
    setPosition(positions, 70000, 1.2345674, 0, 0)
    setPosition(positions, 70001, 1.2345674, 1.0000004, 0)
    setPosition(positions, 70002, -1.2345675, 1.0000004, -0.0000004)

    return {
        meshes: [
            {
                attributes: {
                    position: {
                        array: positions
                    }
                },
                index: {
                    array: [1, 70000, 70001, 1, 70001, 70002]
                },
                brep_faces: [
                    {
                        first: 0,
                        last: 1
                    }
                ]
            }
        ]
    }
}

/**
 * Writes one vertex position into a flat position array.
 *
 * @param {Float64Array} positions Flat position buffer.
 * @param {number} vertexIndex Vertex index.
 * @param {number} x X coordinate.
 * @param {number} y Y coordinate.
 * @param {number} z Z coordinate.
 * @returns {void}
 */
function setPosition(positions, vertexIndex, x, y, z) {
    const offset = vertexIndex * 3
    positions[offset] = x
    positions[offset + 1] = y
    positions[offset + 2] = z
}

test('buildFaceParityInput summarizes high-index face spans without changing boundary output', () => {
    const [faceSummary] = buildFaceParityInput(buildHighIndexSquareResult())

    assert.equal(faceSummary.triangles, 2)
    assert.equal(faceSummary.vertices, 4)
    assert.equal(faceSummary.boundaryKey, '-1.234568,1,0|0,0,0|1.234567,0,0|1.234567,1,0')
    assert.equal(Math.abs(faceSummary.normal[0]) < 1e-6, true)
    assert.equal(Math.abs(faceSummary.normal[1]) < 1e-6, true)
    assert.equal(Math.abs(faceSummary.normal[2] - 1) < 1e-6, true)
    assert.equal(faceSummary.normalMagnitude > 0, true)
})

test('compareFaceParity treats matching optimized summaries as equal', () => {
    const summaries = buildFaceParityInput(buildHighIndexSquareResult())

    assert.deepEqual(compareFaceParity(summaries, summaries), {
        comparedFaceCount: 1,
        unpairedFaceCount: 0,
        geometryMismatchCount: 0,
        boundaryMismatchCount: 0,
        spanMismatchCount: 0,
        allMatch: true
    })
})

/** Generates a quad in actual worker view types with backing bytes outside the position subarray. */
function transferredQuad() {
    const backing = new Float64Array([14, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 25])
    return {
        success: true,
        root: { name: 'assembly', children: [{ name: 'part', meshes: [0], children: [] }] },
        meshes: [
            {
                name: 'surface',
                attributes: {
                    position: { array: backing.subarray(1, 13) },
                    normal: { array: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]) }
                },
                index: { array: new Uint32Array([0, 1, 2, 0, 2, 3]) },
                brep_faces: [{ first: 0, last: 1, color: null }]
            }
        ]
    }
}

test('equal worker results retain their independent precise buffers and compare the two view ranges', () => {
    const source = transferredQuad()
    const reference = structuredClone(source)
    new Float64Array(reference.meshes[0].attributes.position.array.buffer)[0] = -95
    const { firstDifference, faceParity } = compareTransferredResults(source, reference)
    assert.equal(firstDifference, null)
    assert.equal(faceParity.comparedFaceCount, 1)
    assert.equal(faceParity.allMatch, true)
    assert.equal(source.meshes[0].attributes.position.array.byteOffset, 8)
    assert.notEqual(source.meshes[0].attributes.position.array.buffer, reference.meshes[0].attributes.position.array.buffer)
})

test('exact worker comparison locates tiny coordinate, normal, index order and metadata changes missed by face tolerances', () => {
    const original = transferredQuad()
    for (const [change, path] of [
        [
            (r) => {
                r.meshes[0].attributes.position.array[3] = 1 + Number.EPSILON
            },
            '$.meshes[0].attributes.position.array[3]'
        ],
        [
            (r) => {
                r.meshes[0].attributes.normal.array[0] = -0
            },
            '$.meshes[0].attributes.normal.array[0]'
        ],
        [
            (r) => {
                r.meshes[0].index.array.set([1, 2, 0])
            },
            '$.meshes[0].index.array[0]'
        ],
        [
            (r) => {
                r.root.children[0].name = 'edited'
            },
            '$.root.children[0].name'
        ],
        [
            (r) => {
                r.meshes[0].brep_faces[0].color = [0.5, 0.75, 1]
            },
            '$.meshes[0].brep_faces[0].color'
        ]
    ]) {
        const edited = structuredClone(original)
        change(edited)
        for (const [a, b] of [
            [original, edited],
            [edited, original]
        ]) {
            const result = compareTransferredResults(a, b)
            assert.equal(result.firstDifference, path)
            assert.equal(result.faceParity.allMatch, true)
        }
    }
})

test('unequal meshes still report tolerance-based geometric differences alongside their exact field', () => {
    const source = transferredQuad()
    const reference = transferredQuad()
    reference.meshes[0].attributes.position.array[0] = 0.5
    const result = compareTransferredResults(source, reference)
    assert.equal(result.firstDifference, '$.meshes[0].attributes.position.array[0]')
    assert.equal(result.faceParity.geometryMismatchCount, 1)
    assert.equal(result.faceParity.boundaryMismatchCount, 1)
    assert.equal(result.faceParity.comparedFaceCount, 1)
})

test('plain metadata preserves slot presence, ordered fields, numeric signs and geometry view types', () => {
    const source = transferredQuad()
    source.metadata = { slots: new Array(1), number: 0 }
    for (const change of [
        (r) => {
            r.metadata.slots[0] = undefined
        },
        (r) => {
            r.metadata.number = -0
        },
        (r) => {
            r.metadata = { number: 0, slots: new Array(1) }
        },
        (r) => {
            r.metadata.missing = undefined
        },
        (r) => {
            r.meshes[0].index.array = Int32Array.from(r.meshes[0].index.array)
        }
    ]) {
        const edited = structuredClone(source)
        change(edited)
        assert.notEqual(compareTransferredResults(source, edited).firstDifference, null)
        assert.notEqual(compareTransferredResults(edited, source).firstDifference, null)
    }
})
