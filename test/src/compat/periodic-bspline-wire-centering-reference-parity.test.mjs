import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { BsplineSeamComposition } from '../../../src/mesh/sampler/bspline/missing-seam.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildEccentricPeriodicBsplineBandFixture } from '../helpers/eccentric-periodic-bspline-band-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('periodic wire centering retains the reference seam position in working units', async () => {
    const bytes = buildEccentricPeriodicBsplineBandFixture({ gap: 0.000004, reverseFace: true })
    const parameters = { linearUnit: 'foot', linearDeflectionType: 'absolute_value', linearDeflection: 0.04 / 304.8, angularDeflection: 1 }
    const messages = []
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr(...values) {
            messages.push(values.join(' '))
        }
    })
    assert.equal(reference.TraceStepTopology(bytes, { ...parameters, traceHealing: true }).success, true)
    const selection = messages.find((message) => message.startsWith('MISSING_SEAM_DECISION|stage=selected|'))
    assert.ok(selection, 'The reference shape-healing trace must report its selected seam')
    const match = /\|v=([^|]+)\|/.exec(selection)
    assert.ok(match)

    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const lengthUnitScale = 1 / 304.8
    const topology = PlanarTopology.build(document, representation, { lengthUnitScale, modelPrecision: 1e-7, fixPlanarIntersections: false })
    const face = topology.faces.find((item) => item.id === 22)
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const settings = {
        lengthUnitScale,
        modelPrecision: 1e-7,
        repairPrecision: 1e-7,
        linearDeflection: 0.04,
        angularDeflection: 1,
        minimumCurveLength: 0.004,
        edgeOwnerSamplingInputs: EdgePointAccess.buildEdgeOwnerSamplingInputs(topology.faces)
    }
    const wires = BsplineSeamComposition.compose(face, surface, settings, { projectionOnly: true })
    assert.ok(wires?.length)
    assert.equal(wires[0].adaptorBounds[1][0], Number(match[1]))
})
