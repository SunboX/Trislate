import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PeriodicCircleSeam } from '../../../src/mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/** Builds a circular sector with independently subdivided radial connectors. */
function createSectorFixture(sweep, lineSegments, reverseCurve) {
    const radius = 4
    const end = [radius * Math.cos(sweep), radius * Math.sin(sweep), 0]
    const points = [[radius, 0, 0], end]
    for (let index = 1; index < lineSegments; index += 1) {
        const ratio = index / lineSegments
        points.push(ratio <= 0.5 ? end.map((coordinate) => coordinate * (1 - ratio * 2)) : [radius * (ratio * 2 - 1), 0, 0])
    }
    const circle = { type: 'circle', center: [0, 0, 0], radius }
    const fixture = createPlanarWireFixture(points, [points.map((unused, index) => index)], { edgeCurves: { 0: circle } })
    if (reverseCurve) {
        const source = new TextDecoder().decode(fixture.bytes)
            .replace(/(EDGE_CURVE\('',#[0-9]+,#[0-9]+,#[0-9]+),\.T\.\);/, '$1,.F.);')
        fixture.bytes = new TextEncoder().encode(source)
    }
    return fixture
}

/** Resolves one imported circle and removes transfer metadata to exercise the fallback directly. */
function resolveFallbackEdge(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation)
    const face = faces[0]
    const edge = { ...face.bounds[0].edges.find((candidate) => candidate.curveType === 'CIRCLE') }
    delete edge.transferredParameterRange
    return { edge, surface: AnalyticGeometry.describeSurface(face.surface.entity), face }
}

test('nonretained circle fallbacks match reference edge positions independently of connector subdivision and angular buckets', async () => {
    const reference = await referencePromise
    for (const [sweep, lineSegments, reverseCurve] of [
        [Math.PI / 2, 2, false],
        [Math.PI / 2, 6, false],
        [2.02, 5, false],
        [1.425, 8, false],
        [0.63, 4, true],
        [3.91, 2, true]
    ]) {
        const { bytes } = createSectorFixture(sweep, lineSegments, reverseCurve)
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.06, angularDeflection: 1.5 }
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        const { edge, surface, face } = resolveFallbackEdge(bytes)
        const settings = { linearDeflection: 0.06, angularDeflection: 1.5, minimumCurveLength: 0.006, averageBoundingBoxSize: 4 }
        const circle = AnalyticGeometry.describeCurve(edge.curve)
        const referencePoints = extractPublicFace(expected.meshes[0], 0).positions
            .filter((point) => Math.abs(Math.hypot(point[0], point[1]) - circle.radius) < 1e-9)
        // The 3D circular polygon is shared before these analytic owners perform
        // their linear rim/equator pcurve checks; no host-topology sampling quota applies.
        for (const type of ['plane', 'cylinder', 'cone', 'sphere']) {
            const ownerSurface = { ...surface, type, radius: circle.radius, semiAngle: 0.4 }
            const samples = RuledEdgeSampling.sampleEdgePoints(edge, ownerSurface, settings, false, false, false, face.bounds[0].edges.length, lineSegments)
            assert.equal(samples.length, referencePoints.length, `reference circle retention ${type}/${sweep}/${lineSegments}/${reverseCurve}`)
            const matched = samples.map((point) => referencePoints.findIndex((candidate) =>
                Math.hypot(...point.map((coordinate, axis) => coordinate - candidate[axis])) < 1e-9))
            assert.ok(matched.every((index) => index >= 0), 'Every fallback position must belong to the reference edge polygon')
            assert.equal(new Set(matched).size, referencePoints.length, 'Retain each reference edge node exactly once')
        }
        const comparison = compareReferenceResults(await ReadStepFile(bytes, params), expected)
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    }
})

test('closed nonretained circles preserve the reference closing interval in both curve senses', async () => {
    const reference = await referencePromise
    for (const reverseCurve of [false, true]) {
        const fixture = createPlanarWireFixture([[4, 0, 0]], [[0]], {
            edgeCurves: { 0: { type: 'circle', center: [0, 0, 0], radius: 4 } }
        })
        if (reverseCurve) {
            fixture.bytes = new TextEncoder().encode(new TextDecoder().decode(fixture.bytes)
                .replace(/(EDGE_CURVE\('',#[0-9]+,#[0-9]+,#[0-9]+),\.T\.\);/, '$1,.F.);'))
        }
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.06, angularDeflection: 1.5 }
        const expected = reference.ReadStepFile(fixture.bytes, params)
        assert.equal(expected.success, true)
        const { edge, surface } = resolveFallbackEdge(fixture.bytes)
        const samples = RuledEdgeSampling.sampleEdgePoints(edge, surface, {
            linearDeflection: params.linearDeflection,
            angularDeflection: params.angularDeflection,
            minimumCurveLength: params.linearDeflection * 0.1,
            averageBoundingBoxSize: 4
        })
        assert.deepEqual(samples[0], samples.at(-1), 'The topologically closed edge retains both interval endpoints')
        const referencePoints = extractPublicFace(expected.meshes[0], 0).positions
        const interiorRing = samples.slice(0, -1)
        assert.equal(interiorRing.length, referencePoints.length)
        for (const point of interiorRing) {
            assert.ok(referencePoints.some((candidate) => Math.hypot(...point.map((value, axis) => value - candidate[axis])) < 1e-9))
        }
        assert.equal(compareReferenceResults(await ReadStepFile(fixture.bytes, params), expected).equal, true)
    }
})


test('shared circular rails retain reference periodic seam intervals independently of wire layout', async () => {
    const reference = await referencePromise
    for (const options of [{}, { scale: 2.3, rotated: true }]) {
        const bytes = buildSeparateCircularCylinderFixture({ ...options, firstAngle: 0.3, secondAngle: 2.1, coneContinuation: true })
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const { faces, settings } = getRootFaces(linked, semantic)
        const face = faces.find((candidate) => candidate.id === 12)
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        let retainedSplit = false
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const circle = AnalyticGeometry.describeCurve(edge.curve)
            const expected = PeriodicCircleSeam.sampleMissingSeamEdge(edge, circle, settings)
            if (!expected) continue
            retainedSplit = true
            assert.deepEqual(RuledEdgeSampling.sampleEdgePoints(edge, surface, settings), expected)
        }
        assert.ok(retainedSplit, 'Distinct periodic rail anchors require an actual shared-edge split')
        const comparison = compareReferenceResults(await ReadStepFile(bytes, null), reference.ReadStepFile(bytes, null))
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    }
})
