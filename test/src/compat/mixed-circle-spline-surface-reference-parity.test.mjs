import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { sampleBsplineTrimControlReplay } from '../../../src/mesh/sampler/bspline/trim-control-replay.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Creates a B-spline support trimmed by three circles and a separate B-spline curve.
 * @param {number} scale Uniform geometric scale.
 * @returns {Uint8Array} Code-owned STEP fixture.
 */
function buildMixedCircleSplineSurface(scale) {
    const points = [[-1, 0, 0], [1, 0, 0], [1, -1, 0], [-1, -1, 0]].map((point) => point.map((value) => value * scale))
    const normal = [0, 0, -1]
    const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]], {
        edgeCurves: [
            { type: 'circle', center: [0, 0, 0], radius: scale, xAxis: [-1, 0, 0], zAxis: normal },
            { type: 'circle', center: [scale, -0.5 * scale, 0], radius: 0.5 * scale, xAxis: [0, 1, 0], zAxis: normal },
            { type: 'circle', center: [0, -scale, 0], radius: scale, xAxis: [1, 0, 0], zAxis: normal },
            { type: 'bspline', poles: [[-scale, -scale, 0], [-1.3 * scale, -0.5 * scale, 0], [-scale, 0, 0]] }
        ]
    })
    let source = new TextDecoder().decode(bytes)
    const maximumId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const ids = [1, 2, 3, 4].map((offset) => `#${maximumId + offset}`)
    const plane = /#(\d+)=PLANE\('',#\d+\);/
    assert.match(source, plane)
    source = source.replace(
        plane,
        (_, id) =>
            `#${id}=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${ids[0]},${ids[1]}),(${ids[2]},${ids[3]})),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);`
    )
    const poles = [[-3, -3, 0], [-3, 3, 0], [3, -3, 0], [3, 3, 0]]
        .map((point, index) => `${ids[index]}=CARTESIAN_POINT('',(${point.map((value) => value * scale).join(',')}));`)
        .join('\n')
    return new TextEncoder().encode(source.replace('ENDSEC;\nEND-ISO-10303-21;', `${poles}\nENDSEC;\nEND-ISO-10303-21;`))
}

test('direct B-spline replay accepts arbitrary mixed boundary edge counts', () => {
    const bytes = buildMixedCircleSplineSurface(0.7)
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(linked)
    const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
    const faces = PlanarTopology.build(linked, node.representation).faces
    const face = faces[0]
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    const settings = buildMeshingSettings(faces, null, semantic.units.length)
    const sample = sampleBsplineTrimControlReplay(face, surface, settings)
    const reference = referenceBuild.ReadStepFile(bytes, null)
    assert.equal(reference.success, true)
    assert.deepStrictEqual(sample.positions.flat(), reference.meshes[0].attributes.position.array)
    assert.deepStrictEqual(sample.indices, reference.meshes[0].index.array)
})

for (const scale of [0.7, 2.1]) {
    for (const parameters of [null, { angularDeflection: 0.37 }, { linearUnit: 'foot' }]) {
        test(`mixed circular and B-spline trims match the reference: ${JSON.stringify({ scale, parameters })}`, async () => {
            const bytes = buildMixedCircleSplineSurface(scale)
            const actual = await ReadStepFile(bytes, parameters)
            const expected = referenceBuild.ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(actual, expected)
        })
    }
}
