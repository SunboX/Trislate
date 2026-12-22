import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { BsplineWireOrientation } from '../../../src/mesh/sampler/bspline/face-orientation.mjs'
import { BsplinePcurveBounds } from '../../../src/mesh/sampler/bspline/pcurve-bounds.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('private and standalone B-spline bounds use the exact transferred UV rectangle across units and precisions', async () => {
    const diagnostic = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })

    const faceId = 22
    const neighborId = 24
    for (const [model, precision] of [
        [buildPeriodicBsplineInnerWiresFixture(), 1e-7],
        [buildPeriodicBsplineStoredPcurvesFixture({ reverseFace: true }), 0.03],
        [buildSplitPeriodicBsplineBandFixture({ planarCaps: true, uvSwapped: true }), 0.001]
    ]) {
        const source = new TextDecoder().decode(model)
        const bytes = buildStepFaceSubsetFixture(source, [faceId, neighborId], {}, { lengthPrecision: precision })
        for (const [linearUnit, scale] of [
            ['millimeter', 1],
            ['inch', 1 / 25.4],
            ['foot', 1 / 304.8]
        ]) {
            const reference = diagnostic.ReadStepFileWithTrace(
                bytes,
                { linearUnit },
                {
                    faceIds: [faceId],
                    traceOnly: true,
                    traceFullShape: true,
                    recordOriginalMeshingPass: true
                }
            )
            assert.equal(reference.success, true)
            const face = reference.trace.faces.find((record) => record.faceId === faceId)
            assert.equal(face.hasBoundingBox, true)
            const [uMin, vMin] = face.boundingBoxSurfaceRangeMin
            const [uMax, vMax] = face.boundingBoxSurfaceRangeMax
            for (const privateInput of [false, true]) {
                const range = measureTransferredBounds(bytes, faceId, scale, precision, privateInput)
                assert.deepStrictEqual(range, { uMin, vMin, uMax, vMax })
            }
        }
    }
})

test('private UV bounds union the same inner and outer pcurves without classifying their orientation', (t) => {
    const orientation = t.mock.method(BsplineWireOrientation, 'resolveMultiwireOrientations')
    for (const reversed of [false, true]) {
        const bytes = buildMultiwireBsplineFixture({ reversed, outer: [0.05, 0.08, 0.94, 0.91] })
        const observed = measureTransferredBounds(bytes, null, 1, 1e-7, false, () => orientation.mock.resetCalls())
        assert.ok(observed)
        assert.ok(orientation.mock.callCount() > 0)
        assert.deepStrictEqual(
            measureTransferredBounds(bytes, null, 1, 1e-7, true, () => orientation.mock.resetCalls()),
            observed
        )
        assert.equal(orientation.mock.callCount(), 0)
        const diagnostic = measureTransferredBounds(bytes, null, 1, 1e-7, true, () => {
            StepMeshingScope.exposeGeometry()
            orientation.mock.resetCalls()
        })
        assert.deepStrictEqual(diagnostic, observed)
        assert.ok(orientation.mock.callCount() > 0)
    }
})

/**
 * Queries the bounds using fresh transferred topology so the standalone and private reads cannot share a cached result.
 * @param {Uint8Array} bytes Source STEP surface model.
 * @param {number|null} faceId B-spline face alongside its neighboring owner, or null for a single-face model.
 * @param {number} scale Output units per source millimeter.
 * @param {number} precision Declared source-unit STEP uncertainty.
 * @param {boolean} privateInput Whether to enter the serial importer's private meshing scope.
 * @param {function(): void|null} [beforeBounds=null] Optional hook after topology transfer and before the UV query.
 * @returns {{uMin: number, vMin: number, uMax: number, vMax: number}|null} Transferred UV rectangle.
 */
function measureTransferredBounds(bytes, faceId, scale, precision, privateInput, beforeBounds = null) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    return StepGeometryScope.withScope(() => {
        /**
         * Performs one fresh query, preserving the source edges and their stored transfer intervals.
         * @returns {{uMin: number, vMin: number, uMax: number, vMax: number}|null} Measured UV rectangle.
         */
        const measure = () => {
            const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation, { lengthUnitScale: scale })
            const face = faceId === null ? faces[0] : faces.find((candidate) => candidate.id === faceId)
            const edges = face.bounds.flatMap((bound) => bound.edges)
            const before = structuredClone(edges.map((edge) => [edge.start, edge.end, edge.transferredParameterRange]))
            beforeBounds?.()
            const range = BsplinePcurveBounds.resolve(face, AnalyticGeometry.describeSurface(face.surface.entity), {
                pcurveBoundingFaces: faces,
                workingLengthScale: scale,
                modelPrecision: precision,
                repairPrecision: precision
            })
            assert.deepStrictEqual(
                edges.map((edge) => [edge.start, edge.end, edge.transferredParameterRange]),
                before
            )
            return range
        }
        return privateInput ? StepMeshingScope.withPrivateStepMeshingInputs(measure) : measure()
    }, scale)
}
