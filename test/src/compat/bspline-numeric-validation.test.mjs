import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Runs potentially stalled geometry in a terminable thread. The deadline includes worker startup.
 * @param {Uint8Array} bytes Generated STEP document.
 * @param {object|null} [params=null] Public importer settings or null for defaults.
 * @returns {Promise<object>} Public result, rejecting on timeout, worker error or missing reply.
 */
function readWithDeadline(bytes, params = null) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('../helpers/step-import-worker.mjs', import.meta.url), {
            workerData: { bytes, parameters: params }
        })
        let received = false
        const timer = setTimeout(() => {
            void worker.terminate()
            reject(new Error('STEP import did not settle within 10 seconds'))
        }, 10000)
        worker.once('message', (result) => {
            received = true
            clearTimeout(timer)
            void worker.terminate()
            resolve(result)
        })
        worker.once('error', (error) => {
            clearTimeout(timer)
            reject(error)
        })
        worker.once('exit', (code) => {
            clearTimeout(timer)
            if (!received) {
                reject(new Error(`STEP import worker exited without a result (code ${code})`))
            }
        })
    })
}

/**
 * Places an off-plane cubic in a deliberately open, single-edge interior wire.
 * @param {number} height Z coordinate of an interior pole in millimetres.
 * @param {boolean} [reverse=false] Reflect both the outer boundary and inner curve about the Y axis.
 * @returns {Uint8Array} Generated planar STEP face with a finite but potentially extreme pole.
 */
function createExtremeCurveFixture(height, reverse = false) {
    const edgeCurves = []
    edgeCurves[4] = {
        type: 'bspline',
        degree: 3,
        poles: [
            [0, 0, 0],
            [1.2, 0, 0],
            [2.5, 0, height],
            [5, 0, 0]
        ]
    }
    const points = [
        [-2, -1, 0],
        [7, -1, 0],
        [7, 1, 0],
        [-2, 1, 0],
        [0, 0, 0],
        [5, 0, 0]
    ]
    if (reverse) {
        for (const point of points) {
            point[0] *= -1
        }
        for (const point of edgeCurves[4].poles) {
            point[0] *= -1
        }
    }
    return createPlanarWireFixture(
        points,
        [
            [0, 1, 2, 3],
            [4, 5]
        ],
        { edgeCurves, providedPlanePcurves: true, openLoops: [1] }
    ).bytes
}

/**
 * Couples a nonuniform spatial cubic to an explicit planar cubic. The two
 * parameterizations agree in XY, but the spatial curve has an extreme normal excursion.
 * @param {number} height Signed finite Z coordinate of the fourth pole.
 * @param {boolean} reverse Reflect the inner wire across the Y axis.
 * @returns {Uint8Array} STEP face containing the coupled 3D and 2D trim.
 */
function createProjectedCurveFixture(height, reverse) {
    const poles = [-1.6, -0.8, 0.2, 1.3, 2.5, 3.1].map((x, index) => [reverse ? -x : x, 0.1, index === 3 ? height : 0])
    const knots = [0, 0.27, 0.63, 1]
    const multiplicities = [4, 1, 1, 4]
    const points = [[-5, -2, 0], [6, -2, 0], [6, 3, 0], [-5, 3, 0], poles[0], poles.at(-1)]
    const edgeCurves = []
    edgeCurves[4] = { type: 'bspline', degree: 3, poles, knots, multiplicities }
    const { bytes } = createPlanarWireFixture(
        points,
        [
            [0, 1, 2, 3],
            [4, 5]
        ],
        { edgeCurves, providedPlanePcurves: true, openLoops: [1] }
    )
    const source = new TextDecoder().decode(bytes)
    const { entities } = StepEntityLinker.link(parseStep(source))
    const owner = [...entities.values()].find(
        (entity) => entity.name === 'SURFACE_CURVE' && entity.linkedArgs[1].name === 'B_SPLINE_CURVE_WITH_KNOTS'
    )
    const pcurve = owner.linkedArgs[2][0]
    const line = pcurve.linkedArgs[2].linkedArgs[1][0]
    assert.equal(line.name, 'LINE')
    // Keep the 2D representation and the physical edge intact while replacing
    // the generated line with the projected cubic in its own parameter domain.
    let id = Math.max(...entities.keys())
    const records = []
    const uvPoints = poles.map(([x, y]) => {
        const ref = `#${++id}`
        records.push(`${ref}=CARTESIAN_POINT('',(${x},${y}));`)
        return ref
    })
    const spline = `#${line.id}=B_SPLINE_CURVE_WITH_KNOTS('',3,(${uvPoints}),.UNSPECIFIED.,.F.,.F.,(${multiplicities}),(${knots}),.UNSPECIFIED.);`
    const text = source.replace(new RegExp(`#${line.id}=LINE[^;]*;`), [...records, spline].join('\n'))
    assert.notEqual(text, source)
    return new TextEncoder().encode(text)
}

/**
 * Builds a tensor-product surface with one independently controlled knot axis.
 * @param {object} [options={}] Surface definition.
 * @param {number} [options.degree=2] Degree of the tested axis.
 * @param {'u'|'v'} [options.axis='u'] Axis whose multiplicities are varied.
 * @param {boolean} [options.rational=false] Emit rational weights in a complex entity.
 * @param {'none'|'interior'|'endpoint'|'fractional'|'poles'} [options.defect='interior'] Knot or grid inconsistency to introduce.
 * @param {boolean} [options.periodic=false] Use a periodic knot layout.
 * @param {boolean} [options.reducedEnds=false] Remove one copy of each end knot and its corresponding pole.
 * @returns {{source:string,bytes:Uint8Array,surfaceId:number}} Source, encoded document and generated support selector.
 */
function createSurfaceFixture({
    degree = 2,
    axis = 'u',
    rational = false,
    defect = 'interior',
    periodic = false,
    reducedEnds = false
} = {}) {
    const base = createPlanarWireFixture(
        [
            [0, 0, 0],
            [6, 0, 0],
            [6, 4, 0],
            [0, 4, 0]
        ],
        [[0, 1, 2, 3]],
        { providedPlanePcurves: reducedEnds }
    )
    const interior = degree + (defect === 'interior' ? 1 : 0)
    // Reducing both end multiplicities and removing two poles preserves the
    // expected pole count. The overfull interior knot must still be rejected.
    const end = periodic ? 1 : degree + 1 - Number(reducedEnds)
    const mults = [end, interior, end]
    if (defect === 'endpoint') {
        mults[0]++
    }
    if (defect === 'fractional') {
        mults[1] = degree - 0.5
    }
    const count = periodic ? 1 + degree : 2 * degree + 1 + Number(defect === 'interior') - 2 * Number(reducedEnds)
    const poleCount = defect === 'poles' ? count + 1 : count
    const crossDegree = reducedEnds ? 2 : 1
    const uCount = axis === 'u' ? poleCount : crossDegree + 1
    const vCount = axis === 'v' ? poleCount : crossDegree + 1
    const body = new TextDecoder().decode(base.bytes)
    const entities = [...parseStep(body).entities.values()]
    const surfaceId = entities.find((entity) => entity.name === 'PLANE').id
    const firstPole = Math.max(...entities.map((entity) => entity.id)) + 1
    const records = []
    const poles = Array.from({ length: uCount }, (_, u) =>
        Array.from({ length: vCount }, (_, v) => {
            const id = firstPole + u * vCount + v
            records.push(`#${id}=CARTESIAN_POINT('',(${u * 1.75},${v * 1.25},${((u + v) % 2) * 0.125}));`)
            return `#${id}`
        })
    )
    const poleText = `(${poles.map((row) => `(${row.join(',')})`).join(',')})`
    const weights = `(${poles.map((row) => `(${row.map(() => '1.').join(',')})`).join(',')})`
    const uMults = axis === 'u' ? mults : [crossDegree + 1, crossDegree + 1]
    const vMults = axis === 'v' ? mults : [crossDegree + 1, crossDegree + 1]
    const uKnots = axis === 'u' ? [0, 1.5, 3] : [0, 2]
    const vKnots = axis === 'v' ? [0, 1.5, 3] : [0, 2]
    const uDegree = axis === 'u' ? degree : crossDegree
    const vDegree = axis === 'v' ? degree : crossDegree
    const grid = `${uDegree},${vDegree},${poleText},.UNSPECIFIED.,.F.,.F.,.F.`
    const knots = `(${uMults}),(${vMults}),(${uKnots}),(${vKnots}),.UNSPECIFIED.`
    const surface =
        reducedEnds && !rational
            ? `B_SPLINE_SURFACE_WITH_KNOTS('',${grid},${knots})`
            : `(BOUNDED_SURFACE()B_SPLINE_SURFACE(${grid})B_SPLINE_SURFACE_WITH_KNOTS(${knots})` +
              `GEOMETRIC_REPRESENTATION_ITEM()${rational ? `RATIONAL_B_SPLINE_SURFACE(${weights})` : ''}REPRESENTATION_ITEM('')SURFACE())`
    const source = body
        .replace(new RegExp(`#${surfaceId}=PLANE[^;]*;`), `#${surfaceId}=${surface};`)
        .replace('ENDSEC;\nEND-ISO', `${records.join('\n')}\nENDSEC;\nEND-ISO`)
    return { source, bytes: new TextEncoder().encode(source), surfaceId }
}

/**
 * Checks the hierarchy and all ordered mesh data, including signed zero and unused nodes.
 * @param {object} actual Public JavaScript result.
 * @param {object} expected Independently meshed result.
 * @returns {void}
 */
function assertFiniteMeshParity(actual, expected) {
    assert.equal(actual.success, true)
    assert.equal(expected.success, true)
    assert.equal(actual.meshes.length, expected.meshes.length)
    assert.ok(actual.meshes.length > 0)
    assert.deepEqual(actual.root, expected.root)
    assert.deepEqual(actual.meshes, expected.meshes)
    for (const { attributes } of actual.meshes) {
        assert.ok(attributes.position.array.every(Number.isFinite))
        assert.ok(attributes.normal.array.every(Number.isFinite))
    }
}

test('overflowing spline probes leave the finite mesh and its refinement count unchanged', async () => {
    const reference = await referencePromise
    for (const reverse of [false, true]) {
        for (const height of [1e308, 1.25e308, -9.6e307]) {
            const bytes = createExtremeCurveFixture(height, reverse)
            for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.025, angularDeflection: 0.4 }]) {
                const actual = await ReadStepFile(bytes, params)
                assertFiniteMeshParity(actual, reference.ReadStepFile(bytes, params))
                // Only the four outer vertices and two ends of the open trim may survive.
                assert.equal(actual.meshes[0].attributes.position.array.length, 6 * 3)
            }
        }
    }
})

test('planar spline bounds preserve reference gaps when the direct and cached curve probes differ', async () => {
    const diagnosticPath = REFERENCE_DIAGNOSTIC_MODULE
    const diagnostic = await createRequire(import.meta.url)(diagnosticPath)({ print() {}, printErr() {} })
    for (const [height, reverse, params] of [
        [1e308, false, null],
        [-1e308, true, { linearDeflectionType: 'absolute_value', linearDeflection: 0.025 }],
        [1e10, true, null],
        [1e-9, false, null]
    ]) {
        const bytes = createExtremeCurveFixture(height, reverse)
        const reference = diagnostic.ReadStepFileWithTrace(bytes, params, {
            traceOnly: true,
            traceFullShape: true,
            recordOriginalMeshingPass: true
        })
        assert.equal(reference.success, true)
        const expected = reference.trace.meshingSettings
        const budgets = []
        await ReadStepFile(bytes, params, {
            parallelMesh: {
                /**
                 * Captures ordinary settings without running the sampler.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs after bounding.
                 * @returns {Promise<object[]>} Empty mesh results preserving the original job ordering.
                 */
                async runMeshJobs(jobs) {
                    budgets.push(...jobs.map((job) => job.options.meshingSettings))
                    return jobs.map((job) => ({ ...job, mesh: null }))
                }
            }
        })
        assert.ok(budgets.length > 0)
        for (const settings of budgets) {
            assert.equal(settings.boundingBoxGap, expected.boundingBoxGap)
            assert.equal(settings.averageBoundingBoxSize, expected.averageBoundingBoxSize)
            assert.equal(settings.workingLinearDeflection, expected.linearDeflection)
        }
    }
})

test('unsafe normals fail explicitly before exporting a non-finite mesh', async () => {
    const reference = await referencePromise
    for (const [height, reverse] of [
        [-2.75e90, false],
        [1e130, true]
    ]) {
        const bytes = createProjectedCurveFixture(height, reverse)
        for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.025, angularDeflection: 0.4 }]) {
            const expected = reference.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.attributes.normal.array.some((value) => !Number.isFinite(value))))
            const actual = await ReadStepFile(bytes, params)
            assert.equal(actual.success, false)
            assert.match(actual.error, /non-finite position or normal/)
            assert.equal(actual.meshes, undefined)
        }
    }
    for (const height of [1e20, -1e80, 1e120]) {
        const input = createExtremeCurveFixture(height)
        const actual = await ReadStepFile(input)
        assert.equal(actual.success, false)
        assert.match(actual.error, /non-finite position or normal/)
        assert.equal(actual.meshes, undefined)
    }
    // Nearby arithmetic that remains representable must keep the ordinary mesh path.
    for (const safe of [createExtremeCurveFixture(1e10), createProjectedCurveFixture(1e10, false)]) {
        assertFiniteMeshParity(await ReadStepFile(safe), reference.ReadStepFile(safe, null))
    }
})

test('invalid surface multiplicities settle before evaluation and match reference empty geometry', async () => {
    const reference = await referencePromise
    for (const axis of ['u', 'v']) {
        for (const degree of [2, 3]) {
            for (const rational of [false, true]) {
                for (const reducedEnds of [false, true]) {
                    const input = createSurfaceFixture({ axis, degree, rational, reducedEnds })
                    const entity = StepEntityLinker.link(parseStep(input.source)).entities.get(input.surfaceId)
                    assert.ok(entity)
                    assert.equal(AnalyticGeometry.describeSurface(entity), null)
                    const actual = await readWithDeadline(input.bytes)
                    const expected = reference.ReadStepFile(input.bytes, null)
                    assert.equal(expected.success, true)
                    assert.equal(actual.success, expected.success)
                    assert.deepEqual(actual.meshes, expected.meshes)
                    assert.equal(actual.meshes.length, 0)
                }
            }
        }
    }
})

test('surface axis validation keeps legal C0 and periodic axes while rejecting inconsistent knot data', () => {
    for (const axis of ['u', 'v']) {
        for (const periodic of [false, true]) {
            for (const defect of ['none', 'interior', 'endpoint', 'fractional', 'poles']) {
                if (periodic && !['none', 'interior'].includes(defect)) {
                    continue
                }
                const { source, surfaceId } = createSurfaceFixture({ axis, periodic, defect })
                const surface = AnalyticGeometry.describeSurface(StepEntityLinker.link(parseStep(source)).entities.get(surfaceId))
                assert.equal(Boolean(surface), defect === 'none', JSON.stringify({ axis, periodic, defect }))
                if (surface && periodic) {
                    assert.equal(surface[`${axis}Periodic`], true)
                }
            }
        }
    }
})
