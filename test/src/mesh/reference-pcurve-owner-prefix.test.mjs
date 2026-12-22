import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


for (const descending of [false, true]) {
    test(`later pcurve passes retain the original node-count prefix for ${descending ? 'descending' : 'ascending'} parameters`, () => {
        const circle = {
            type: 'circle',
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            zAxis: [0, 0, 1],
            radius: 1
        }
        const surface = { ...circle, type: 'cylinder' }
        const evaluation = { evaluateUv: (parameter) => [parameter, 0] }
        const initial = [0, Math.PI / 2, Math.PI]
        if (descending) initial.reverse()
        const firstPass = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(initial, circle, surface, {
            linearDeflection: 0.02
        }, { evaluation })
        assert.ok(firstPass.length > initial.length)
        const secondPass = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(firstPass, circle, surface, {
            linearDeflection: 0.005
        }, { evaluation, initialNodeCount: initial.length })
        // The finer probe divides only the first two current intervals. All later nodes
        // survive, including the unvisited tail past the original discretization prefix.
        const expected = [...firstPass, Math.PI / 32, 3 * Math.PI / 32].sort((left, right) => left - right)
        if (descending) expected.reverse()
        assert.deepEqual(secondPass, expected)
    })
}
