import assert from 'node:assert/strict'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineRefinementCandidates } from '../../../src/mesh/sampler/bspline/refinement/candidate-collection.mjs'
import { CandidateTriangleWalk } from '../../../src/mesh/sampler/bspline/refinement/candidate-walk.mjs'
import { computeControlTriangleNormal } from '../../../src/mesh/sampler/bspline/refinement/control-triangle-geometry.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'

const BOUNDARY = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1]
]
const POSITIONS = [...BOUNDARY, [0.43, 0.57], [0.71, 0.68], [0.2, 0.3]]
const TRIANGLES = [
    [0, 1, 6],
    [1, 4, 6],
    [1, 5, 4],
    [1, 2, 5],
    [2, 3, 5],
    [3, 4, 5],
    [3, 6, 4],
    [3, 0, 6]
]
const PLACEMENT = [
    [0, -1, 0, 32.1],
    [1, 0, 0, -16.7],
    [0, 0, 1, 8.3],
    [0, 0, 0, 1]
]

/**
 * Builds a single-span biquadratic surface with a central bump, so most control triangles exceed a small deflection.
 * @returns {object} B-spline surface descriptor.
 */
function buildBumpSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uKnotVector: [0, 0, 0, 1, 1, 1],
        vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 0.5, 0.3],
                [0, 1, 0]
            ],
            [
                [0.5, 0, 0.2],
                [0.5, 0.5, 81 / 16],
                [0.5, 1, 0.1]
            ],
            [
                [1, 0, 0],
                [1, 0.5, 0.4],
                [1, 1, 0]
            ]
        ]
    }
}

/**
 * Builds a control mesh over a node list.
 * @param {number[][]} triangles Node triples in stored order.
 * @param {number[][]} [positions=POSITIONS] Node UVs, boundary nodes first; copied into the mesh.
 * @returns {{positions: number[][], indices: number[]}} Triangulation consumed by the candidate walk.
 */
function buildMesh(triangles, positions = POSITIONS) {
    return {
        positions: positions.map((uv) => uv.slice()),
        indices: triangles.flat()
    }
}

/**
 * Runs one candidate pass with fresh per-pass state.
 * @param {{positions: number[][], indices: number[]}} mesh Control mesh.
 * @param {object} [setup={}] Pass configuration.
 * @param {object[]|null} [setup.decisions=null] Receives the recorded decisions.
 * @param {string|null} [setup.mode=null] Triangle traversal mode.
 * @param {object} [setup.options={}] Options forwarded to the candidate walk.
 * @param {number} [setup.linear=0.01] Linear deflection limit.
 * @param {number} [setup.angle=10] Angular limit between end-node normals, in radians.
 * @param {number} [setup.minSize=1e-7] Minimum node spacing in model units.
 * @returns {number[][]} Generated candidates in visit order.
 */
function collect(mesh, setup = {}) {
    return BsplineRefinementCandidates.collectDeflectionRefinementCandidates(
        buildBumpSurface(),
        BOUNDARY,
        mesh,
        setup.linear ?? 0.01,
        setup.minSize ?? 1e-7,
        setup.angle ?? 10,
        setup.decisions ?? null,
        1,
        setup.mode ?? null,
        setup.options ?? {}
    )
}

test('the offset-free sequential walk equals a walk over materialized triangle offsets', () => {
    for (const triangles of [[], TRIANGLES.slice(0, 1), TRIANGLES]) {
        const sequential = triangles.map((unused, index) => index * 3)
        assert.deepStrictEqual(CandidateTriangleWalk.offsets(buildMesh(triangles), 4, 'ordered_replay'), sequential)
        const direct = []
        const listed = []
        const candidates = collect(buildMesh(triangles), { decisions: direct })
        // Without a live replay domain this mode resolves to the stored order, but through the offset list.
        assert.deepStrictEqual(
            collect(buildMesh(triangles), {
                decisions: listed,
                mode: 'ordered_replay'
            }),
            candidates
        )
        assert.deepStrictEqual(listed, direct)
        assert.deepStrictEqual(collect(buildMesh(triangles)), candidates)
        assert.equal(candidates.length > 0, triangles.length > 0)
    }

    const offsets = CandidateTriangleWalk.offsets(buildMesh(TRIANGLES), BOUNDARY.length, 'boundary_first')
    assert.deepStrictEqual(offsets, [9, 12, 0, 21, 6, 15, 3, 18])
    const reordered = collect(buildMesh(TRIANGLES), { mode: 'boundary_first' })
    // Visiting the reordered offsets must equal a stored-order walk over the same triangles, permuted beforehand.
    assert.deepStrictEqual(reordered, collect(buildMesh(offsets.map((offset) => TRIANGLES[offset / 3]))))
    assert.notDeepStrictEqual(reordered, collect(buildMesh(TRIANGLES)))
    assert.ok(reordered.length >= 3)
})

test('diagnostic recording leaves candidates unchanged and only an exact true from the midpoint hook rejects', () => {
    const decisions = []
    const plain = collect(buildMesh(TRIANGLES))
    assert.deepStrictEqual(collect(buildMesh(TRIANGLES), { decisions }), plain)
    const inserted = decisions.filter((entry) => entry.outcome === 'inserted')
    assert.deepStrictEqual(
        inserted.map((entry) => entry.uv),
        plain
    )
    const centers = inserted.filter((entry) => entry.source === 'triangle_center')
    const midpoints = inserted.filter((entry) => entry.source === 'link_midpoint_deflection')
    assert.ok(centers.length > 0 && midpoints.length > 0)
    assert.equal(centers.length + midpoints.length, inserted.length)
    for (const entry of inserted) {
        assert.equal(entry.supportUvs.length, entry.source === 'triangle_center' ? 3 : 2)
        assert.equal(entry.supportPoints.length, entry.supportUvs.length)
        assert.equal(entry.point.length, 3)
        assert.ok(entry.squareDeflection >= entry.squareThreshold)
    }

    for (const answer of [1, 'yes', {}, false, null, undefined]) {
        assert.deepStrictEqual(
            collect(buildMesh(TRIANGLES), {
                options: { rejectLinkMidpointDeflectionUv: () => answer }
            }),
            plain
        )
    }
    const rejected = []
    const seen = []
    const withHook = collect(buildMesh(TRIANGLES), {
        decisions: rejected,
        options: {
            /**
             * Records each link-midpoint UV the walk offers for rejection.
             * @param {number[]} uv Candidate UV pair.
             * @returns {boolean} Whether the candidate is rejected.
             */
            rejectLinkMidpointDeflectionUv(uv) {
                seen.push(uv.slice())
                return true
            }
        }
    })
    assert.deepStrictEqual(
        withHook,
        centers.map((entry) => entry.uv)
    )
    /**
     * Selects the link midpoints a pass classified as within deflection, by the hook or by the threshold itself.
     * @param {object[]} entries Recorded decisions of one pass.
     * @returns {object[]} Matching decisions in recording order.
     */
    function withinDeflection(entries) {
        return entries.filter((entry) => entry.source === 'link_midpoint_deflection' && entry.outcome === 'within_deflection')
    }
    // The hook sees exactly the over-threshold midpoints, each of which the untouched pass inserted.
    assert.deepStrictEqual(
        seen,
        midpoints.map((entry) => entry.uv)
    )
    assert.equal(withinDeflection(rejected).length, seen.length + withinDeflection(decisions).length)
})

test('angular-only candidates skip point evaluation and agree with and without tracing', () => {
    const decisions = []
    const plain = collect(buildMesh(TRIANGLES), { linear: 1e6, angle: 1e-3 })
    assert.deepStrictEqual(collect(buildMesh(TRIANGLES), { linear: 1e6, angle: 1e-3, decisions }), plain)
    const inserted = decisions.filter((entry) => entry.outcome === 'inserted')
    assert.ok(plain.length > 0)
    assert.deepStrictEqual(
        inserted.map((entry) => entry.uv),
        plain
    )
    for (const entry of inserted) {
        assert.equal(entry.source, 'link_midpoint_angular')
        assert.equal('point' in entry, false)
        assert.equal('squareDeflection' in entry, false)
        assert.equal(entry.supportUvs.length, 2)
        assert.equal(entry.supportPoints.length, 2)
    }
})

test('inserted-first ordering equals a stored-order walk over triangles rotated beforehand', () => {
    /**
     * Rotates a triple so that its newest free node leads, as the candidate walk does without constrained links.
     * @param {number[]} triangle Node triple in stored order.
     * @returns {number[]} Cyclically rotated triple.
     */
    function rotate(triangle) {
        let lead = -1
        for (let offset = 0; offset < 3; offset += 1) {
            if (triangle[offset] >= BOUNDARY.length && (lead === -1 || triangle[offset] > triangle[lead])) {
                lead = offset
            }
        }
        return lead <= 0 ? triangle : [...triangle.slice(lead), ...triangle.slice(0, lead)]
    }
    const triangles = [...TRIANGLES, [0, 1, 2], [6, 0, 1]]
    const rotated = triangles.map(rotate)
    assert.notDeepStrictEqual(rotated, triangles)
    assert.deepStrictEqual(rotated[8], [0, 1, 2])
    assert.deepStrictEqual(rotated[9], [6, 0, 1])
    for (const linear of [0.01, 1e6]) {
        const expected = []
        const actual = []
        const setup = { linear, angle: linear > 1 ? 1e-3 : 10 }
        assert.deepStrictEqual(
            collect(buildMesh(triangles), {
                ...setup,
                decisions: actual,
                options: {
                    triangleVertexOrdering: 'inserted_first',
                    boundaryEdgeKeys: new Set()
                }
            }),
            collect(buildMesh(rotated), {
                ...setup,
                decisions: expected,
                options: { boundaryEdgeKeys: new Set() }
            })
        )
        assert.deepStrictEqual(actual, expected)
        assert.ok(actual.length > 0)
    }
    // Any other ordering value keeps the stored node order.
    assert.deepStrictEqual(
        collect(buildMesh(triangles), {
            options: {
                triangleVertexOrdering: 'stored',
                boundaryEdgeKeys: new Set()
            }
        }),
        collect(buildMesh(triangles), { options: { boundaryEdgeKeys: new Set() } })
    )
})

test('the triangle-plane deflection keeps the dot-of-difference arithmetic bit for bit', () => {
    for (const supportTransform of [undefined, PLACEMENT]) {
        const decisions = []
        collect(buildMesh(TRIANGLES), {
            decisions,
            options: { supportTransform }
        })
        const centers = decisions.filter((entry) => entry.source === 'triangle_center')
        assert.equal(centers.length, TRIANGLES.length)
        for (const entry of centers) {
            const nodes = entry.supportPoints.map((position, index) => ({
                position,
                uv: entry.supportUvs[index]
            }))
            const normal = computeControlTriangleNormal(nodes[0], nodes[1], nodes[2], 1, false)
            const offset = Math.abs(Vector3.dot(normal, Vector3.subtract(entry.point, entry.supportPoints[0])))
            assert.equal(entry.squareDeflection, offset * offset)
        }
    }
})

test('retained node evaluations are reused only while every stored component is identical', () => {
    const surface = buildBumpSurface()
    const mesh = buildMesh(TRIANGLES)
    const nodePositions = mesh.positions.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv).position)
    nodePositions[4][2] = 0
    // Only XYZ must be finite; extra components are retained and compared as well.
    nodePositions[4].push(Number.NaN)
    nodePositions[5].push(7)
    const options = { nodePositions, nodeEvaluationCache: [] }
    /**
     * Runs one pass over the shared cache and snapshots the retained entries.
     * @returns {object[]} Cache entries after the pass.
     */
    function pass() {
        BsplineRefinementCandidates.collectDeflectionRefinementCandidates(surface, BOUNDARY, mesh, 0.01, 1e-7, 10, null, 1, null, options)
        return options.nodeEvaluationCache.slice()
    }
    const first = pass()
    assert.equal(first.length, mesh.positions.length)
    const second = pass()
    second.forEach((entry, index) => assert.equal(entry, first[index]))

    // Object.is semantics: NaN matched NaN above, and a sign change of zero invalidates exactly that node.
    nodePositions[4][2] = -0
    const third = pass()
    third.forEach((entry, index) => assert.equal(entry === second[index], index !== 4))
    assert.ok(Object.is(third[4].position[2], -0))

    // Components beyond XYZ that the stored copy owns take part in the comparison.
    nodePositions[5][3] = 8
    const fourth = pass()
    fourth.forEach((entry, index) => assert.equal(entry === third[index], index !== 5))
    nodePositions[5].length = 3
    const fifth = pass()
    fifth.forEach((entry, index) => assert.equal(entry === fourth[index], index !== 5))

    // Like Array.prototype.every, components and holes the stored copy does not own are skipped.
    nodePositions[5].push(9)
    const sixth = pass()
    sixth.forEach((entry, index) => assert.equal(entry, fifth[index]))
    sixth[6].registeredPoint.length = 5
    nodePositions[6] = [...nodePositions[6], 1, 2]
    const seventh = pass()
    seventh.forEach((entry, index) => assert.equal(entry, sixth[index]))

    // A stored UV that differs, or a missing stored point, forces a new evaluation.
    seventh[0].uv = [Number.NaN, 0]
    seventh[1].registeredPoint = null
    mesh.positions[2] = [1, 1 - 2 ** -53]
    const eighth = pass()
    eighth.forEach((entry, index) => assert.equal(entry === seventh[index], index > 2))
})

test('range clipping reads the periodic flag spellings in order and accepts only an exact true', () => {
    const keys = [
        ['uPeriodic', 'isUPeriodic', 'periodicU', 'uIsPeriodic'],
        ['vPeriodic', 'isVPeriodic', 'periodicV', 'vIsPeriodic']
    ]
    const uvs = [
        [-0.5, -0.5],
        [2, 2],
        [0.25, 0.25]
    ]
    /**
     * Wraps a descriptor so that every flag read is logged.
     * @param {object} flags Flag fields of the descriptor.
     * @param {string[]} log Receives the flag keys in read order.
     * @returns {object} Recording surface descriptor.
     */
    function recordingSurface(flags, log) {
        return new Proxy(
            { type: 'bspline_surface', uDomain: [0, 1], vDomain: [0, 1], ...flags },
            {
                /**
                 * Logs reads of the periodic-flag spellings and forwards every read.
                 * @param {object} target Wrapped surface record.
                 * @param {string|symbol} key Property being read.
                 * @returns {unknown} The stored property value.
                 */
                get(target, key) {
                    if (keys[0].includes(key) || keys[1].includes(key)) {
                        log.push(key)
                    }
                    return target[key]
                }
            }
        )
    }
    const cases = []
    for (let mask = 0; mask < 256; mask += 1) {
        cases.push(
            Object.fromEntries(
                keys
                    .flat()
                    .filter((unused, bit) => mask & (1 << bit))
                    .map((key) => [key, true])
            )
        )
    }
    for (const key of keys.flat()) {
        for (const value of [1, 'true', false, null, undefined, {}]) {
            cases.push({ [key]: value })
        }
    }
    for (const flags of cases) {
        for (const axis of [0, 1]) {
            const expectedLog = []
            const actualLog = []
            const reference = recordingSurface(flags, expectedLog)
            const periodic = keys[axis].some((key) => reference[key] === true)
            assert.deepStrictEqual(
                BsplineRangeScale.resolveSurfaceRange(recordingSurface(flags, actualLog), uvs, axis),
                periodic ? [-0.5, 0.5] : [0, 1]
            )
            assert.deepStrictEqual(actualLog, expectedLog)
        }
    }
    for (const surface of [null, undefined]) {
        assert.deepStrictEqual(BsplineRangeScale.resolveSurfaceRange(surface, uvs, 0, [0, 1]), [0, 1])
        assert.deepStrictEqual(BsplineRangeScale.resolveSurfaceRange(surface, uvs, 1, [0, 1]), [0, 1])
    }
})

test('links are classified per triangle in the order first-second, second-third, third-first', () => {
    /**
     * Reads the end nodes of every classified link from the recorded support UVs.
     * @param {object[]} decisions Recorded decisions of one pass.
     * @returns {number[][]} Start and end node index of each link, in recording order.
     */
    function visitedLinks(decisions) {
        return decisions
            .filter((entry) => entry.source === 'link_midpoint_deflection')
            .map((entry) => entry.supportUvs.map((uv) => POSITIONS.findIndex((node) => node[0] === uv[0] && node[1] === uv[1])))
    }
    // Frontier links 0-1, 1-2, 2-3 and 3-0 are skipped and every other link is classified once, by the first triangle that owns it.
    const storedOrder = [
        [1, 6],
        [6, 0],
        [1, 4],
        [4, 6],
        [1, 5],
        [5, 4],
        [2, 5],
        [3, 5],
        [3, 4],
        [3, 6]
    ]
    for (const linear of [0.01, 1e6]) {
        const decisions = []
        collect(buildMesh(TRIANGLES), { decisions, linear })
        assert.deepStrictEqual(visitedLinks(decisions), storedOrder)
    }

    // Inserted-first ordering walks [0, 1, 6] as [6, 0, 1] and [1, 4, 6] as [6, 1, 4]; an empty constraint set leaves no frontier.
    const decisions = []
    collect(buildMesh(TRIANGLES.slice(0, 2)), {
        decisions,
        linear: 1e6,
        options: { triangleVertexOrdering: 'inserted_first', boundaryEdgeKeys: new Set() }
    })
    assert.deepStrictEqual(visitedLinks(decisions), [
        [6, 0],
        [0, 1],
        [1, 6],
        [1, 4],
        [4, 6]
    ])
})

test('the registered-node spacing gate rejects deflection candidates and is bypassed by angular-only candidates', () => {
    const surface = buildBumpSurface()
    // Node 6 sits just above the middle of link 5-4, far closer to that midpoint than the two end nodes of the link.
    const positions = [...BOUNDARY, [0.3, 0.5], [0.7, 0.5], [0.5, 0.56]]
    const triangles = [
        [0, 1, 4],
        [1, 5, 4],
        [1, 2, 5],
        [2, 6, 5],
        [2, 3, 6],
        [3, 4, 6],
        [3, 0, 4],
        [4, 5, 6]
    ]
    const minSize = 0.15
    /**
     * Measures the model-space distance between two surface points.
     * @param {number[]} firstUv First surface parameter pair.
     * @param {number[]} secondUv Second surface parameter pair.
     * @returns {number} Euclidean distance between the evaluated positions.
     */
    function distance(firstUv, secondUv) {
        const first = AnalyticGeometry.evaluateSurface(surface, firstUv).position
        const second = AnalyticGeometry.evaluateSurface(surface, secondUv).position
        return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
    }
    /**
     * Finds the single decision of one source over the given support nodes.
     * @param {object[]} decisions Recorded decisions of one pass.
     * @param {string} source Candidate source label.
     * @param {number[]} nodes Support node indices in walk order.
     * @returns {object} The matching decision.
     */
    function decisionOf(decisions, source, nodes) {
        const support = nodes.map((node) => positions[node])
        const matches = decisions.filter((entry) => entry.source === source && isDeepStrictEqual(entry.supportUvs, support))
        assert.equal(matches.length, 1)
        return matches[0]
    }
    /**
     * Runs one traced pass over the thin-triangle mesh.
     * @param {number} linear Linear deflection limit.
     * @param {number} angle Angular limit in radians.
     * @param {number} spacing Minimum node spacing.
     * @returns {{candidates: number[][], decisions: object[]}} Generated candidates and recorded decisions.
     */
    function tracedPass(linear, angle, spacing) {
        const decisions = []
        const candidates = collect(buildMesh(triangles, positions), { decisions, linear, angle, minSize: spacing })
        // Recording decisions must not change what the gate lets through.
        assert.deepStrictEqual(collect(buildMesh(triangles, positions), { linear, angle, minSize: spacing }), candidates)
        return { candidates, decisions }
    }
    const linkMidpoint = [0.5, 0.5]
    assert.ok(distance(linkMidpoint, positions[6]) < minSize)
    assert.ok(distance(linkMidpoint, positions[4]) > minSize && distance(linkMidpoint, positions[5]) > minSize)

    // Without a spacing limit the deflection walk inserts both the centre of triangle 4-5-6 and the midpoint of link 5-4.
    const loose = tracedPass(0.01, 10, 1e-7)
    const looseCenter = decisionOf(loose.decisions, 'triangle_center', [4, 5, 6])
    assert.equal(looseCenter.outcome, 'inserted')
    assert.equal(decisionOf(loose.decisions, 'link_midpoint_deflection', [5, 4]).outcome, 'inserted')
    assert.ok(loose.candidates.some((uv) => isDeepStrictEqual(uv, linkMidpoint)))
    assert.ok(loose.candidates.some((uv) => isDeepStrictEqual(uv, looseCenter.uv)))

    // With node 6 inside the spacing limit both deflection candidates are rejected by the registered-node gate.
    const gated = tracedPass(0.01, 10, minSize)
    assert.equal(decisionOf(gated.decisions, 'triangle_center', [4, 5, 6]).outcome, 'rejected_min_size')
    assert.equal(decisionOf(gated.decisions, 'link_midpoint_deflection', [5, 4]).outcome, 'rejected_min_size')
    assert.equal(decisionOf(gated.decisions, 'link_midpoint_angular', [5, 4]).outcome, 'within_angular')
    assert.ok(!gated.candidates.some((uv) => isDeepStrictEqual(uv, linkMidpoint)))
    assert.ok(!gated.candidates.some((uv) => isDeepStrictEqual(uv, looseCenter.uv)))

    // An angular-only split of the same link tests its own two end nodes only, so node 6 does not block it.
    const angular = tracedPass(1e6, 1e-3, minSize)
    assert.equal(decisionOf(angular.decisions, 'link_midpoint_angular', [5, 4]).outcome, 'inserted')
    assert.ok(angular.candidates.some((uv) => isDeepStrictEqual(uv, linkMidpoint)))
    // Links whose own end node lies inside the spacing limit are still rejected by that end-node test.
    assert.equal(decisionOf(angular.decisions, 'link_midpoint_angular', [6, 5]).outcome, 'rejected_min_size')
    assert.equal(decisionOf(angular.decisions, 'link_midpoint_angular', [4, 6]).outcome, 'rejected_min_size')
})
