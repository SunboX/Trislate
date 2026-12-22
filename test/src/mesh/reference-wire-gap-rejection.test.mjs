import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveWireHealing } from '../../../src/mesh/sampler/pcurves/wire-healing.mjs'
import { insertDegeneratedSurfaceWireEdges } from '../../../src/mesh/sampler/wires/degenerated-surface-wire-edges.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Runs one synchronous check on importer-owned STEP descriptors.
 * @param {() => void} operation Check that may expose the wire or inspect deferred projections.
 * @returns {void}
 */
function withPrivateTransfer(operation) {
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(operation))
}

/**
 * Builds a pair of opposed seam occurrences whose only nonzero UV gap is at the shared end.
 * @param {number} gap V distance across the second vertex.
 * @returns {{edges: object[], chains: {position: number[], uv: number[]}[][],
 *     settings: {modelPrecision: number, closedPcurveEdgeIds: Set<number>, vertexToleranceById: Map<number, number>}}}
 *     Fresh wire with isolated source-unit vertex tolerances.
 */
function seamWire(gap) {
    const start = [0, 0, 0]
    const end = [1, 0, 0]
    const edges = [
        { id: 1, startVertexId: 1, endVertexId: 2, start, end },
        { id: 2, startVertexId: 2, endVertexId: 1, start: end, end: start }
    ]
    const chains = [
        [
            { position: start, uv: [0, 0] },
            { position: end, uv: [1, gap] }
        ],
        [
            { position: end, uv: [1, 0] },
            { position: start, uv: [0, 0] }
        ]
    ]
    const settings = { modelPrecision: 1e-3, closedPcurveEdgeIds: new Set([1]), vertexToleranceById: new Map() }
    return { edges, chains, settings }
}

test('wire gap detection retains the exact resolution threshold and the observed projection path', async (context) => {
    const loader = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(loader)({ print: () => {}, printErr: () => {} })
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [[[0, 0, 0], [0, 2, 0]], [[1, 0, 0], [1, 2, 0]]]
    }
    const resolution = reference.TraceBSplineSurfaceNewton({
        surface: {
            uDegree: 1,
            vDegree: 1,
            uKnots: [0, 1],
            vKnots: [0, 1],
            uMultiplicities: [2, 2],
            vMultiplicities: [2, 2],
            controlPoints: surface.controlPoints
        },
        point: [0, 0, 0],
        seedUv: [0.5, 0.5],
        precision: 1e-7,
        traceResolution: true
    })
    assert.equal(resolution.success, true)
    const threshold = 2 * Math.max(resolution.uResolution, resolution.vResolution)
    const describe = context.mock.method(AnalyticGeometry, 'describeCurve')
    withPrivateTransfer(() => {
        const owner = StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, () => surface)
        for (const gap of [0, threshold * (1 - Number.EPSILON), threshold, threshold * 2]) {
            const { edges, chains, settings } = seamWire(gap)
            const before = describe.mock.callCount()
            const fixed = PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, owner, settings)
            assert.equal(fixed.insertedJunctionCount, 0)
            assert.equal(fixed.fixedJunctionCount, 0)
            assert.equal(settings.vertexToleranceById.has(2), gap >= threshold)
            assert.equal(describe.mock.callCount() > before, gap >= threshold)
        }
        const raised = seamWire(threshold * 2)
        raised.settings.vertexToleranceById.set(2, 1e-5)
        PcurveWireHealing.fixOrderedLackingPcurveJunctions(raised.chains, raised.edges, owner, raised.settings)
        assert.equal(raised.settings.vertexToleranceById.get(2), 1e-5)
        StepMeshingScope.exposeGeometry()
        const { edges, chains, settings } = seamWire(0)
        const before = describe.mock.callCount()
        PcurveWireHealing.fixOrderedLackingPcurveJunctions(chains, edges, owner, settings)
        assert.ok(describe.mock.callCount() > before)
    })
})

test('wire degeneracy check rejects the cone resolution boundary and keeps explicit projection outputs observable', (context) => {
    const describe = context.mock.method(AnalyticGeometry, 'describeCurve')
    withPrivateTransfer(() => {
        const entity = { linkedArgs: retainLinkedStepArguments([]) }
        const surface = StepGeometryScope.resolveDescriptor('surface', entity, () => ({ type: 'cone' }))
        const { edges, chains, settings } = seamWire(0.002)
        const scaled = { ...settings, lengthUnitScale: 2 }
        const result = insertDegeneratedSurfaceWireEdges(edges, chains, surface, scaled)
        assert.equal(result.insertedCount, 0)
        assert.equal(describe.mock.callCount(), 0)
        const observed = insertDegeneratedSurfaceWireEdges(edges, chains, surface, { ...scaled, surfaceProjectionResult: {} })
        assert.deepEqual(observed, result)
        assert.ok(describe.mock.callCount() > 0)
    })
})
