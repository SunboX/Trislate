import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'

/** Creates linked, asymmetric spline and analytic geometry without importing a source model. */
function geometry() {
    const points = []
    const net = Array.from({ length: 3 }, (_, u) =>
        Array.from({ length: 3 }, (_, v) => {
            const id = 1 + u * 3 + v
            points.push(`#${id}=CARTESIAN_POINT('',(${u * 1.3},${v * 0.7},${u * v * 0.09}));`)
            return `#${id}`
        })
    )
    const source = `ISO-10303-21; HEADER; ENDSEC; DATA;
        ${points.join('\n')}
        #20=DIRECTION('',(0.,0.,1.));
        #21=DIRECTION('',(1.,0.,0.));
        #22=AXIS2_PLACEMENT_3D('',#1,#20,#21);
        #30=B_SPLINE_CURVE_WITH_KNOTS('',2,(#1,#5,#9),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
        #40=B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${net.map((row) => `(${row.join(',')})`).join(',')}),
            .UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.);
        #41=SURFACE_OF_REVOLUTION('',#30,#22);
        #42=CONICAL_SURFACE('',#22,1.7,30.);
        ENDSEC; END-ISO-10303-21;`
    return StepEntityLinker.link(parseStep(source)).entities
}

test('mesh consumers reuse exact read-only spline geometry without sharing standalone descriptor ownership', () => {
    const entities = geometry()
    const curve = entities.get(30)
    const surface = entities.get(40)
    const expectedCurve = AnalyticGeometry.describeCurve(curve)
    const expectedSurface = AnalyticGeometry.describeSurface(surface)
    let ownedCurve
    let ownedSurface
    withMeshEvaluationScope(() => {
        ownedCurve = AnalyticGeometry.describeCurve(curve)
        ownedSurface = AnalyticGeometry.describeSurface(surface)
        assert.deepEqual(ownedCurve, expectedCurve)
        assert.deepEqual(ownedSurface, expectedSurface)
        assert.equal(AnalyticGeometry.describeCurve({ ...curve }), ownedCurve)
        assert.equal(
            withMeshEvaluationScope(() => AnalyticGeometry.describeSurface({ ...surface })),
            ownedSurface
        )
        const revolution = AnalyticGeometry.describeSurface(entities.get(41))
        assert.equal(revolution.basisCurve, ownedCurve, 'the support retains its converted basis geometry')
    })
    assert.notEqual(AnalyticGeometry.describeCurve(curve), ownedCurve)
    const independent = AnalyticGeometry.describeSurface(surface)
    assert.notEqual(independent, ownedSurface)
    independent.controlPoints[1][1][2] = 123
    expectedCurve.controlPoints[0][0] = 456
    assert.deepEqual(AnalyticGeometry.describeSurface(surface), ownedSurface)
    assert.deepEqual(AnalyticGeometry.describeCurve(curve), ownedCurve)
    entities.get(5).linkedArgs[1][2] = -0.27
    assert.equal(AnalyticGeometry.describeSurface(surface).controlPoints[1][1][2], -0.27, 'standalone conversion observes edited STEP input')
})

test('one STEP definition keeps independent converted geometry and failed conversions for each descriptor kind', () => {
    const entity = geometry().get(30)
    const converted = { type: 'bspline_curve' }
    const pcurve = { type: 'bspline_curve', dimension: 2 }
    for (const failed of [null, undefined]) {
        StepGeometryScope.withScope(() => {
            assert.equal(StepGeometryScope.resolveDescriptor('curve', entity, () => converted), converted)
            assert.equal(StepGeometryScope.resolveDescriptor('surface', entity, () => failed), failed)
            assert.equal(StepGeometryScope.resolveDescriptor('pcurve', entity, () => pcurve), pcurve)
            for (const source of [entity, { ...entity }, entity]) {
                assert.equal(StepGeometryScope.resolveDescriptor('curve', source, () => assert.fail('C3D rebuilt')), converted)
                assert.equal(StepGeometryScope.resolveDescriptor('surface', source, () => assert.fail('failed support retried')), failed)
                assert.equal(StepGeometryScope.resolveDescriptor('pcurve', source, () => assert.fail('2D curve rebuilt')), pcurve)
            }
        })
    }
})

test('reference transfer wrappers retain their own units, flags and converted geometry', () => {
    const entities = geometry()
    const surface = entities.get(40)
    const cone = entities.get(42)
    StepGeometryScope.withScope(() => {
        const bare = AnalyticGeometry.describeSurface(surface)
        const face = AnalyticGeometry.describeSurface(AnalyticGeometry.markSurfaceForFaceTransfer(surface, 1))
        const scaledFace = AnalyticGeometry.describeSurface(AnalyticGeometry.markSurfaceForFaceTransfer(surface, 25.4))
        assert.deepEqual(face, bare)
        assert.notEqual(face, bare)
        assert.notEqual(scaledFace, face)
        assert.equal(AnalyticGeometry.describeSurface(AnalyticGeometry.markSurfaceForFaceTransfer(surface, 25.4)), scaledFace)
        const degrees = AnalyticGeometry.describeSurface({ ...cone, planeAngleUnitScale: Math.PI / 180 })
        const radians = AnalyticGeometry.describeSurface({ ...cone, planeAngleUnitScale: 1 })
        assert.equal(degrees.semiAngle, 30 * (Math.PI / 180))
        assert.equal(radians.semiAngle, 30)
        assert.notEqual(degrees, radians)
        let calls = 0
        /** Exposes exact wrapper identity without changing geometry arithmetic. */
        const build = () => ({ call: ++calls })
        const first = StepGeometryScope.resolveDescriptor('surface', { ...surface, scale: 0 }, build)
        const negativeZero = StepGeometryScope.resolveDescriptor('surface', { ...surface, scale: -0 }, build)
        assert.notEqual(first, negativeZero)
        assert.equal(StepGeometryScope.resolveDescriptor('surface', { ...surface, scale: 0 }, build), first)
        const missing = StepGeometryScope.resolveDescriptor('surface', surface, build)
        assert.notEqual(StepGeometryScope.resolveDescriptor('surface', { ...surface, extra: undefined }, build), missing)
        assert.notEqual(AnalyticGeometry.describeSurface(geometry().get(40)), bare, 'separate linked definitions never alias by STEP ID')
    })
})

test('foreign entities, accessors and copied worker arguments keep ordinary conversion semantics', () => {
    const surface = geometry().get(40)
    let calls = 0
    let getterCalls = 0
    /** Counts uncached conversions without inspecting extra metadata. */
    const build = () => ({ call: ++calls })
    const accessor = { ...surface }
    Object.defineProperty(accessor, 'foreign', {
        get() {
            getterCalls += 1
        }
    })
    const inherited = Object.assign(Object.create({ foreign: true }), surface)
    StepGeometryScope.withScope(() => {
        for (const entity of [structuredClone(surface), accessor, inherited, { ...surface, toJSON() {} }]) {
            const first = StepGeometryScope.resolveDescriptor('surface', entity, build)
            assert.notEqual(StepGeometryScope.resolveDescriptor('surface', entity, build), first)
        }
        assert.equal(calls, 8)
        assert.equal(getterCalls, 0, 'ownership checks do not execute foreign getters')
    })
})

test('descriptor scopes clear on exceptions and before an asynchronous continuation', async () => {
    const surface = geometry().get(40)
    let owned
    assert.throws(
        () =>
            StepGeometryScope.withScope(() => {
                owned = AnalyticGeometry.describeSurface(surface)
                throw new Error('stop')
            }),
        /stop/
    )
    assert.notEqual(AnalyticGeometry.describeSurface(surface), owned)
    await StepGeometryScope.withScope(async () => {
        const first = AnalyticGeometry.describeSurface(surface)
        assert.equal(
            StepGeometryScope.withScope(() => AnalyticGeometry.describeSurface(surface)),
            first
        )
        await Promise.resolve()
        assert.notEqual(AnalyticGeometry.describeSurface(surface), first)
        assert.notEqual(AnalyticGeometry.describeSurface(surface), AnalyticGeometry.describeSurface(surface))
    })
})
