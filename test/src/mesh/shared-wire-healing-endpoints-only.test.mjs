import { buildSplineNeighbors } from './generated-trim-geometry.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SharedBsplineWireHealing } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'
import { BsplineSurfaceWire } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Builds fresh planar topology and meshing settings for a two-face B-spline subset sharing one edge.
 * @param {Uint8Array} bytes STEP subset bytes.
 * @returns {{faces: object[], settings: object}} Fresh faces and settings owning their own shared-wire context.
 */
function buildFaces(bytes) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const representation = [...document.entities.values()].find((entity) => entity.name === 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')
    const faces = PlanarTopology.build(document, representation, { fixPlanarIntersections: false }).faces
    const unit = StepUnits.resolveLength(document)
    const precision = StepUnits.resolveLengthPrecision(document, unit)
    const settings = buildMeshingSettings(faces, { linearDeflectionType: 'absolute_value', linearDeflection: 0.1 }, { ...unit, precision })
    return { faces, settings }
}

/**
 * Prepares every face's outer wire in face order with the supplied options.
 * @param {{faces: object[], settings: object}} model Fresh faces and settings.
 * @param {object} options Options forwarded to prepareBsplineSharedWireHealing.
 * @returns {object[]} Prepared wires in face order.
 */
function prepareAll(model, options) {
    return model.faces.map((face) =>
        SharedBsplineWireHealing.prepareBsplineSharedWireHealing(
            face.bounds[0].edges,
            model.settings,
            BsplineSurfaceWire.sampleRawPcurveChains,
            options
        )
    )
}

/**
 * Summarizes the observable endpoint contract of a prepared wire.
 * @param {object} wire Prepared shared wire.
 * @returns {{edgeIds: number[], endpoints: object[]}} Wire edge order and per-chain endpoint parameters, UVs and pcurve domains.
 */
function endpointSummary(wire) {
    return {
        edgeIds: wire.edges.map((edge) => edge.id),
        endpoints: wire.chains.map((chain) => ({
            first: { parameter: chain[0].parameter, uv: chain[0].uv },
            last: { parameter: chain.at(-1).parameter, uv: chain.at(-1).uv },
            domain: chain[0].pcurve?.domain ?? null
        }))
    }
}

/**
 * Summarizes the complete polygon of a prepared wire.
 * @param {object} wire Prepared shared wire.
 * @returns {object[][]} Per-chain parameter and UV lists.
 */
function polygonSummary(wire) {
    return wire.chains.map((chain) => chain.map((sample) => ({ parameter: sample.parameter, uv: sample.uv })))
}

/**
 * Runs an operation inside the private STEP meshing scope used by the importer.
 * @template T
 * @param {function(): T} operation Synchronous operation.
 * @returns {T} Operation result.
 */
function inPrivateScope(operation) {
    return StepMeshingScope.withPrivateStepMeshingInputs(() => StepGeometryScope.withScope(operation))
}

test('endpoints-only shared wire healing keeps wire order and pcurve endpoints of the full replay', async () => {
    const { bytes } = buildSplineNeighbors({ lengthPrecision: 0.03, speed: 2 })
    inPrivateScope(() => {
        const fullModel = buildFaces(bytes)
        const full = prepareAll(fullModel, {})
        const endpointModel = buildFaces(bytes)
        const endpoints = prepareAll(endpointModel, { endpointsOnly: true })
        assert.equal(full.length, 2)
        assert.ok(full.every((wire) => wire !== null))
        assert.ok(endpoints.every((wire) => wire !== null))
        for (const [index, wire] of endpoints.entries()) {
            assert.deepEqual(endpointSummary(wire), endpointSummary(full[index]))
            wire.chains.forEach((chain, chainIndex) => {
                assert.ok(chain.length >= 2)
                assert.ok(chain.length <= full[index].chains[chainIndex].length)
            })
        }
        // The private scope engages the endpoint sampler: some B-spline interval skips its interior nodes.
        assert.ok(
            endpoints.some((wire, index) =>
                wire.chains.some((chain, chainIndex) => chain.length === 2 && full[index].chains[chainIndex].length > 2)
            )
        )
        // A repeated endpoint request keeps identical pcurve objects on the shared context.
        const repeated = prepareAll(endpointModel, { endpointsOnly: true })
        for (const [index, wire] of repeated.entries()) {
            assert.deepEqual(endpointSummary(wire), endpointSummary(endpoints[index]))
            wire.chains.forEach((chain, chainIndex) => {
                assert.equal(chain[0].pcurve, endpoints[index].chains[chainIndex][0].pcurve)
            })
        }
        // A later full polygon request after an endpoint request returns the complete polygon.
        const later = prepareAll(endpointModel, {})
        for (const [index, wire] of later.entries()) {
            assert.deepEqual(endpointSummary(wire), endpointSummary(full[index]))
            assert.deepEqual(polygonSummary(wire), polygonSummary(full[index]))
            wire.chains.forEach((chain, chainIndex) => {
                assert.equal(chain[0].pcurve, endpoints[index].chains[chainIndex][0].pcurve)
            })
        }
    })
})

test('a deferred wire replay with healedPcurveEndpointsOnly matches the full replay order, source indices and pcurves', async () => {
    const { bytes } = buildSplineNeighbors({ lengthPrecision: 0.03, speed: 2 })
    inPrivateScope(() => {
        /**
         * Applies one face's outer wire without reference node allocation.
         * @param {{faces: object[], settings: object}} model Fresh faces and settings.
         * @param {object} face Face whose outer bound is replayed.
         * @param {boolean} endpointsOnly Whether only healed pcurves and their endpoints are requested.
         * @returns {object|null} Deferred wire replay with `edges` and `healedEdgeSampleChains`.
         */
        const replay = (model, face, endpointsOnly) =>
            BsplineSurfaceWire.sampleWireReplay(face.bounds[0], AnalyticGeometry.describeSurface(face.surface.entity), model.settings, {
                deferAllocation: true,
                healedPcurveEndpointsOnly: endpointsOnly,
                faceSameSense: face.sameSense,
                isOuterWire: true
            })
        /**
         * Summarizes the occurrence order and 2D curve endpoints a mesh repair consumer reads.
         * @param {object} wire Deferred wire replay.
         * @returns {object[]} Per-chain edge id, source index, pcurve domain and endpoint UVs in wire order.
         */
        const summary = (wire) =>
            wire.healedEdgeSampleChains.map((chain) => ({
                edgeId: wire.edges[chain.sourceIndex].id,
                sourceIndex: chain.sourceIndex,
                domain: chain.samples[0].pcurve?.domain ?? null,
                first: chain.samples[0].uv,
                last: chain.samples.at(-1).uv
            }))
        const fullModel = buildFaces(bytes)
        const full = fullModel.faces.map((face) => replay(fullModel, face, false))
        const endpointModel = buildFaces(bytes)
        const endpoints = endpointModel.faces.map((face) => replay(endpointModel, face, true))
        const later = endpointModel.faces.map((face) => replay(endpointModel, face, false))
        assert.ok(full.every((wire) => wire !== null))
        assert.ok(endpoints.every((wire) => wire !== null))
        for (const [index, wire] of endpoints.entries()) {
            assert.equal(wire.edges.length, full[index].edges.length)
            assert.deepEqual(summary(wire), summary(full[index]))
            // The endpoint chains carry the same retained 2D curve objects a later full replay reads.
            wire.healedEdgeSampleChains.forEach((chain, chainIndex) => {
                assert.equal(later[index].healedEdgeSampleChains[chainIndex].samples[0].pcurve, chain.samples[0].pcurve)
            })
            // The later full request still returns the complete polygon.
            assert.deepEqual(summary(later[index]), summary(full[index]))
            assert.deepEqual(later[index].classifierLoop, full[index].classifierLoop)
        }
    })
})
