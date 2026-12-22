import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarToleranceCache } from '../../../src/mesh/sampler/planar/transferred-tolerances.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolvePlanarLineEdgeBoundingGap } from '../../../src/mesh/sampler/geometry/planar-line-bounding-gap.mjs'
import { resolvePlanarOwnerTolerance } from '../../../src/mesh/sampler/planar/owner-tolerance.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const variants = [
    { name: 'parallel 2D line', z: 1e-6, options: { lineParameterOffset: 32.45 }, type: 'Line', straight: true },
    {
        name: 'KeepParam oblique line',
        z: 0.0125,
        options: { lineParameterOffset: -3.51, reverseLineCurves: true },
        type: 'BSplineCurve'
    },
    { name: 'faceted line', z: 0.0125, options: { faceted: true }, type: 'Line' },
    {
        name: 'projected quadratic',
        z: 0,
        options: { edgeCurves: [{ type: 'bspline', degree: 2, poles: [[0.17, 0.32, 0], [0.94, -0.57, 0.014], [2.87, 0.61, 0]] }] },
        type: 'BSplineCurve'
    }
]

/** Generates the same closed planar wire with different reference curve representations. */
function createWire({ z, options }) {
    return createPlanarWireFixture([[0.17, 0.32, 0], [2.87, 0.61, z], [3.5, 2.3, 0], [-1.2, 0.9, 0]], [[0, 1, 2, 3]], options)
}

/** Visits a freshly transferred owner while its parsed geometry still belongs to the serial import. */
function withTransferredWire(bytes, visit) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = SemanticDocumentBuilder.build(linked).roots[0].representation
    return StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const face = PlanarTopology.build(linked, representation).faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const options = {
            workingLengthScale: 1,
            modelPrecision: 0.001,
            owningFace: face,
            toleranceCache: PlanarToleranceCache.createTransferredToleranceCache()
        }
        return visit(face.bounds[0].edges[0], surface, options)
    }))
}

test('shape bounds and meshing retain the same planar representation and tolerance', async () => {
    const require = createRequire(import.meta.url)
    const trace = await require(REFERENCE_DIAGNOSTIC_MODULE)()
    const referenceBuild = await require(REFERENCE_MODULE)()
    for (const variant of variants) {
        const { bytes, faceId } = createWire(variant)
        const topology = trace.TraceStepTopology(bytes, { faceIds: [faceId] })
        assert.equal(topology.success, true)
        const reference = topology.faces[0].wires[0].edges[0]
        assert.equal(geometryKind(reference.pcurveType), variant.type)
        withTransferredWire(bytes, (edge, surface, options) => {
            const gap = edge.curveType === 'LINE' ? resolvePlanarLineEdgeBoundingGap(edge, surface, options) : null
            assert.equal(PlanarToleranceCache.readTransferredTolerance(edge, surface, options, 1, true), variant.straight ? reference.tolerance : null)
            const owner = resolvePlanarOwnerTolerance(edge, surface, options)
            if (variant.options.faceted) {
                assert.equal(gap, reference.tolerance)
                assert.equal(owner, null)
            } else {
                assert.equal(owner, reference.tolerance)
            }
            assert.equal(PlanarToleranceCache.readTransferredTolerance(edge, surface, options, 1), owner)
            assert.equal(PlanarToleranceCache.readTransferredTolerance(edge, surface, options, 1, true), variant.straight ? reference.tolerance : null)
        })
        for (const params of [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.003, angularDeflection: 0.47 }]) {
            const expected = referenceBuild.ReadStepFile(bytes, params)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected, variant.name)
        }
    }
})

test('physical planar tolerances expire with the trim, phase, owner or private import', () => {
    const { bytes } = createWire(variants[0])
    withTransferredWire(bytes, (edge, surface, options) => {
        const value = resolvePlanarLineEdgeBoundingGap(edge, surface, options)
        /** Queries this phase with optional replacement topology, settings or scale. */
        const read = (subject = edge, support = surface, context = options, scale = 1) =>
            PlanarToleranceCache.readTransferredTolerance(subject, support, context, scale, true)
        assert.ok(value > 0)
        assert.equal(read(), value)
        assert.equal(read({ ...edge }), null)
        assert.equal(read(edge, { ...surface }), null)
        assert.equal(read(edge, surface, { ...options, owningFace: { ...options.owningFace } }), null)
        assert.equal(read(edge, surface, { ...options, modelPrecision: 0.02 }), null)
        assert.equal(read(edge, surface, { ...options, linearDeflection: 0.17 }), value)
        assert.equal(read(edge, surface, { ...options, toleranceCache: new Map() }), null)
        assert.equal(read(edge, surface, options, 0.1), null)
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => read()), null)
        const accessor = Object.defineProperty({ ...options }, 'toleranceCache', { get() { assert.fail('Accessor read') } })
        assert.equal(read(edge, surface, accessor), null)

        edge.workingParameterScale = 1
        edge.workingParameterRange = [-0, 3]
        assert.equal(read(), null)
        resolvePlanarLineEdgeBoundingGap(edge, surface, options)
        assert.equal(typeof read(), 'number')
        edge.workingParameterRange[0] = 0
        assert.equal(read(), null)
        edge.workingParameterRange[0] = -0
        PlanarToleranceCache.releaseTransferredTolerances(options.toleranceCache)
        assert.equal(read(), null)
    })
})
