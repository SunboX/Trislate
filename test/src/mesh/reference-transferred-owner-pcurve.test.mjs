import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { generatedWirePcurveCopies } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { RetainedOwnerPcurve } from '../../../src/brep/pcurves/retained-owner-pcurve.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

/** Creates independent geometry and a transfer-stage owner without source labels. */
function fixture(scale = 1, range = [-1, 2]) {
    const surface = {
        type: 'bspline_surface',
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
    const edge = { curve: { type: 'bspline_curve' }, transferredParameterRange: range.slice() }
    const pcurve = {
        type: 'bspline_curve',
        degree: 1,
        domain: [-1, 2],
        knotVector: [-1, -1, 2, 2],
        controlPoints: [
            [0, -0],
            [1, 1]
        ]
    }
    Object.defineProperty(pcurve, 'endpointLineProjectionState', {
        value: { probes: [[0, -0]] },
        configurable: true,
        writable: false
    })
    const retained = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], scale, surface).get(edge)
    edge.transferredOwnerPcurve = retained
    return { surface, edge, pcurve, settings: { lengthUnitScale: scale } }
}

test('transferred owner curves keep independent arrays and hidden projector descriptors across worker transport', () => {
    for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
        const { edge, pcurve, surface, settings } = fixture(scale)
        const expected = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
        pcurve.controlPoints[0][0] = 42
        assert.equal(expected.controlPoints[0][0], 0)
        for (const occurrence of [edge, structuredClone(edge)]) {
            const actual = RetainedOwnerPcurve.resolveOwnerPcurve(occurrence, settings, structuredClone(surface))
            assert.deepEqual(actual, expected)
            const descriptor = Object.getOwnPropertyDescriptor(actual, 'endpointLineProjectionState')
            assert.equal(descriptor.enumerable, false)
            assert.equal(descriptor.writable, false)
            assert.equal(descriptor.configurable, true)
            assert.equal(Object.is(descriptor.value.probes[0][1], -0), true)
            actual.controlPoints[0][0] = 91
            descriptor.value.probes[0][0] = 92
        }
        const again = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
        assert.equal(again.controlPoints[0][0], 0)
        assert.equal(again.endpointLineProjectionState.probes[0][0], 0)
    }
})

test('changed curve, support, units or face projection context reject a premature owner snapshot', () => {
    const { edge, surface, settings } = fixture()
    assert.ok(RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface))
    assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, { lengthUnitScale: 2 }, surface), null)
    assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, { ...settings, transferredPcurveContextInvalidated: true }, surface), null)
    assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve({ ...edge, curve: { ...edge.curve } }, settings, surface), null)
    surface.controlPoints[0][0][0] = 1
    assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface), null)
})

test('shared interval changes invalidate subsequent face projection walks, including signed zero and working copies', () => {
    for (const property of [
        'transferredParameterRange',
        'workingParameterRange',
        'workingParameterScale',
        'pcurveProjectionWorkingRange',
        'pcurveProjectionScale'
    ]) {
        const { edge } = fixture()
        assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange(edge), false)
        edge[property] = property.endsWith('Scale') ? 2 : [-1, 3]
        assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange(edge), true)
    }
    const { edge } = fixture()
    edge.transferredParameterRange = [-1, 2]
    assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange(edge), false)
    assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange({}), false)
    const signed = fixture(1, [-0, 2]).edge
    signed.transferredParameterRange = [0, 2]
    assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange(signed), true)
})

import { parseStep } from '../../../src/step/parser.mjs'

test('unadjusted and edited owner intervals preserve their exact transfer keys and property-read order', () => {
    const properties = [
        'transferredParameterRange',
        'workingParameterRange',
        'workingParameterScale',
        'pcurveProjectionWorkingRange',
        'pcurveProjectionScale'
    ]
    const { edge, pcurve, surface } = fixture()
    const metadata = new Array(5).fill(null)
    const reads = []
    for (const [index, property] of properties.entries()) {
        Object.defineProperty(edge, property, {
            configurable: true,
            /** @returns {unknown} Current override while recording this access in transfer order. */
            get() {
                reads.push(index)
                return metadata[index]
            }
        })
    }

    for (const range of [undefined, null, [-0, 1], Object.defineProperty([0, 1], 'units', { value: 'local' })]) {
        metadata[0] = range
        reads.length = 0
        const retained = RetainedOwnerPcurve.retainTransferredOwnerPcurves([{ edges: [edge], chains: [[{ pcurve }]] }], 1, surface).get(edge)
        assert.equal(retained.rangeKey, createExactDataKey(metadata.map((value) => value ?? null)))
        assert.deepEqual(reads, [0, 1, 2, 3, 4])
        edge.transferredOwnerPcurve = retained
        reads.length = 0
        assert.equal(RetainedOwnerPcurve.hasChangedOwnerProjectionRange(edge), false)
        assert.deepEqual(reads, [0, 1, 2, 3, 4])
    }
})

test('compiled private copy plans expire with descriptor ownership and never cache transported foreign records', () => {
    const { edge, surface, settings } = fixture()
    const entity = StepEntityLinker.link(
        parseStep("ISO-10303-21; HEADER; ENDSEC; DATA; #1=CARTESIAN_POINT('',(0.,0.,0.)); ENDSEC; END-ISO-10303-21;")
    ).entities.get(1)
    let inspections = 0
    const pcurve = edge.transferredOwnerPcurve.pcurve
    edge.transferredOwnerPcurve.pcurve = new Proxy(pcurve, {
        /** Counts layout compilation while preserving the original descriptor data. */
        ownKeys(target) {
            inspections++
            return Reflect.ownKeys(target)
        }
    })
    StepGeometryScope.withScope(() => {
        const owned = StepGeometryScope.resolveDescriptor('surface', entity, () => surface)
        const first = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, owned)
        first.controlPoints[0][0] = 27
        assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, owned).controlPoints[0][0], 0)
        assert.equal(inspections, 1)
        const foreign = { ...edge, transferredOwnerPcurve: { ...edge.transferredOwnerPcurve } }
        RetainedOwnerPcurve.resolveOwnerPcurve(foreign, settings, owned)
        pcurve.controlPoints[0][0] = 23
        assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(foreign, settings, owned).controlPoints[0][0], 23)
        assert.equal(inspections, 3)
    })
    StepGeometryScope.withScope(() => {
        const owned = StepGeometryScope.resolveDescriptor('surface', entity, () => surface)
        assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, owned).controlPoints[0][0], 23)
        assert.equal(inspections, 4)
    })
    pcurve.controlPoints[0][0] = 24
    assert.equal(RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface).controlPoints[0][0], 24)
})

test('an unobserved wire transfer shares the generated snapshot and preserves subsequent edits after exposure', () => {
    const entity = StepEntityLinker.link(
        parseStep("ISO-10303-21; HEADER; ENDSEC; DATA; #1=CARTESIAN_POINT('',(0.,0.,0.)); ENDSEC; END-ISO-10303-21;")
    ).entities.get(1)
    StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => PcurveCache.withScope(() => {
        const surface = StepGeometryScope.resolveDescriptor('surface', entity, () => ({ type: 'bspline_surface' }))
        const edge = { curve: { type: 'line', origin: [0, 0, 0], direction: [0, 1, 0] } }
        const copies = new WeakMap()
        const hidden = Object.freeze([Object.freeze([-0, 1]), Object.freeze([2, 3])])
        const curve = PcurveCache.resolveBsplinePcurve(edge.curve, surface, { [generatedWirePcurveCopies]: copies }, () => {
            const projection = { type: 'line', origin: [0, 1], direction: [0, 1], domain: [0, 2] }
            Object.defineProperty(projection, 'projectionEndpointUvs', { value: hidden })
            return projection
        })
        const captured = copies.get(curve)
        assert.equal(typeof captured, 'function')
        let reads = 0
        copies.set(curve, () => {
            reads += 1
            return captured()
        })
        const wire = { edges: [edge], chains: [[{ pcurve: curve }]] }
        const retained = RetainedOwnerPcurve.retainTransferredOwnerPcurves([wire], 1, surface, copies).get(edge)
        assert.equal(reads, 1)
        assert.notEqual(retained.pcurve.origin, curve.origin)
        assert.equal(Object.is(retained.pcurve.projectionEndpointUvs[0][0], -0), true)
        assert.deepEqual(Object.getOwnPropertyDescriptor(retained.pcurve, 'projectionEndpointUvs'),
            Object.getOwnPropertyDescriptor(curve, 'projectionEndpointUvs'))
        assert.notEqual(retained.pcurve.projectionEndpointUvs, hidden)
        // A replacement made by wire repair owns a different curve, even if it shares coefficient arrays.
        wire.chains[0][0].pcurve = { ...curve, origin: [4, 5] }
        const replaced = RetainedOwnerPcurve.retainTransferredOwnerPcurves([wire], 1, surface, copies).get(edge)
        assert.deepEqual(replaced.pcurve.origin, [4, 5])
        assert.equal(reads, 1)
        StepMeshingScope.exposeGeometry()
        wire.chains[0][0].pcurve = curve
        curve.origin[1] = -9
        const observed = RetainedOwnerPcurve.retainTransferredOwnerPcurves([wire], 1, surface, copies).get(edge)
        assert.deepEqual(observed.pcurve.origin, [0, -9])
        assert.equal(reads, 1)
    })))
})
