import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

const require = createRequire(import.meta.url)
let referencePromise
let diagnosticPromise

/**
 * Resolves the occurrence graph for a generated STEP document.
 * @param {Uint8Array} bytes Encoded fixture.
 * @returns {{linked: object, semantic: object}} Linked entities and product structure.
 */
export function linkGeneratedStep(bytes) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    return { linked, semantic: SemanticDocumentBuilder.build(linked) }
}

/**
 * Checks the full public representation including unused vertices and oriented triangle order.
 * @param {Uint8Array|string} input Generated STEP bytes or text.
 * @param {object|null} [parameters=null] Import parameters shared by both readers.
 * @returns {Promise<{bytes: Uint8Array, jobs: object[], faces: object[], settings: object, result: object}>}
 *     Public result and independent pre-meshing snapshots of the transferred geometry.
 */
export async function assertGeneratedMesh(input, parameters = null) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
    referencePromise ??= require(REFERENCE_MODULE)()
    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
    assert.equal(expected.success, true)
    assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0), 'Generated geometry must tessellate')
    let jobs
    const result = await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /**
             * Snapshots geometry before worker execution, then runs the ordinary mesher.
             * @param {object[]} entries Transferred mesh jobs.
             * @param {(entry: object) => Promise<object>} run Worker implementation.
             * @returns {Promise<object[]>} Completed jobs in input order.
             */
            async runMeshJobs(entries, run) {
                jobs = structuredClone(entries)
                return Promise.all(entries.map(run))
            }
        }
    })
    assert.deepStrictEqual(result, expected)
    return { bytes, jobs, faces: jobs.flatMap((job) => job.faces), settings: jobs[0].options.meshingSettings, result }
}

/**
 * Collects reference data for the exact faces, units and meshing parameters of a generated shell.
 * @param {Uint8Array|string} input Generated STEP bytes or text.
 * @param {object|null} [parameters=null] Public reader parameters.
 * @returns {Promise<object>} Public comparison, transferred jobs and diagnostic faces in the same source identity space.
 */
export async function traceGeneratedMesh(input, parameters = null) {
    const model = await assertGeneratedMesh(input, parameters)
    const faceIds = model.faces.map((face) => face.id)
    diagnosticPromise ??= require(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })
    const diagnostic = await diagnosticPromise
    const topology = diagnostic.TraceStepTopology(model.bytes, { faceIds, linearUnit: parameters?.linearUnit ?? 'millimeter' })
    assert.equal(topology.success, true)
    const output = diagnostic.ReadStepFileWithTrace(model.bytes, parameters, {
        faceIds,
        traceFullShape: true,
        traceOnly: true,
        recordOriginalMeshingPass: true,
        recordControlIterationTriangulations: false,
        recordControlIterationReplay: false,
        recordControlNodeDecisions: false,
        recordSurfaceNodeReplay: false,
        recordFrontierNodeReplay: false
    })
    assert.equal(output.success, true)
    const trace = output.trace
    assert.ok(trace.faces.length > 0)
    return { ...model, trace, topology, traced: trace.faces[0] }
}

/**
 * Joins two circular trims on a rational B-spline band with opposite uses of its quadratic meridian.
 * @param {{scale?: number, reverse?: boolean, rotated?: boolean, offset?: number}} [options={}] Size, traversal, placement and seam parameter.
 * @returns {Uint8Array} Single four-edge periodic wire, with two occurrences of the same seam.
 */
export function buildJoinedBand({ scale = 1, reverse = false, rotated = false, offset = 0 } = {}) {
    const bytes = buildPeriodicBsplineCircleBandFixture({ uvSwapped: true, scale, reverseFace: reverse, parameterOffset: offset })
    const extra = [
        "#200=B_SPLINE_CURVE_WITH_KNOTS('',2,(#100,#109,#118),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);",
        "#201=EDGE_CURVE('',#12,#13,#200,.T.);",
        "#202=ORIENTED_EDGE('',*,*,#201,.T.);",
        "#203=ORIENTED_EDGE('',*,*,#201,.F.);",
        "#204=EDGE_LOOP('',(#16,#202,#17,#203));",
        `#205=FACE_OUTER_BOUND('',#204,.${reverse ? 'F' : 'T'}.);`
    ]
    const text = new TextDecoder().decode(bytes).replace('(#21,#20)', '(#205)').replace('DATA;', 'DATA;\n' + extra.join('\n'))
    return buildStepFaceSubsetFixture(text, 22, rotated ? { permutation: [2, 0, 1], translation: [1.5, 2.5, 3.5] } : {})
}

/**
 * Builds two biquadratic faces sharing a curved rail, with a second visit in the opposite direction.
 * @param {{placement?: object, lengthPrecision?: number, inches?: boolean, reversed?: boolean, height?: number, speed?: number}} [options={}]
 *     Rigid transform, file precision, input units, face order and common ridge height. The speed factor reparameterizes the shared curve.
 * @returns {{bytes: Uint8Array, faceIds: number[], sharedId: number}} Generated STEP with the physical edge and its two owners.
 */
export function buildSplineNeighbors({ placement = {}, lengthPrecision = 1e-6, inches = false, reversed = false, height = 2, speed = 1 } = {}) {
    const step = new GeneratedStepFaces()
    const rows = [-4, -2, 0, 2, 4].map((x) => [[x, 0, 0], [x, 3, height + x / 4], [x, 6, 0]])
    /**
     * Adds one quadratic rail in control-point order.
     * @param {number[][]} poles First, central and last pole in document coordinates.
     * @returns {[string, boolean]} STEP edge handle and forward direction.
     */
    function rail(poles) {
        const points = poles.map((p) => step.point(p))
        const curve = step.add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${points}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
        return step.edge(curve, poles[0], poles[2])
    }
    // Multiplying successive weights by powers of the same factor preserves the edge locus.
    const shared = speed === 1 ? rail(rows[2]) : step.edge(step.add(
        `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${rows[2].map((p) => step.point(p))}),.UNSPECIFIED.,.F.,.F.)` +
        `B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()` +
        `RATIONAL_B_SPLINE_CURVE((1.,${speed},${speed ** 2}))REPRESENTATION_ITEM(''))`
    ), rows[2][0], rows[2][2])
    for (const first of [0, 2]) {
        const patch = rows.slice(first, first + 3)
        const grid = patch.map((row) => `(${row.map((p) => step.point(p))})`)
        const support = step.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${grid}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.)`
        )
        const right = first === 0 ? shared : rail(patch[2])
        const left = first === 0 ? rail(patch[0]) : shared
        step.face(support, [[rail(patch.map((row) => row[0])), right, rail(patch.map((row) => row[2]).reverse()), [left[0], false]]])
    }
    const source = new TextDecoder().decode(step.bytes())
    const faceIds = [...source.matchAll(/#(\d+)=ADVANCED_FACE/g)].map((match) => Number(match[1]))
    if (reversed) {
        faceIds.reverse()
    }
    const bytes = buildStepFaceSubsetFixture(source, faceIds, placement, { lengthPrecision, lengthUnit: inches ? 'inch' : 'millimeter' })
    return { bytes, sharedId: Number(shared[0].slice(1)), faceIds }
}
