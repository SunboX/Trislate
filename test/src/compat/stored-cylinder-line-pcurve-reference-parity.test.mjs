import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { CylinderStoredPcurve } from '../../../src/mesh/sampler/cylinder/edge-pcurves.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { estimateStoredPcurveEdgeTolerance } from '../../../src/mesh/sampler/pcurves/stored/boundary.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const reference = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
const diagnostic = await require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

/**
 * Builds an analytic cylinder patch with a supplied straight pcurve.
 * @param {number} scale Uniform source-unit scale.
 * @param {boolean} trimmed Whether the supplied line is a STEP trimmed curve.
 * @returns {{bytes: Uint8Array, faceId: number, edgeId: number}} STEP input and traced identities.
 */
function buildCylinderWithStoredLine(scale, trimmed) {
    /** Evaluates one point on the synthetic cylindrical support. */
    const point = (u, v) => [Math.cos(u) * scale, Math.sin(u) * scale, v * scale]
    const { bytes, faceId } = createPlanarWireFixture([point(0, 0), point(1, 0), point(1, 1), point(0, 1)], [[0, 1, 2, 3]], {
        edgeCurves: [
            { type: 'circle', center: [0, 0, 0], radius: scale },
            null,
            { type: 'circle', center: [0, 0, scale], radius: scale }
        ]
    })
    let source = new TextDecoder().decode(bytes)
    const surface = source.match(/#(\d+)=PLANE\('',(#\d+)\);/)
    assert.ok(surface)
    source = source.replace(surface[0], `#${surface[1]}=CYLINDRICAL_SURFACE('',${surface[2]},${scale});`)
    const edges = [...source.matchAll(/#(\d+)=EDGE_CURVE\('',#(\d+),#(\d+),#(\d+),\.T\.\);/g)]
    assert.equal(edges.length, 4)
    const top = edges[2]
    source = source.replace(top[0], `#${top[1]}=EDGE_CURVE('',#${top[2]},#${top[3]},#${top[4]},.F.);`)
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const records = []
    /** Appends one synthetic STEP entity. */
    function add(body) {
        const referenceId = `#${++nextId}`
        records.push(`${referenceId}=${body};`)
        return referenceId
    }
    const origin = add(`CARTESIAN_POINT('',(0.,${scale}))`)
    const direction = add("DIRECTION('',(0.,-1.))")
    const vector = add(`VECTOR('',${direction},1.)`)
    const line = add(`LINE('',${origin},${vector})`)
    const curve = trimmed ? add(`TRIMMED_CURVE('',${line},(0.),(${scale}),.T.,.PARAMETER.)`) : line
    const context = add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)REPRESENTATION_CONTEXT('',''))")
    const representation = add(`DEFINITIONAL_REPRESENTATION('',(${curve}),${context})`)
    const pcurve = add(`PCURVE('',#${surface[1]},${representation})`)
    const edge = edges[3]
    const surfaceCurve = add(`SURFACE_CURVE('',#${edge[4]},(${pcurve}),.PCURVE_S1.)`)
    source = source.replace(edge[0], `#${edge[1]}=EDGE_CURVE('',#${edge[2]},#${edge[3]},${surfaceCurve},.T.);`)
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return { bytes: new TextEncoder().encode(source), faceId, edgeId: Number(edge[1]) }
}

for (const scale of [1, 3]) {
    for (const trimmed of [false, true]) {
        test(`stored cylinder line transfer matches reference for ${JSON.stringify({ scale, trimmed })}`, async () => {
            const { bytes, faceId, edgeId } = buildCylinderWithStoredLine(scale, trimmed)
            const topology = diagnostic.TraceStepTopology(bytes, { faceIds: [faceId] })
            assert.equal(topology.success, true)
            const referenceEdge = topology.faces[0].wires.flatMap((wire) => wire.edges).find((edge) => edge.sourceId === edgeId)
            assert.equal(geometryKind(referenceEdge?.pcurveType), trimmed ? 'BSplineCurve' : 'Line')

            const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
            const semantic = SemanticDocumentBuilder.build(linked)
            const node = [...semantic.nodes.values()].find((candidate) => candidate.representation)
            const faces = PlanarTopology.build(linked, node.representation).faces
            const face = faces[0]
            const edge = face.bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.id === edgeId)
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const settings = buildMeshingSettings(faces, null, semantic.units.length)
            const pcurve = CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, settings, [0, scale])
            assert.equal(pcurve?.type, trimmed ? 'bspline_curve' : 'line')

            // Bounds and mesh callers name the same source-to-working unit
            // conversion differently; their measured source-unit tolerances agree.
            for (const workingScale of [1 / 25.4, 1 / 304.8]) {
                const common = { ...settings, lengthUnitScale: undefined }
                const boundsTolerance = estimateStoredPcurveEdgeTolerance(edge, surface, { ...common, workingLengthScale: workingScale })
                const meshTolerance = estimateStoredPcurveEdgeTolerance(edge, surface, { ...common, lengthUnitScale: workingScale })
                assert.equal(boundsTolerance, meshTolerance)
            }

            for (const parameters of [null, { angularDeflection: 0.37 }, { linearUnit: 'foot' }]) {
                assert.deepStrictEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
            }
        })
    }
}
