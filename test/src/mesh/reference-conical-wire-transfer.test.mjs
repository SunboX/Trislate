import { buildConeSector } from './generated-slot-and-sector.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { transferConicalFaceWires } from '../../../src/brep/topology/wires/conical-wire-transfer.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../../../src/mesh/sampler/wires/degenerated-surface-wire-edges.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('conical apex projection preserves reference meridians and the missing singularity edge', async () => {
    const source = new TextDecoder().decode(buildConeSector(2, true, false))
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print: () => {},
        printErr: () => {}
    })
    for (const descriptor of [
        { permutation: [0, 1, 2], translation: [0, 0, 0] },
        { permutation: [1, 2, 0], translation: [13.2, -7.1, 4.6] }
    ]) {
        const bytes = buildStepFaceSubsetFixture(source, 33, descriptor)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        for (const [linearUnit, scale] of [
            ['millimeter', 1],
            ['inch', 1 / 25.4]
        ]) {
            const expected = referenceBuild.TraceStepTopology(bytes, { linearUnit, faceIds: [33] })
            assert.equal(expected.success, true)
            const face = PlanarTopology.build(linked, semantic.roots[0].representation, {
                lengthUnitScale: scale,
                fixPlanarIntersections: false
            }).faces[0]
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const settings = resolveFaceRepairSettings(face, {
                lengthUnitScale: scale,
                modelPrecision: face.representationPrecision,
                repairPrecision: face.representationPrecision
            })
            const transferred = transferConicalFaceWires(face, surface, settings)
            const actual = transferred.map((wire) => insertDegeneratedSurfaceWireEdges(wire.edges, wire.chains, surface, settings))
            assert.equal(
                actual.reduce((count, wire) => count + wire.insertedCount, 0),
                expected.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => edge.degenerated).length
            )
            for (const wire of actual) {
                for (const [index, edge] of wire.edges.entries()) {
                    if (edge.degenerated) {
                        continue
                    }
                    const reference = expected.faces[0].wires
                        .flatMap((wire) => wire.edges)
                        .find((candidate) => candidate.sourceId === edge.id)
                    assert.ok(reference)
                    for (const sample of reference.pcurveSamples) {
                        const uv = ProjectedPcurveEvaluation.evaluateParameters(wire.chains[index][0].pcurve, sample.parameter)
                        assert.ok(
                            Math.hypot(...uv.map((value, axis) => value - sample.uv[axis])) < 1e-10,
                            `edge ${edge.id}, ${linearUnit}, parameter ${sample.parameter}: ${uv} differs from ${sample.uv}`
                        )
                    }
                }
            }
        }
    }
})
