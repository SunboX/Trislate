import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { ValidatedCylinderFace } from '../../../src/mesh/sampler/cylinder/validated-cylinder-face.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { prepareCylinderAdjacentWireTolerances } from '../../../src/mesh/sampler/cylinder/adjacent-wire-tolerances.mjs'
import { resolveCylinderWirePcurveBoundingUvs } from '../../../src/mesh/sampler/cylinder/wire-pcurve-bounds.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)(
    {
        print: () => {},
        printErr: () => {}
    }
)

/**
 * Builds a contractible cylindrical trim with straight and optionally spline pcurves.
 * @param {boolean} splines Whether to rotate the support and replace the circular rails by splines.
 * @returns {Uint8Array} STEP data for the real transfer and the diagnostic reference reader.
 */
function wireBytes(splines) {
    return buildSeparateCircularCylinderFixture({
        radius: 2.37,
        height: 5.9,
        faceSameSense: !splines,
        rotated: splines,
        includeCircularBounds: false,
        holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4, splineRails: splines }]
    })
}

/**
 * Transfers a face inside a private serial reader and runs a check before adjacent-wire validation.
 * @param {Uint8Array} bytes Complete STEP transfer input.
 * @param {number} scale Working units per source unit.
 * @param {(face: object, surface: object, settings: object) => void} inspect Synchronous check on this transfer's published wire.
 * @returns {void}
 */
function inspectTransfer(bytes, scale, inspect) {
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        withMeshEvaluationScope(() => {
            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const representation = SemanticDocumentBuilder.build(linked).roots[0].representation
            const options = { lengthUnitScale: scale, modelPrecision: 1e-7 / scale }
            const face = PlanarTopology.build(linked, representation, options).faces[0]
            inspect(face, AnalyticGeometry.describeSurface(face.surface.entity), resolveFaceRepairSettings(face, options))
        }, scale)
    )
}

test('published cylindrical pcurves retain reference 3D curve intervals and shifted coefficients through topology replacement copies', () => {
    for (const splines of [false, true]) {
        const bytes = wireBytes(splines)
        for (const [linearUnit, scale] of [
            ['millimeter', 1],
            ['inch', 1 / 25.4]
        ]) {
            const trace = reference.TraceStepTopology(bytes, { linearUnit, faceIds: [12], traceSurfaceGeometry: true })
            const references = trace.faces[0].wires.flatMap((wire) => wire.edges)
            inspectTransfer(bytes, scale, (face, surface, settings) => {
                const bound = face.bounds[0]
                bound.edges = bound.edges.map((edge) => ({ ...edge, start: edge.start.slice(), end: edge.end.slice() }))
                const transfer = ValidatedCylinderFace.takeTransferredWire(face, surface, settings)
                assert.ok(transfer)
                const fresh = CylinderWirePcurveContext.buildContext(face, surface, settings)
                assert.equal(transfer.entries.length, references.length)
                for (const [index, entry] of transfer.entries.entries()) {
                    assert.equal(entry.edge, bound.edges[index])
                    const source = references.find((item) => item.sourceId === entry.edge.id)
                    assert.deepStrictEqual(entry.domain, [source.pcurveFirstParameter, source.pcurveLastParameter])
                    assert.deepStrictEqual(entry.pcurve, fresh.entries[index].pcurve)
                    assert.deepStrictEqual(entry.workingCurve, fresh.entries[index].workingCurve)
                    if (entry.pcurve.type === 'bspline_curve') {
                        assert.deepStrictEqual(
                            entry.pcurve.controlPoints.map(([u, v]) => [u, v]),
                            source.pcurveBspline.controlPoints
                        )
                    }
                }
                assert.equal(ValidatedCylinderFace.takeTransferredWire(face, surface, settings), null)
            })
        }
    }
})

test('the entire cylindrical projection is discarded when topology replacement changes an interval, order, owner or precision', () => {
    const bytes = wireBytes(false)
    for (const edit of [
        (edges) => edges.reverse(),
        (edges) => {
            edges[0].start[1] += 1
        },
        (edges) => {
            edges[0].curveMatchesEdgeOrientation = !edges[0].curveMatchesEdgeOrientation
        },
        (edges) => {
            edges[0].transferredParameterRange = [0.2, 2.4]
        },
        (edges) => {
            edges[1].pcurveProjectionWorkingRange = [0.1, 1]
        },
        (edges, settings) => {
            settings.repairPrecision *= 2
        },
        (edges, settings) => {
            settings.lengthUnitScale *= 2
        },
        (edges, settings) => {
            settings.endpointProjectionSeeds = [[1, 2], null]
        }
    ]) {
        inspectTransfer(bytes, 1, (face, surface, settings) => {
            edit(face.bounds[0].edges, settings)
            assert.equal(ValidatedCylinderFace.takeTransferredWire(face, surface, settings), null)
        })
    }
})

test('stored pcurve bounds agree with independent projection and reject continuation from the same support', () => {
    for (const splines of [false, true]) {
        inspectTransfer(wireBytes(splines), 1 / 25.4, (face, surface, settings) => {
            prepareCylinderAdjacentWireTolerances([face], settings, ValidatedCylinderFace.retainFace)
            const bound = face.bounds[0]
            const wire = ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound)
            assert.ok(wire)
            const projector = { ...settings, storedPcurveProjectionCache: [], storedPcurveProjectionSurface: surface }
            assert.equal(ValidatedCylinderFace.readValidatedWire(face, surface, projector, bound), null)
            projector.storedPcurveProjectionSurface = { type: 'cone' }
            assert.equal(ValidatedCylinderFace.readValidatedWire(face, surface, projector, bound), wire)
            const boundsOptions = {
                computedFace: face,
                workingUvOutput: true,
                workingLengthScale: settings.lengthUnitScale,
                modelPrecision: settings.modelPrecision
            }
            const actual = resolveCylinderWirePcurveBoundingUvs(bound, surface, boundsOptions)
            const projected = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                resolveCylinderWirePcurveBoundingUvs(bound, surface, { ...boundsOptions, ...settings })
            )
            assert.ok(actual)
            assert.deepStrictEqual(actual, projected)
        })
    }
})

test('exposing a cylinder invalidates validated wires and generated pcurves even when its support identity survives', () => {
    for (const splines of [false, true]) {
        inspectTransfer(wireBytes(splines), 1, (face, surface, settings) => {
            prepareCylinderAdjacentWireTolerances([face], settings, ValidatedCylinderFace.retainFace)
            const bound = face.bounds[0]
            const options = { computedFace: face, workingUvOutput: true, modelPrecision: settings.modelPrecision }
            const initial = resolveCylinderWirePcurveBoundingUvs(bound, surface, options)
            assert.ok(ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound))

            // A diagnostic may retain a reference after tracing stops. Translating the support along
            // its own axis leaves the 3D cylinder unchanged but shifts every stored V coordinate.
            StepMeshingScope.exposeGeometry()
            surface.origin = surface.origin.map((coordinate, axis) => coordinate + 20 * surface.zAxis[axis])
            assert.equal(ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound), null)
            const actual = resolveCylinderWirePcurveBoundingUvs(bound, surface, options)
            const independent = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
                resolveCylinderWirePcurveBoundingUvs(bound, { ...surface }, options)
            )
            assert.ok(Math.abs(initial[0][1] - actual[0][1] - 20) < 1e-12)
            assert.deepStrictEqual(actual, independent)
            prepareCylinderAdjacentWireTolerances([face], settings, ValidatedCylinderFace.retainFace)
            assert.equal(ValidatedCylinderFace.readValidatedWire(face, surface, settings, bound), null)
        })
    }
})
