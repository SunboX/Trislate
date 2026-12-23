import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Builds a trimmed planar face located by a general STEP Cartesian similarity. */
function scaledPlanarFixture(factor, reverse) {
    const vertices = [[-2.4, 0.3, 0], [1.7, 0.3, 0], [1.7, 1.91, 0], [-2.4, 1.91, 0]]
    const fixture = createPlanarWireFixture(vertices, [[0, 1, 2, 3]], {
        edgeCurves: [{ type: 'bspline', poles: [vertices[0], [-0.63, -1.71, 0], vertices[1]] }],
        reverseLineCurves: reverse, lineParameterOffset: reverse ? 2.4 : 0, faceSameSense: !reverse
    })
    if (factor === null) return fixture
    const bytes = buildRepeatedStepInstanceFixture(fixture.bytes, [{ origin: [-7.3, 1.1, 2], zAxis: [0, 0, 1], xAxis: [0.8, 0.6, 0] }])
    const text = new TextDecoder().decode(bytes)
    let id = Math.max(...Array.from(text.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    const records = []
    /** Appends a coordinate definition and returns its STEP reference. */
    function coordinates(kind, vector) {
        const reference = '#' + ++id
        records.push(reference + '=' + kind + "('',(" + vector.join(',') + '));')
        return reference
    }
    const x = coordinates('DIRECTION', [1, 0.3, -0.2])
    const y = coordinates('DIRECTION', [-0.7, 1, 0.3])
    const z = coordinates('DIRECTION', [0.13, -0.27, 1])
    const origin = coordinates('CARTESIAN_POINT', [1.2, -2, 0.7])
    const operator = "CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',''," + [x, y, origin, factor, z].join(',') + ')'
    const located = text.replace(/ITEM_DEFINED_TRANSFORMATION\([^;]+/, operator)
    const data = located.replace('ENDSEC;\nEND-ISO', records.join('\n') + '\nENDSEC;\nEND-ISO')
    return { faceId: fixture.faceId, bytes: new TextEncoder().encode(data) }
}

/** Reads the planar mesher's ordinary boundary registration and its reference working range metric. */
async function tracePlanarWire(bytes, faceId, settings) {
    const savedFace = process.env.TRACE_CAD_PLANAR_WIRE_FACE
    const original = console.error
    let wire
    try {
        process.env.TRACE_CAD_PLANAR_WIRE_FACE = String(faceId)
        console.error = (tag, data, ...rest) => {
            if (tag === 'TRACE_PLANAR_WIRE') wire = JSON.parse(data)
            else if (tag !== 'TRACE_PLANAR_WIRE_INPUT') original(tag, data, ...rest)
        }
        return { result: await ReadStepFile(bytes, settings), wire }
    } finally {
        console.error = original
        if (savedFace === undefined) delete process.env.TRACE_CAD_PLANAR_WIRE_FACE
        else process.env.TRACE_CAD_PLANAR_WIRE_FACE = savedFace
    }
}

test('located plane lines use their reference polygon parameters after wire ordering', async () => {
    const require = createRequire(import.meta.url)
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const stock = await require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    for (const [factor, reversed] of [[0.37, false], [-0.34, true], [17, false], [1, true], [null, false]]) {
        const { bytes, faceId } = scaledPlanarFixture(factor, reversed)
        for (const linearUnit of ['millimeter', 'inch']) {
            const settings = { linearUnit }
            const { result, wire } = await tracePlanarWire(bytes, faceId, settings)
            assert.deepStrictEqual(result, stock.ReadStepFile(bytes, settings))
            const measured = referenceBuild.ReadStepFileWithTrace(bytes, settings, {
                faceIds: [faceId], recordOriginalMeshingPass: true, traceFullShape: true
            }).trace.faces[0]
            assert.deepStrictEqual([wire.rangeScale.gridStepU, wire.rangeScale.gridStepV], measured.rangeSplitterDelta)
            const nodes = wire.boundary.map((uv) =>
                BsplineRangeScale.unscaleUvFromOrderedFaceBasis(BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, wire.rangeScale), wire.rangeScale)
            )
            assert.deepStrictEqual(nodes, measured.frontierUvNodes.slice(0, nodes.length))
            assert.deepStrictEqual(wire.triangles, measured.frontierTriangles)
        }
    }
})
