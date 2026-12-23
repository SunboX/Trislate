import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Adds an isolated line with independently supplied Cartesian and numeric trims. */
function createTrimmedAuxiliaryFixture({ origin, direction, magnitude, domain, master, composite = false }) {
    const radius = 2.7
    let source = new TextDecoder().decode(createPlanarWireFixture(
        [[radius, 0, 0], [0, radius, 0], [0, 0, 0]], [[0, 1, 2]],
        { edgeCurves: { 0: { type: 'circle', center: [0, 0, 0], radius } }, auxiliaryCurves: [{ type: 'line', origin, direction, magnitude, domain }] }
    ).bytes)
    const size = Math.sqrt(direction.reduce((sum, value) => sum + value * value, 0))
    let id = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const records = domain.map((parameter) => {
        const reference = `#${++id}`
        const point = origin.map((value, axis) => value + parameter * magnitude * direction[axis] / size)
        return { reference, record: `${reference}=CARTESIAN_POINT('',(${point.join(',')}));` }
    })
    source = source.replace(/TRIMMED_CURVE\('',(#\d+),\([^)]+\),\([^)]+\),\.T\.,\.PARAMETER\.\)/,
        (_, basis) => `TRIMMED_CURVE('',${basis},(${records[0].reference},PARAMETER_VALUE(${domain[0]})),(${records[1].reference},PARAMETER_VALUE(${domain[1]})),.T.,.${master}.)`)
    const additions = records.map((entry) => entry.record)
    if (composite) {
        const curve = /#(\d+)=TRIMMED_CURVE/.exec(source)[1]
        const segment = `#${++id}`
        const wire = `#${++id}`
        additions.push(`${segment}=COMPOSITE_CURVE_SEGMENT(.CONTINUOUS.,.F.,#${curve});`)
        additions.push(`${wire}=COMPOSITE_CURVE('',(${segment}),.U.);`)
        source = source.replace(`GEOMETRIC_SET('',(#${curve}))`, `GEOMETRIC_SET('',(${wire}))`)
    }
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${additions.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

test('Cartesian auxiliary line trims contribute their reference transferred bounds to meshing', async (context) => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { origin: [-17, -23, 4], direction: [0.3, 1, 0.4], magnitude: 3.1, domain: [-2, 11], master: 'CARTESIAN', composite: true },
        { origin: [13, -7, -2], direction: [-0.2, 0.7, 1], magnitude: 2.3, domain: [-4, 13], master: 'UNSPECIFIED' }
    ]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const bytes = createTrimmedAuxiliaryFixture(descriptor)
                const parameters = { linearUnit }
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), referenceBuild.ReadStepFile(bytes, parameters), { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
