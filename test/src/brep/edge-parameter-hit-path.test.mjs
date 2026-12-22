import assert from 'node:assert/strict'
import test from 'node:test'

import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/**
 * Supplies a fresh linked STEP entity that can own one synthetic descriptor.
 * @returns {object} Linked STEP B-spline entity.
 */
function ownerEntity() {
    return StepEntityLinker.link(
        parseStep(`ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));
        #2=CARTESIAN_POINT('',(2.,0.,0.));
        #3=B_SPLINE_CURVE_WITH_KNOTS('',1,(#1,#2),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.);
        ENDSEC; END-ISO-10303-21;`)
    ).entities.get(3)
}

/**
 * Creates a clamped curve whose interior projections need the iterative solver.
 * @param {number} [degree=3] Polynomial degree, 1 or 3.
 * @returns {object} B-spline descriptor in document units.
 */
function curveGeometry(degree = 3) {
    if (degree === 1) {
        return {
            type: 'bspline_curve',
            degree: 1,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [2, 2],
            knotVector: [0, 0, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [2, 0, 0]
            ]
        }
    }
    return {
        type: 'bspline_curve',
        degree: 3,
        domain: [0, 2],
        knots: [0, 1, 2],
        multiplicities: [4, 1, 4],
        knotVector: [0, 0, 0, 0, 1, 2, 2, 2, 2],
        controlPoints: [
            [0, 0, 0],
            [0.5, 0.4, 0],
            [1.2, 0.5, 0.1],
            [1.6, -0.2, 0.2],
            [2, 0, 0]
        ]
    }
}

/**
 * Runs an operation while the given descriptors are owned by one private serial STEP transfer.
 * @template T
 * @param {object[]} descriptors Read-only descriptors to own in one geometry scope.
 * @param {function(): T} operation Transfer operation.
 * @returns {T} Operation result.
 */
function withPrivateDescriptors(descriptors, operation) {
    return StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() => {
            for (const descriptor of descriptors) {
                StepGeometryScope.resolveDescriptor('curve', ownerEntity(), () => descriptor)
            }
            return operation()
        })
    )
}

/**
 * Projects with a fresh public cache outside any private scope, the reference for every hit path.
 * @param {object} curve Curve descriptor.
 * @param {number[]} point Projection target.
 * @param {object} [options={}] Scale and precision.
 * @returns {number|null} Cold-solved parameter.
 */
function coldProjection(curve, point, options = {}) {
    return StepEdgeParameters.projectStepBsplineEdgeParameter(structuredClone(curve), point.slice(), {
        ...options,
        stepEdgeParameterCache: new Map()
    })
}

const POINTS = [
    [0, 0, 0],
    [-0, 0, 0],
    [0, -0, -0],
    [2, 0, 0],
    [1, 0.3, 0.05],
    [0.4, 0.25, 0],
    [1.7, -0.1, 0.15]
]

test('caller cache entries keep precedence on public and private keys, including a retained undefined', () => {
    for (const privateInput of [false, true]) {
        const curve = curveGeometry()
        const settings = { lengthUnitScale: 1000, modelPrecision: 1e-7, stepEdgeParameterCache: new Map() }
        const point = [1, 0.3, 0.05]
        const run = (operation) => (privateInput ? withPrivateDescriptors([curve], operation) : operation())
        run(() => {
            const expected = coldProjection(curve, point, settings)
            assert.ok(Number.isFinite(expected))
            assert.ok(Object.is(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), expected))
            const cache = settings.stepEdgeParameterCache
            assert.equal(cache.size, 1)
            const [key] = cache.keys()
            cache.set(key, -7)
            assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), -7)
            cache.set(key, undefined)
            assert.equal(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), undefined)
            assert.equal(cache.size, 1)
            cache.delete(key)
            // A missing entry is answered again: from the retained transfer record privately, by solving publicly.
            assert.ok(Object.is(StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings), expected))
            assert.ok(Object.is(cache.get(key), expected))
        })
    }
})

test('private transfer records follow point values, signed zeros and settings like cold solves', () => {
    for (const degree of [1, 3]) {
        const curve = curveGeometry(degree)
        withPrivateDescriptors([curve], () => {
            // Frozen options cannot receive a cache, so every repeat goes through the private transfer record.
            const frozen = Object.freeze({ lengthUnitScale: 1000, modelPrecision: 1e-7 })
            const point = [0, 0, 0]
            for (const values of [...POINTS, ...POINTS.toReversed()]) {
                point[0] = values[0]
                point[1] = values[1]
                point[2] = values[2]
                for (let repeat = 0; repeat < 2; repeat += 1) {
                    const actual = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, frozen)
                    assert.ok(
                        Object.is(actual, coldProjection(curve, values, frozen)),
                        `degree ${degree}, point ${values.map((value) => (Object.is(value, -0) ? '-0' : value))}`
                    )
                }
            }
            for (const options of [
                Object.freeze({ lengthUnitScale: 1 }),
                Object.freeze({ lengthUnitScale: 25.4, modelPrecision: 1e-5 }),
                frozen
            ]) {
                const values = [1.7, -0.1, 0.15]
                assert.ok(
                    Object.is(
                        StepEdgeParameters.projectStepBsplineEdgeParameter(curve, values, options),
                        coldProjection(curve, values, options)
                    )
                )
            }
        })
    }
})

test('projection outside a private scope bypasses caches without changing the result', () => {
    const curve = curveGeometry()
    const settings = { lengthUnitScale: 1000, modelPrecision: 1e-7, stepEdgeParameterCache: new Map() }
    const outside = POINTS.map((point) =>
        StepEdgeParameters.projectGeometricBsplineCurve(structuredClone(curve), point, settings)
    )
    const inside = withPrivateDescriptors([curve], () =>
        POINTS.map((point) => StepEdgeParameters.projectGeometricBsplineCurve(curve, point, settings))
    )
    assert.deepStrictEqual(inside, outside)
    assert.equal(settings.stepEdgeParameterCache.size, 0)
})

test('remembered private geometry state follows owners, working surfaces and import lifetimes', () => {
    const first = curveGeometry()
    const second = curveGeometry(1)
    let firstState
    withPrivateDescriptors([first, second], () => {
        firstState = StepMeshingScope.getPrivateStepGeometryState(first)
        assert.ok(firstState)
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), firstState)
        const secondState = StepMeshingScope.getPrivateStepGeometryState(second)
        assert.notEqual(secondState, firstState)
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), firstState)
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(second), secondState)
        assert.equal(StepMeshingScope.getPrivateStepGeometryState({}), null, 'a foreign object has no state')
        // Suspension hides the state; restoring the import finds the same record again.
        assert.equal(
            StepMeshingScope.withoutPrivateStepMeshingInputs(() => StepMeshingScope.getPrivateStepGeometryState(first)),
            null
        )
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), firstState)
        // A working-surface record for the last queried object replaces its map entry.
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(second), secondState)
        StepMeshingScope.recordWorkingSurface(first, second)
        const recorded = StepMeshingScope.getPrivateStepGeometryState(second)
        assert.notEqual(recorded, secondState)
        assert.equal(recorded.source, first)
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(second), recorded)
    })
    // A later geometry scope of the same import owns the descriptor under a new owner and gets a new state.
    StepMeshingScope.withPrivateStepMeshingInputs(() => {
        let earlier
        StepGeometryScope.withScope(() => {
            StepGeometryScope.resolveDescriptor('curve', ownerEntity(), () => first)
            earlier = StepMeshingScope.getPrivateStepGeometryState(first)
            assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), earlier)
        })
        assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), null, 'no owner between geometry scopes')
        StepGeometryScope.withScope(() => {
            StepGeometryScope.resolveDescriptor('curve', ownerEntity(), () => first)
            const reowned = StepMeshingScope.getPrivateStepGeometryState(first)
            assert.ok(reowned)
            assert.notEqual(reowned, earlier)
            assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), reowned)
        })
    })
    assert.equal(StepMeshingScope.getPrivateStepGeometryState(first), null, 'no state after the import ends')
    withPrivateDescriptors([first], () => {
        const next = StepMeshingScope.getPrivateStepGeometryState(first)
        assert.ok(next)
        assert.notEqual(next, firstState, 'a later import starts with fresh state')
    })
})
