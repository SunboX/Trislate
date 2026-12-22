import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarAnalyticWire } from '../../../src/mesh/sampler/planar/loops/analytic-wire.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { sampleSingleLoopPlanarWire } from '../../../src/mesh/sampler/planar/loops/single-loop-planar-wire.mjs'
import { CircularBoundGeometry } from '../../../src/mesh/sampler/geometry/circular-bound-descriptors.mjs'
import { PlanarGeometry } from '../../../src/mesh/sampler/planar/geometry-utils.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { triangulatePlanarWire } from '../../../src/mesh/sampler/planar/loops/wire-replay.mjs'
import { wireArea } from '../../../src/mesh/sampler/planar/loops/wire-area.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/** Builds deliberately varied smooth polygon trims without source-derived coordinates. */
function createSplineWireFixture(edgeCount, poleCount, reverseFace = false, millimetersPerUnit = 1) {
    const points = Array.from({ length: edgeCount }, (unused, index) => {
        const angle = 0.27 + index * Math.PI * 2 / edgeCount
        return [2.3 + 6 * Math.cos(angle), -1.7 + 4 * Math.sin(angle), 0]
    })
    const edgeCurves = points.map((start, index) => {
        const end = points[(index + 1) % points.length]
        return {
            type: 'bspline',
            poles: Array.from({ length: poleCount }, (unused, poleIndex) => {
                const ratio = poleIndex / (poleCount - 1)
                return start.map((value, axis) => value + (end[axis] - value) * ratio +
                    (axis < 2 ? (value - [2.3, -1.7][axis]) * 0.04 * Math.sin(Math.PI * ratio) : 0))
            })
        }
    })
    const fixture = createPlanarWireFixture(points, [points.map((unused, index) => index)], { edgeCurves, millimetersPerUnit })
    if (reverseFace) {
        const source = new TextDecoder().decode(fixture.bytes)
            .replace(/(ADVANCED_FACE\('',\([^;]+),\.T\.\);/, '$1,.F.);')
        fixture.bytes = new TextEncoder().encode(source)
    }
    return fixture
}

/** Resolves the same source face and default occurrence budget used by a public one-face import. */
function resolveFixtureFace(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation)
    let face = faces[0]
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const settings = buildMeshingSettings(faces, null, semantic.units.length)
    // Face repair reverses a negatively oriented outer wire before meshing a forward face.
    // Check the triangulation after applying this orientation change.
    const wire = PlanarAnalyticWire.samplePlanarAnalyticWire(face, surface, settings)
    if (wire && wireArea({ ...wire, face }) < 0) {
        face = { ...face, bounds: [{ ...face.bounds[0], sameSense: face.bounds[0].sameSense === false }] }
    }
    return { face, surface, settings }
}

test('planar spline wires retain reference curves and connectivity without representation-count selectors', async () => {
    const reference = await referencePromise
    for (const [edgeCount, poleCount, reversed, scale = 1] of [
        [3, 3, false],
        [4, 4, true],
        [7, 6, false],
        [9, 4, true],
        [4, 4, false, 25.4]
    ]) {
        const { bytes } = createSplineWireFixture(edgeCount, poleCount, reversed, scale)
        const { face, surface, settings } = resolveFixtureFace(bytes)
        const expected = reference.ReadStepFile(bytes, null)
        assert.equal(expected.success, true)
        for (const knownOwners of [true, false]) {
            const context = knownOwners ? settings : { ...settings, edgeOwnerSamplingInputs: new Map() }
            const wire = sampleSingleLoopPlanarWire(face, surface, context)
            assert.ok(wire.samples.length >= 3, `Missing supported ${edgeCount}-edge planar spline wire`)
            const triangulation = triangulatePlanarWire(face, surface, null, settings, wire)
            const normal = CircularBoundGeometry.orientedSurfaceNormal(surface, face.sameSense)
            const actual = PlanarGeometry.orientSampleWinding({
                ...triangulation,
                positions: triangulation.positions.map((position) => position.map((coordinate) => coordinate * scale)),
                normals: triangulation.positions.map(() => normal)
            }, normal)
            assert.ok(actual.indices.length > 0, `Missing triangulation ${edgeCount}/${poleCount}/${reversed}/${knownOwners}`)
            assertReferenceRenderedFace(actual, extractPublicFace(expected.meshes[0], 0))
        }
    }
})

test('varied spline wire orientations preserve the complete reference public graph', async () => {
    const reference = await referencePromise
    for (const [edgeCount, poleCount, reversed] of [[3, 3, false], [4, 4, true], [7, 6, false], [9, 4, true]]) {
        const { bytes } = createSplineWireFixture(edgeCount, poleCount, reversed)
        const expected = reference.ReadStepFile(bytes, null)
        const actual = await ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(actual, expected)
        assert.equal(comparison.equal, true, `${edgeCount}/${poleCount}/${reversed}: ${JSON.stringify(comparison)}`)
    }
})

test('planar spline holes preserve reference connectivity across relative wire orientations', async () => {
    const reference = await referencePromise
    const points = [[-5, -4, 0], [8, -4, 0], [8, 7, 0], [-5, 7, 0], [-2, -1, 0], [1, -1, 0], [1, 3, 0], [-2, 3, 0]]
    for (const loops of [
        [[0, 1, 2, 3], [4, 7, 6, 5]],
        [[4, 5, 6, 7], [0, 3, 2, 1]],
        [[0, 3, 2, 1], [4, 7, 6, 5]]
    ]) {
        const edgeCurves = {}
        for (const loop of loops) {
            for (let index = 0; index < loop.length; index += 1) {
                const from = loop[index]
                const start = points[from]
                const end = points[loop[(index + 1) % loop.length]]
                edgeCurves[from] = { type: 'bspline', poles: [start, start.map((value, axis) => value * 0.6 + end[axis] * 0.4), end] }
            }
        }
        const { bytes } = createPlanarWireFixture(points, loops, { edgeCurves })
        const comparison = compareReferenceResults(await ReadStepFile(bytes, null), reference.ReadStepFile(bytes, null))
        assert.equal(comparison.equal, true, `${JSON.stringify(loops)}: ${JSON.stringify(comparison)}`)
    }
})
