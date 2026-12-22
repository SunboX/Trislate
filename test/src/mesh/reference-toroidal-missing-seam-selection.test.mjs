import { TorusMeridianPcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/meridian-pcurve-context.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { TorusSeamPlacement } from '../../../src/mesh/sampler/torus/trimmed-faces/missing-seam-placement.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { selectToroidalMissingSeam } from '../../../src/mesh/sampler/torus/trimmed-faces/missing-seam-selection.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const logs = []
const referencePromise = createRequire(import.meta.url)(referencePath)({
    locateFile: (name) => path.join(path.dirname(referencePath), name),
    print: (line) => logs.push(line),
    printErr: (line) => logs.push(line)
})

for (const seam of [0, 0.73, 1.1, Math.PI, 4, 5.6]) {
    test(`missing torus seam chooses the reference endpoint for phase ${seam}`, async () => {
        const bytes = buildPeriodicNotchedTorusFixture({ seam })
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const face = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const wires = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, { lengthUnitScale: 1, modelPrecision: 1e-7 })
        const selection = selectToroidalMissingSeam(wires)
        assert.ok(selection)
        const reference = await referencePromise
        logs.length = 0
        const result = reference.TraceStepTopology(bytes, { faceIds: [face.id], traceHealing: true })
        assert.equal(result.success, true)
        const decision = logs.find((line) => line.startsWith('MISSING_SEAM_DECISION|stage=selected|'))
        assert.ok(decision)
        assert.equal(selection.seamU, Number(decision.match(/\|u=([^|]+)/)[1]))
        assert.equal(selection.foundCommonU, decision.includes('|found-u=2|'))
    })
}

test('toroidal meridian queries honor the reference opening of each healed physical wire', async () => {
    const reference = await referencePromise
    const shipping = await createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const controls = [
        buildPeriodicNotchedTorusFixture({ sameSense: false, lowerFirst: true }),
        buildSplitMeridianTorusFixture({ rotated: true, splitWireFirst: true, firstMeridianPhase: 0.43, secondMeridianAngle: 2.52 })
    ]
    for (const bytes of controls) {
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const face = PlanarTopology.build(linked, semantic.roots[0].representation).faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
        logs.length = 0
        assert.equal(reference.TraceStepTopology(bytes, { faceIds: [face.id], traceHealing: true }).success, true)
        const decision = logs.find((line) => line.startsWith('MISSING_SEAM_DECISION|stage=begin|'))
        assert.ok(decision)
        const uMode = Number(decision.match(/\|mode-u=([^|]+)/)[1])
        const vMode = Number(decision.match(/\|mode-v=([^|]+)/)[1])

        const visited = []
        const wires = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings, (wire) => {
            const opening = TorusSeamPlacement.torusWireUOpening(wire)
            visited.push(opening)
            return opening === 0
        })
        assert.equal(Math.abs(visited[0]), Math.abs(uMode))
        assert.equal(visited.length, uMode ? 1 : face.bounds.length)
        assert.equal(wires === null, uMode !== 0)
        assert.equal(Boolean(TorusMeridianPcurveContext.buildToroidalMeridianPcurveContext(face, surface, settings)), vMode !== 0 && uMode === 0)
        assert.equal(TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings).length, face.bounds.length)

        for (const linearUnit of ['millimeter', 'foot']) {
            const parameters = { linearUnit, angularDeflection: 0.37 }
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), shipping.ReadStepFile(bytes, parameters))
        }
    }
})
