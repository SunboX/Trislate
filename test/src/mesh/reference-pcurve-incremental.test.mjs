import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { registerOwnedPcurveSampler } from '../../../src/mesh/sampler/pcurves/sampler-ownership.mjs'

test('leaving the owning STEP scope restores conservative evaluator rebuilding', () => {
    let evaluations = null
    const sampler = (edges, surface, settings, extra) => {
        if (settings.retainedPcurveEvaluations) evaluations = settings.retainedPcurveEvaluations
        return BsplineSurfaceWire.sampleRawPcurveChains(edges, surface, settings, extra)
    }
    registerOwnedPcurveSampler(sampler)
    const { faces, settings, edge } = StepGeometryScope.withScope(() => {
        const doc = StepEntityLinker.link(parseStep(new TextDecoder().decode(buildMultiFaceFixture(4))))
        const representation = [...doc.entities.values()].find((e) => e.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
        const faces = PlanarTopology.build(doc, representation, { fixPlanarIntersections: false }).faces
        const unit = StepUnits.resolveLength(doc),
            settings = buildMeshingSettings(
                faces,
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 },
                { ...unit, precision: StepUnits.resolveLengthPrecision(doc, unit) }
            )
        const owners = settings.edgeOwnerSamplingInputs.get(faces[0].bounds[0].edges[0].id)
        assert.ok(owners?.some((owner) => StepGeometryScope.descriptorOwner(owner.surface)))
        const first = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(faces[0].bounds[0].edges, settings, sampler)
        assert.ok(first)
        assert.ok(evaluations)
        const edge = first.edges.find((e) => evaluations.has(e))
        assert.ok(edge)
        return { faces, settings, edge }
    })
    const replacement = () => [123, 456]
    evaluations.get(edge).evaluateUv = replacement
    const second = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(faces[1].bounds[0].edges, settings, sampler)
    assert.ok(second)
    assert.notEqual(evaluations.get(edge).evaluateUv, replacement)
})
test('external samplers receive conservative pcurve refresh when another component is healed', () => {
    const source = new TextDecoder().decode(buildMultiFaceFixture(4)),
        doc = StepEntityLinker.link(parseStep(source))
    const representation = [...doc.entities.values()].find((e) => e.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(doc, representation, { fixPlanarIntersections: false }).faces
    assert.ok(faces.length >= 2)
    const unit = StepUnits.resolveLength(doc),
        settings = buildMeshingSettings(
            faces,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 },
            { ...unit, precision: StepUnits.resolveLengthPrecision(doc, unit) }
        )
    let evaluations = null
    const externalSampler = (edges, surface, options, extra) => {
        if (options.retainedPcurveEvaluations) evaluations = options.retainedPcurveEvaluations
        return BsplineSurfaceWire.sampleRawPcurveChains(edges, surface, options, extra)
    }
    const first = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(faces[0].bounds[0].edges, settings, externalSampler)
    assert.ok(first)
    assert.ok(evaluations)
    const edge = first.edges.find((e) => evaluations.has(e))
    assert.ok(edge)
    const old = evaluations.get(edge),
        replacement = () => [123, 456]
    old.evaluateUv = replacement
    const second = SharedBsplineWireHealing.prepareBsplineSharedWireHealing(faces[1].bounds[0].edges, settings, externalSampler)
    assert.ok(second)
    assert.notEqual(evaluations.get(edge).evaluateUv, replacement)
})
