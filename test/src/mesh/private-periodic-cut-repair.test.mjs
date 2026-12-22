import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { TorusFacePcurveContext } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import {
    resolveToroidalCircleOwnerCuts,
    resolveToroidalCircleOwnerCutSamples
} from '../../../src/mesh/sampler/torus/trimmed-faces/circle-owner-cuts.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import { selectToroidalMissingSeam } from '../../../src/mesh/sampler/torus/trimmed-faces/missing-seam-selection.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Transfers a generated face under the private ownership used by synchronous STEP meshing.
 * @param {Uint8Array} bytes Synthetic STEP data.
 * @param {function(object, object): void} check Receives the transferred face and its analytic support.
 * @returns {void}
 */
function withPrivateFace(bytes, check) {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            const face = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false }).faces[0]
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            assert.ok(StepMeshingScope.getUnobservedGeometryState(surface))
            check(face, surface)
        })
    )
}

test('the enclosing owner can reuse a periodic repair while the closed rail policy and precision remain part of the decision', () => {
    withPrivateFace(buildSeparateCircularCylinderFixture({ rotated: true }), (face, surface) => {
        const first = new Map()
        const second = new Map()
        const changed = new Map()
        const settings = { lengthUnitScale: 1, modelPrecision: 1e-7, includeSingleClosedRail: true }
        const period = 2 * Math.PI
        const fromFirst = { ...settings, ownerFaceId: 5 }
        const fromSecond = { ...settings, ownerFaceId: 7 }
        const anchor = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, fromFirst, first)
        assert.ok(Number.isFinite(anchor))
        assert.equal(PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, fromSecond, second), anchor)
        const bound = face.bounds[0]
        assert.ok(first.get(bound))
        assert.equal(second.get(bound), first.get(bound))
        PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, { ...settings, modelPrecision: 1e-5 }, changed)
        assert.notEqual(changed.get(bound), first.get(bound))
        const excludeRails = { ...settings, includeSingleClosedRail: false }
        const noRails = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, surface, period, excludeRails)
        assert.ok(Number.isNaN(noRails))
    })
})

test('toroidal cuts preserve the reference seam and full composition result without publishing stored repair records', async () => {
    const bytes = buildPeriodicNotchedTorusFixture({ seam: 0.73, lowerSeam: 0.16 })
    const referencePath = REFERENCE_DIAGNOSTIC_MODULE
    const logs = []
    const reference = await createRequire(import.meta.url)(referencePath)({
        locateFile: (name) => path.join(path.dirname(referencePath), name),
        print: (line) => logs.push(line),
        printErr: (line) => logs.push(line)
    })
    withPrivateFace(bytes, (face, surface) => {
        const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
        const owner = {
            faceId: face.id,
            surface,
            faceSameSense: face.sameSense,
            faceBoundEdges: face.bounds.map((bound) => bound.edges),
            faceBoundSameSenses: face.bounds.map((bound) => bound.sameSense)
        }
        const original = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings)
        assert.equal(reference.TraceStepTopology(bytes, { faceIds: [face.id], traceHealing: true }).success, true)
        const selected = logs.find((line) => line.startsWith('MISSING_SEAM_DECISION|stage=selected|'))
        assert.ok(selected)
        assert.equal(selectToroidalMissingSeam(original).seamU, Number(selected.match(/\|u=([^|]+)/)[1]))
        const visited = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings, (wire) => {
            wire.chains[0][0].uv = [Infinity, 0]
            wire.chains[0].pcurve = null
            return true
        })
        assert.notEqual(visited[0].chains[0], original[0].chains[0])
        assert.notEqual(visited[0].chains[0][0], original[0].chains[0][0])
        let intersections = 0
        for (const { chains } of original) {
            for (const { edge, domain } of chains) {
                const expected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                    resolveToroidalCircleOwnerCutSamples(owner, edge.id, domain, settings)
                )
                const actual = resolveToroidalCircleOwnerCutSamples(owner, edge.id, domain, settings)
                assert.deepEqual(actual, expected)
                const parameters = resolveToroidalCircleOwnerCuts(owner, edge.id, domain, settings)
                assert.deepEqual(parameters, expected.map((cut) => cut.parameter))
                if (actual.length) {
                    intersections += actual.length
                    const callbacks = { ...settings, onProgress: Boolean }
                    const observed = resolveToroidalCircleOwnerCutSamples(owner, edge.id, domain, callbacks)
                    assert.deepEqual(observed, expected)
                    actual[0].position[0] = NaN
                    actual[0].parameter = NaN
                    assert.deepEqual(resolveToroidalCircleOwnerCutSamples(owner, edge.id, domain, settings), expected)
                }
            }
        }
        assert.ok(intersections > 0)
        const next = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings)
        assert.deepEqual(next, original)
        assert.notEqual(next[0].chains[0], original[0].chains[0])
        assert.notEqual(next[0].chains[0][0], original[0].chains[0][0])
    })
})
