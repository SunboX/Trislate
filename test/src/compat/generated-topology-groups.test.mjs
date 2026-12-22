import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { FaceComparison } from './surface-mesh-comparison.mjs'
import { resolveFirstPlacedSharedEdgePointOverrides } from '../../../src/mesh/settings/placed-shared-edge-settings.mjs'

test('topology groups solid, shell, and standalone faces separately', async () => {
    const document = createSyntheticBucketDocument()
    const representation = document.entities.get(13)

    const topology = PlanarTopology.build(document, representation)

    assert.equal(topology.faces.length, 3)
    assert.equal(topology.groups.length, 3)
    assert.deepStrictEqual(
        topology.groups.map((group) => group.kind),
        ['solid', 'shell', 'standalone-face']
    )
    assert.deepStrictEqual(
        topology.groups.map((group) => group.faces.map((face) => face.id)),
        [[1], [2], [3]]
    )
})

test('topology prefers shell membership over standalone-face order', async () => {
    const document = createSyntheticOverlapBucketDocument()
    const representation = document.entities.get(23)

    const topology = PlanarTopology.build(document, representation)

    assert.equal(topology.faces.length, 3)
    assert.equal(topology.groups.length, 3)
    assert.deepStrictEqual(
        topology.groups.map((group) => group.kind),
        ['solid', 'shell', 'standalone-face']
    )
    assert.deepStrictEqual(
        topology.groups.map((group) => group.faces.map((face) => face.id)),
        [[1], [2], [3]]
    )
})

test('FaceComparison compares compact face parity summaries', () => {
    const face = {
        triangles: 2,
        vertices: 4,
        area: 10,
        centroid: [1, 2, 3],
        normal: [0, 0, 1],
        normalMagnitude: 10,
        boundaryKey: '0,0,0|1,0,0'
    }

    assert.deepEqual(FaceComparison.compareFaceParity([face], [{ ...face }]), {
        comparedFaceCount: 1,
        unpairedFaceCount: 0,
        geometryMismatchCount: 0,
        boundaryMismatchCount: 0,
        spanMismatchCount: 0,
        allMatch: true
    })
})

test('FaceComparison skips unstable face-normal comparisons', () => {
    assert.equal(
        FaceComparison.shouldCompareFaceGeometryNormals(
            { area: 10, normalMagnitude: 1e-14 },
            { area: 10, normalMagnitude: 10 }
        ),
        false
    )
})

test('a shape without shared polygons preserves its empty owner map', () => {
    const original = new Map()
    const matrix = [
        [1, 0, 0, 4],
        [0, 1, 0, 2],
        [0, 0, 1, 3],
        [0, 0, 0, 1]
    ]
    const actual = resolveFirstPlacedSharedEdgePointOverrides(
        { groups: [] },
        { edgePointOverrides: original },
        matrix,
        matrix,
        new WeakMap()
    )
    assert.equal(actual, original)
})

/**
 * Builds a synthetic linked STEP document with one solid, one free shell, and one standalone face.
 *
 * @returns {{entities: Map<number, object>}} Minimal linked STEP document.
 */
function createSyntheticBucketDocument() {
    const entities = new Map()

    const solidFace = createSyntheticFace(1)
    const shellFace = createSyntheticFace(2)
    const standaloneFace = createSyntheticFace(3)

    const solidShell = {
        id: 10,
        name: 'CLOSED_SHELL',
        linkedArgs: [null, [solidFace]]
    }
    const solidItem = {
        id: 11,
        name: 'MANIFOLD_SOLID_BREP',
        linkedArgs: [null, solidShell]
    }
    const freeShell = {
        id: 12,
        name: 'OPEN_SHELL',
        linkedArgs: [null, [shellFace]]
    }
    const standaloneFaceItem = standaloneFace
    const representation = {
        id: 13,
        name: 'ADVANCED_BREP_SHAPE_REPRESENTATION',
        linkedArgs: [null, [solidItem, freeShell, standaloneFaceItem]]
    }

    for (const entity of [solidFace, shellFace, standaloneFace, solidShell, solidItem, freeShell, standaloneFaceItem, representation]) {
        entities.set(entity.id, entity)
    }

    return {
        entities
    }
}

/**
 * Builds a synthetic linked STEP document where one face is reachable both directly and via a shell.
 *
 * @returns {{entities: Map<number, object>}} Minimal linked STEP document.
 */
function createSyntheticOverlapBucketDocument() {
    const entities = new Map()

    const solidFace = createSyntheticFace(1)
    const shellFace = createSyntheticFace(2)
    const standaloneFace = createSyntheticFace(3)

    const solidShell = {
        id: 20,
        name: 'CLOSED_SHELL',
        linkedArgs: [null, [solidFace]]
    }
    const solidItem = {
        id: 21,
        name: 'MANIFOLD_SOLID_BREP',
        linkedArgs: [null, solidShell]
    }
    const freeShell = {
        id: 22,
        name: 'OPEN_SHELL',
        linkedArgs: [null, [shellFace]]
    }
    const representation = {
        id: 23,
        name: 'ADVANCED_BREP_SHAPE_REPRESENTATION',
        linkedArgs: [null, [solidItem, shellFace, freeShell, standaloneFace]]
    }

    for (const entity of [solidFace, shellFace, standaloneFace, solidShell, solidItem, freeShell, representation]) {
        entities.set(entity.id, entity)
    }

    return {
        entities
    }
}

/**
 * Builds a synthetic supported face entity for topology grouping tests.
 *
 * @param {number} id Stable entity id.
 * @returns {object} Synthetic face entity.
 */
function createSyntheticFace(id) {
    const { bytes, faceId } = createPlanarWireFixture(
        [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        [[0, 1, 2]]
    )
    // Keep the group assertions' face labels and give each triangle's supporting entities unique labels.
    const source = new TextDecoder().decode(bytes).replace(/#(\d+)/g, (_, label) => {
        return Number(label) === faceId ? `#${id}` : `#${label}00${id}`
    })
    return StepEntityLinker.link(parseStep(source)).entities.get(id)
}
