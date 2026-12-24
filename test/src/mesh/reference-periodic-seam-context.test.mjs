import { PeriodicOwnerWalk } from '../../../src/mesh/sampler/periodic/seam-edge-sampling.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'

import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const stockPromise = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const referenceFactory = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)

/**
 * Transfers the synthetic cylinder before topology repair selects a missing seam.
 * @param {object} options Geometry, orientation and optional neighboring faces for the fixture.
 * @returns {{face: object, surface: object, settings: object}} Independent topology and meshing settings for a seam query.
 */
function context(options) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(buildSeparateCircularCylinderFixture(options))))
    const semantic = SemanticDocumentBuilder.build(linked)
    // Intersect the transferred winding rails before face repair installs its seam.
    const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false })
    const settings = buildMeshingSettings(faces, null, semantic.units.length)
    return { face: faces[0], surface: AnalyticGeometry.describeSurface(faces[0].surface.entity), settings: { ...settings, includeSingleClosedRail: true } }
}

for (const descriptor of [
    {},
    { rotated: true, scale: 0.67, surfaceAxis: [1e-14, 0, 1], holes: [{ startAngle: 2.7, endAngle: 3.2 }] },
    { rotated: true, scale: 2.3, coneContinuation: true }
]) {
    test(`missing seam intersections retain their invocation's repaired curves: ${JSON.stringify(descriptor)}`, async () => {
        const selections = []
        const reference = await referenceFactory({
            print() {},
            /**
             * Records seam parameters emitted during the reference face-healing pass.
             * @param {string} message Reference diagnostic line.
             * @returns {void}
             */
            printErr(message) {
                const selected = /^MISSING_SEAM_DECISION\|stage=selected\|u=([^|]+)/.exec(message)
                if (selected) {
                    selections.push(Number(selected[1]))
                }
            }
        })
        const bytes = buildSeparateCircularCylinderFixture(descriptor)
        assert.equal(reference.TraceStepTopology(bytes, { traceHealing: true }).success, true)
        assert.deepStrictEqual(await ReadStepFile(bytes, null), (await stockPromise).ReadStepFile(bytes, null))
        assert.ok(selections.length > 0)
        const { face, surface, settings } = context(descriptor)
        const prepared = PeriodicSeam.preparePeriodicMissingSeam(face, surface, Math.PI * 2, settings)
        assert.equal(prepared.anchor, selections[0], 'The cylinder selects the exact transferred reference endpoint')
        const other = context(descriptor)
        assert.equal(prepared.anchor, PeriodicSeam.resolvePeriodicMissingSeamAnchor(other.face, other.surface, Math.PI * 2, other.settings))
        const independent = PeriodicSeam.preparePeriodicMissingSeam(other.face, other.surface, Math.PI * 2, other.settings)
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const first = prepared.edgePcurves(edge.id)
            const repeated = prepared.edgePcurves(edge.id)
            const rebuilt = independent.edgePcurves(edge.id)
            assert.deepEqual(first, rebuilt, 'Retaining a wire preserves every pcurve coefficient and physical interval')
            assert.ok(first.length > 0)
            assert.equal(first[0].pcurve, repeated[0].pcurve, 'Intersections read the same repaired face, without reprojecting')
            assert.notEqual(first[0].pcurve, rebuilt[0].pcurve, 'Independent repair calls keep private mutable pcurves')
            assert.notEqual(first[0].domain, repeated[0].domain, 'Returned range arrays remain independently mutable')
        }
        assert.deepEqual(prepared.edgePcurves(-1), [])
    })
}

test('an owner walk shares repaired pcurves only within a fixed private traversal', () => {
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
        const { face, surface, settings } = context({ rotated: true, coneContinuation: true })
        const edges = face.bounds.flatMap((bound) => bound.edges)
        const owner = settings.edgeOwnerSamplingInputs.get(edges[0].id).find((entry) => entry.faceId === face.id)
        const walk = PeriodicOwnerWalk.begin(surface, settings)
        assert.ok(walk instanceof WeakMap)
        const first = PeriodicOwnerWalk.prepare(owner, 2 * Math.PI, settings, walk)
        assert.ok(Number.isFinite(first.anchor))
        // A repair can move a vertex. A walk that began before keeps its pcurves, a new one projects the edges again.
        edges[0].start = edges[0].start.slice()
        const changed = PeriodicOwnerWalk.prepare(owner, 2 * Math.PI, settings, PeriodicOwnerWalk.begin(surface, settings))
        assert.notEqual(changed, first)
        assert.deepEqual(changed.edgePcurves(edges[0].id), first.edgePcurves(edges[0].id))
        for (const edge of edges) {
            const occurrence = settings.edgeOwnerSamplingInputs.get(edge.id).find((entry) => entry.faceId === face.id)
            const retained = PeriodicOwnerWalk.prepare(occurrence, 2 * Math.PI, settings, walk)
            assert.equal(retained, first)
            const fresh = PeriodicOwnerWalk.prepare(occurrence, 2 * Math.PI, settings, PeriodicOwnerWalk.begin(surface, settings))
            assert.equal(fresh.anchor, retained.anchor)
            assert.deepEqual(fresh.edgePcurves(edge.id), retained.edgePcurves(edge.id))
        }
        for (const state of [{ storedPcurveProjectionCache: [] }, { periodicPcurveOccurrences: new Map() },
            { retainedPcurveEvaluations: new WeakMap() }, { sphericalProjectionContext: {} }, { onProgress: Boolean }]) {
            assert.equal(PeriodicOwnerWalk.begin(surface, { ...settings, ...state }), null)
        }
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(() => PeriodicOwnerWalk.begin(surface, settings)), null)
    }))
})
