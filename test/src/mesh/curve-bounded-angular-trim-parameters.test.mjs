import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { TransferredEdgeRange } from '../../../src/brep/transfer/transferred-edge-parameter-range.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'

test('curve-bounded angular trims retain the declared conversion factor independently of trim magnitude', async () => {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(buildCurveBoundedAnalyticFixture())))
    const entities = [...linked.entities.values()]
    const trim = entities.find((entry) => entry.name === 'TRIMMED_CURVE')
    const representation = entities.find((entry) => entry.name === 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION')
    for (const { values, scale, expected } of [
        { values: [1, 3], scale: 0.03, expected: [0.03, 0.09] },
        { values: [0, 180], scale: 0.01745329251994, expected: [0, 3.1415926535892] },
        { values: [0.2, 0.7], scale: 1, expected: [0.2, 0.7] }
    ]) {
        trim.linkedArgs[2] = [values[0]]
        trim.linkedArgs[3] = [values[1]]
        StepUnits.applyPlaneAngleToGeometry(linked, { scale })
        const { faces } = PlanarTopology.build(linked, representation)
        const edge = faces[0].bounds[0].edges[0]
        assert.deepEqual(TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve'), expected)
        // The retained interval belongs to the curve. Later vertex healing must not
        // reconstruct it by projecting an endpoint back onto that curve.
        edge.start[0] += 1e-4
        assert.deepEqual(TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve'), expected)
    }
})
