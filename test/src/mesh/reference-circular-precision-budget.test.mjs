import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { EdgeSamplingSettings } from '../../../src/mesh/sampler/sampling/edge-settings.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

import { sampleCylinderFaceFrontier } from '../../../src/mesh/sampler/cylinder/multiwire-frontier.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildCircularCapStep } from '../helpers/circular-cap-fixture.mjs'
import { linkCurveEntities } from '../helpers/curve-entities.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)
let referencePromise

for (const parameters of [
    { name: 'linear coincidenceTolerance limit', radius: 0.1, sweep: 0.8, linearDeflection: 2e-7, angularDeflection: 0.5 },
    { name: 'fine angular deflection', radius: 1e6, sweep: 1e-5, linearDeflection: 0.01, angularDeflection: 2e-7 },
    {
        name: 'linear coincidenceTolerance limit after unit transfer',
        radius: 0.01,
        sweep: 0.8,
        linearDeflection: 2e-8,
        angularDeflection: 0.5,
        lengthUnitScale: 10,
        unit: '.CENTI.'
    }
]) {
    test(`circle segment budget matches reference at the ${parameters.name}`, async () => {
        referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
        const reference = await referencePromise
        const bytes = buildCircularCapStep(parameters)
        const result = reference.ReadStepFile(bytes, {
            linearDeflectionType: 'absolute_value',
            linearDeflection: parameters.linearDeflection * (parameters.lengthUnitScale ?? 1),
            angularDeflection: parameters.angularDeflection
        })
        assert.equal(result.success, true)
        assert.equal(result.meshes.length, 1)
        const referencePointCount = result.meshes[0].attributes.position.array.length / 3
        const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(parameters.radius, parameters.sweep, {
            ...parameters,
            minimumCurveLength: Math.max(parameters.linearDeflection * 0.1, 1e-7)
        })
        assert.equal(count + 1, referencePointCount)
    })
}

test('circle segment budget retains the reference upper limit for extreme angular precision', () => {
    const count = CircularRailSampling.resolveCurveLevelCircleSegmentCount(1, Math.PI * 2, {
        linearDeflection: 1,
        angularDeflection: 1e-13
    })
    // Circular arc sampling limits a parameter walk to one million segments.
    assert.equal(count, 1e6)
})

for (const surfaceType of ['cylinder', 'torus']) {
    test(`shared ${surfaceType} arcs retain the reference curve budget at coarse face deflection`, async () => {
        const parameters = { radius: 0.031, sweep: Math.PI / 2, linearDeflection: 0.04, angularDeflection: 0.5 }
        const bytes = buildCircularCapStep(parameters)
        referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
        const reference = await referencePromise
        const result = reference.ReadStepFile(bytes, {
            linearDeflectionType: 'absolute_value',
            linearDeflection: parameters.linearDeflection,
            angularDeflection: parameters.angularDeflection
        })
        assert.equal(result.success, true)
        const referencePoints = result.meshes[0].attributes.position.array

        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const face = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
        const edge = face.bounds[0].edges.find((candidate) => candidate.curveType === 'CIRCLE')
        const surface = {
            type: surfaceType,
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: parameters.radius,
            majorRadius: parameters.radius + 1,
            minorRadius: 1
        }
        // Meshing discretizes the shared circle once. Hosting it on a cylinder and a torus cannot
        // replace the retained precise curve walk with a sparse face-level polygon.
        const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, {
            ...parameters,
            usesEdgeGateMeshingSettings: true,
            edgeOwnerSurfaceTypes: new Map([[edge.id, new Set(['cylinder', 'torus'])]])
        }, false, false, false, 4, 2)
        assert.equal(points.length, referencePoints.length / 3)
        for (const point of points) {
            let nearest = Infinity
            for (let index = 0; index < referencePoints.length; index += 3) {
                nearest = Math.min(nearest, Math.hypot(...point.map((value, axis) => value - referencePoints[index + axis])))
            }
            assert.ok(nearest < 1e-15)
        }
    })
}

test('diametric circle trims keep their reference basis-curve half on an opposed cylinder axis', async () => {
    const parameters = { radius: 1, sweep: Math.PI, linearDeflection: 0.05, angularDeflection: 0.5 }
    const bytes = buildCircularCapStep(parameters)
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const reference = await referencePromise
    const result = reference.ReadStepFile(bytes, {
        linearDeflectionType: 'absolute_value',
        linearDeflection: parameters.linearDeflection,
        angularDeflection: parameters.angularDeflection
    })
    assert.equal(result.success, true)
    const computedPositions = result.meshes[0].attributes.position.array
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const face = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
    const edge = face.bounds[0].edges.find((candidate) => candidate.curveType === 'CIRCLE')
    const surface = {
        type: 'cylinder',
        radius: parameters.radius,
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, -1, 0],
        zAxis: [0, 0, -1]
    }
    const points = RuledEdgeSampling.sampleEdgePoints(edge, surface, parameters, false, false, false, 4, 2)
    assert.equal(points.length, computedPositions.length / 3)
    // The edge uses the stored circle interval. The surface frame affects only its pcurve.
    for (const point of points) {
        let nearest = Infinity
        for (let index = 0; index < computedPositions.length; index += 3) {
            nearest = Math.min(nearest, Math.hypot(...point.map((value, axis) => value - computedPositions[index + axis])))
        }
        assert.ok(nearest < 1e-14, `Circle sample differs from reference by ${nearest}`)
    }
})

test('open cylindrical bands retain the reference circular edge budget at coarse face deflection', async () => {
    const parameters = { radius: 0.031, sweep: Math.PI / 2, linearDeflection: 0.04, angularDeflection: 0.5 }
    const bytes = buildCircularCapStep(parameters)
    referencePromise ??= referenceFactory({ locateFile: (fileName) => path.join(REFERENCE_DIR, fileName) })
    const reference = await referencePromise
    const expected = reference.ReadStepFile(bytes, {
        linearDeflectionType: 'absolute_value',
        linearDeflection: parameters.linearDeflection,
        angularDeflection: parameters.angularDeflection
    })
    assert.equal(expected.success, true)
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const face = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
    const firstEdge = face.bounds[0].edges.find((edge) => edge.curveType === 'CIRCLE')
    const firstCircle = AnalyticGeometry.describeCurve(firstEdge.curve)
    const secondCircle = { ...firstCircle, origin: [0, 0, 0.4] }
    const [secondCurve, firstLine, secondLine] = linkCurveEntities([
        secondCircle,
        { type: 'line', origin: firstEdge.end, direction: [0, 0, 1] },
        { type: 'line', origin: firstEdge.start, direction: [0, 0, 1] }
    ])
    const secondEdge = {
        id: -1,
        curveType: 'CIRCLE',
        curve: secondCurve,
        curveMatchesEdgeOrientation: false,
        sameSense: false,
        start: [firstEdge.end[0], firstEdge.end[1], 0.4],
        end: [firstEdge.start[0], firstEdge.start[1], 0.4]
    }
    const surface = { ...firstCircle, type: 'cylinder' }
    const band = { sameSense: true, bounds: [{ sameSense: true, edges: [
        firstEdge,
        { id: -2, curveType: 'LINE', curve: firstLine, start: firstEdge.end, end: secondEdge.start },
        secondEdge,
        { id: -3, curveType: 'LINE', curve: secondLine, curveMatchesEdgeOrientation: false, start: secondEdge.end, end: firstEdge.start }
    ] }] }
    const sample = sampleCylinderFaceFrontier(band, surface, {
        ...parameters,
        minimumCurveLength: 0.004,
        usesEdgeGateMeshingSettings: true,
        edgeSegmentOverrides: new Map(),
        edgeOwnerSurfaceTypes: new Map()
    })
    const referenceRailPointCount = expected.meshes[0].attributes.position.array.length / 3
    assert.equal(sample.positions.length, referenceRailPointCount * 2)
    assert.equal(sample.indices.length / 3, (referenceRailPointCount - 1) * 2)
})

test('wire preparation reuse distinguishes occurrence budgets and individual settings exactly', () => {
    const settings = { linearDeflection: 0.5, occurrenceLinearDeflection: 0.5, minimumCurveLength: 0.05, boundingBoxGap: 0 }
    const shared = { preparedOwners: new WeakMap() }
    const gate = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const equivalent = { ...gate, usesEdgeGateMeshingSettings: false }
    assert.equal(RuledEdgeSampling.createCircleWireWalk(equivalent, shared).owners, shared)
    assert.notEqual(RuledEdgeSampling.createCircleWireWalk({ ...equivalent, linearDeflection: 0.25 }, shared).owners, shared)
    assert.equal(EdgeSamplingSettings.matchesEdgeGate(equivalent, { ...gate, boundingBoxGap: -0 }), false)
    assert.equal(RuledEdgeSampling.createCircleWireWalk(equivalent), null)
})

test('mesh repair budget lookups keep the selected shape minimum and deflection without copying unrelated settings', () => {
    for (const scope of [
        {},
        { shapeLinearDeflection: 0.3 },
        { shapeLinearDeflection: 0.3, shapeMinimumCurveLength: 0.07 },
        { occurrenceLinearDeflection: 0.01, shapeLinearDeflection: 0.3 },
        { occurrenceLinearDeflection: -0, occurrenceMinimumCurveLength: -3 },
        { occurrenceLinearDeflection: NaN, shapeLinearDeflection: 0.03 }
    ]) {
        const settings = { linearDeflection: 0.4, minimumCurveLength: 0.08, ...scope }
        const full = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        let reads = 0
        Object.defineProperty(settings, 'faceShapeToleranceById', {
            enumerable: true,
            /**
             * Records an access to unrelated owner metadata.
             * @returns {null} An absent tolerance map.
             */
            get() {
                reads += 1
                return null
            }
        })
        const budget = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings, true)
        assert.equal(budget.linearDeflection, full.linearDeflection)
        assert.equal(budget.minimumCurveLength, full.minimumCurveLength)
        assert.equal(reads, 0)
    }
})
