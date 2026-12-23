import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadBrepFile, SolidModel } from '../../../src/brep/exchange/reader.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { ReadIgesFile } from '../../../src/iges/reader.mjs'
import { buildBrepFixture } from '../../helpers/brep.mjs'
import { buildIgesFixture, buildIgesTetrahedron } from '../../helpers/iges.mjs'

const cylinder = { radius: 2, height: 7 }
const placements = [null, [8, 0, 0], [0, 9, 0, 1]]

for (const [name, read, bytes, surfaces] of [
    ['a BREP box', ReadBrepFile, buildBrepFixture({ placements }), 6],
    ['a BREP cylinder', ReadBrepFile, buildBrepFixture({ cylinder, placements }), 3],
    ['an IGES shell', ReadIgesFile, buildIgesFixture(), 6],
    ['an IGES block', ReadIgesFile, buildIgesFixture({ block: true }), 6],
    ['an IGES tetrahedron', ReadIgesFile, buildIgesTetrahedron(), 4]
]) {
    test(`${name} converts each curve and surface once without a change of its mesh`, async (t) => {
        const resolve = StepGeometryScope.resolveDescriptor
        /** @type {Map<object, {kind: string, requests: number, conversions: number}>} */
        const records = new Map()
        const observer = t.mock.method(StepGeometryScope, 'resolveDescriptor', (kind, entity, build) => {
            // The transfer wraps records in new objects, which keep the list of the arguments.
            const owner = entity?.linkedArgs
            if (!owner) {
                return resolve(kind, entity, build)
            }
            if (!records.has(owner)) {
                records.set(owner, { kind, requests: 0, conversions: 0 })
            }
            const record = records.get(owner)
            record.requests += 1
            return resolve(kind, entity, (value) => {
                record.conversions += 1
                return build(value)
            })
        })
        const shared = await read(bytes, null)
        assert.equal(shared.success, true)
        const uses = [...records.values()]
        assert.equal(uses.filter(({ kind }) => kind === 'surface').length, surfaces)
        assert.ok(uses.some(({ kind }) => kind === 'curve'))
        for (const { kind, requests, conversions } of uses) {
            assert.ok(requests > 1, kind)
            assert.equal(conversions, 1, `${conversions} conversions of a ${kind} for ${requests} requests`)
        }

        observer.mock.mockImplementation((kind, entity, build) => build(entity))
        assert.deepEqual(await read(bytes, null), shared)
    })
}

test('a polynomial and a rational spline of a solid model have one description per operation', () => {
    const model = new SolidModel()
    const poles = [
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0]
    ].map((place) => model.point(place))
    const net = [2, poles, '.UNSPECIFIED.', '.F.', '.F.']
    const knots = [[3, 3], [0, 1], '.UNSPECIFIED.']
    const polynomial = model.entity('B_SPLINE_CURVE_WITH_KNOTS', '', ...net, ...knots)
    const rational = model.complex([
        model.entity('B_SPLINE_CURVE', ...net),
        model.entity('B_SPLINE_CURVE_WITH_KNOTS', ...knots),
        model.entity('RATIONAL_B_SPLINE_CURVE', [1, Math.SQRT1_2, 1])
    ])
    const [first, second] = [0, 1].map(() =>
        StepGeometryScope.withScope(() =>
            [polynomial, rational].map((curve) => {
                const description = AnalyticGeometry.describeCurve(curve)
                assert.equal(description.type, 'bspline_curve')
                assert.strictEqual(AnalyticGeometry.describeCurve(curve), description)
                assert.strictEqual(AnalyticGeometry.describeCurve({ ...curve }), description)
                return description
            })
        )
    )
    assert.notStrictEqual(first[0], first[1])
    assert.deepEqual([first[0].weights ?? null, [...first[1].weights]], [null, [1, Math.SQRT1_2, 1]])
    // A description never outlives its operation.
    first.forEach((description, index) => {
        assert.notStrictEqual(second[index], description)
        assert.deepEqual(second[index], description)
    })
})
