import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    BsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { linkCurveEntities } from '../helpers/curve-entities.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Builds an exact unit-square B-spline for observable cache contracts.
 *
 * @returns {object} Synthetic bilinear plane.
 */
function createCacheProbeSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
}

/**
 * Counts numeric control-net reads while preserving normal array behavior.
 *
 * @param {unknown} value Nested control net.
 * @param {{count: number}} counter Mutable observation counter.
 * @returns {unknown} Instrumented control net.
 */
function monitorControlReads(value, counter) {
    if (!Array.isArray(value)) {
        return value
    }
    const children = value.map((child) => monitorControlReads(child, counter))
    return new Proxy(children, {
        get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) {
                counter.count += 1
            }
            return Reflect.get(target, key, receiver)
        }
    })
}

test('mesh serialization avoids whole-face transformed vertex and normal arrays', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/face-sampling.mjs'), 'utf8')

    assert.doesNotMatch(source, /const\s+transformedVertices\s*=\s*faceSample\.positions\.map/)
    assert.doesNotMatch(source, /const\s+transformedNormals\s*=\s*faceSample\.normals\.map/)
})

test('mesh builder collects root meshing scopes once per import', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/mesh-builder.mjs'), 'utf8')
    const oldDirectRootScopeCollectionCalls = source.match(/collectRootMeshingScope\(\s*stepDocument/g) ?? []

    assert.equal(oldDirectRootScopeCollectionCalls.length, 0)
    assert.match(source, /const\s+rootMeshingScopes\s*=\s*OccurrenceMeshingSettings\.collectRootMeshingScopes\(/)
})

test('spline trim bounds unite the transferred pcurves and skip edges without one', () => {
    const surface = createCacheProbeSurface()
    const entity = { id: 17 }
    const bare = { id: 1, start: [0.1, 0.9, 0], end: [0.9, 0.1, 0] }
    const line = {
        id: 2,
        curveType: 'LINE',
        curve: linkCurveEntities([{ type: 'line', origin: [0, 0.5, 0], direction: [1, 0, 0] }])[0],
        start: [0.25, 0.5, 0],
        end: [0.75, 0.5, 0]
    }
    const options = { computedPointProjectionCache: new Map() }

    // UV bounding box expansion returns for a null 2D curve. Without any pcurve the caller asks the surface for its bounds.
    const untransferred = { surface: { entity }, bounds: [{ edges: [bare] }] }
    assert.deepEqual(BsplineFaceBounds.resolveSurfaceTrimmedUvBounds(untransferred, surface, options), { uMin: 0, uMax: 1, vMin: 0, vMax: 1 })
    assert.equal(options.computedPointProjectionCache.size, 0)

    const mixed = { surface: { entity }, bounds: [{ edges: [line, bare] }] }
    const bounds = BsplineFaceBounds.resolveSurfaceTrimmedUvBounds(mixed, surface, options)
    for (const [name, expected] of Object.entries({ uMin: 0.25, uMax: 0.75, vMin: 0.5, vMax: 0.5 })) {
        assert.ok(Math.abs(bounds[name] - expected) < 1e-6, `${name} ${bounds[name]}`)
    }
})

test('mesh progress reporting is throttled for long imports', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/mesh-builder.mjs'), 'utf8')

    assert.match(source, /static\s+#MESH_PROGRESS_REPORT_INTERVAL_MS\s*=\s*500/)
    assert.doesNotMatch(source, /nowMs\s*-\s*lastReportMs\s*<\s*150/)
})

test('B-spline derivative evaluation uses flat scalar accumulators', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )

    assert.doesNotMatch(source, /const\s+weightedDerivatives\s*=\s*Array\.from/)
    assert.doesNotMatch(source, /weightedDerivatives\[[^\n]+\.slice\(0,\s*3\)\s*\.map/)
})

test('B-spline operation scopes reuse high-degree basis scratch workspaces', async () => {
    const basisSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/basis-evaluation.mjs'),
        'utf8'
    )
    const contextSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'),
        'utf8'
    )
    const evaluationSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'),
        'utf8'
    )

    assert.match(basisSource, /static createBasisEvaluationWorkspace\(/)
    assert.match(basisSource, /static evaluateBasisFunctionsWithWorkspace\(/)
    assert.match(basisSource, /static evaluateBasisFunctionDerivativesWithWorkspace\(/)
    assert.match(contextSource, /resolveBasisEvaluationWorkspace\(axis\)/)
    assert.match(evaluationSource, /surfaceContext\?\.resolveBasisEvaluationWorkspace\(axis\)/)
})

test('cached surface derivatives preserve the position and both derivative orders', () => {
    const surface = createCacheProbeSurface()
    const evaluationContext = new BsplineSurfaceEvaluationContext()
    const options = { evaluationContext }
    const value = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, [0.25, 0.75], 0, options)
    const first = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, [0.25, 0.75], 1, options)
    const second = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, [0.25, 0.75], 2, options)

    for (const state of [value, first, second]) {
        assert.deepEqual(state.point, [0.25, 0.75, 0])
        assert.deepEqual(state.secondU, [0, 0, 0])
        assert.deepEqual(state.secondV, [0, 0, 0])
        assert.deepEqual(state.crossDerivative, [0, 0, 0])
    }
    assert.deepEqual(value.tangentU, [0, 0, 0])
    assert.deepEqual(value.tangentV, [0, 0, 0])
    for (const state of [first, second]) {
        assert.deepEqual(state.tangentU, [1, 0, 0])
        assert.deepEqual(state.tangentV, [0, 1, 0])
    }
})

test('B-spline contextual derivative kernels reuse zeroed accumulation scratch', async () => {
    const contextSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'),
        'utf8'
    )
    const evaluationSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )

    assert.match(contextSource, /resolveDerivativeSumWorkspace\(uDerivativeOrder, vDerivativeOrder\)/)
    assert.match(contextSource, /workspace\.fill\(0\)/)
    assert.match(evaluationSource, /surfaceContext\?\.resolveDerivativeSumWorkspace\(maxUDerivativeOrder, maxVDerivativeOrder\)/)
})

test('rational curve cache returns independent exact endpoint derivative arrays', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        knotVector: [0, 0, 1, 1],
        domain: [0, 1],
        controlPoints: [
            [0, 0, 0],
            [1, 0, 0]
        ],
        weights: [1, 2]
    }
    // This curve has x(u) = 2u/(1+u), whose value and first two derivatives at zero are exact.
    const expected = [
        [0, 0, 0],
        [2, 0, 0],
        [-4, 0, 0]
    ]
    const first = BsplineCurve.evaluateDerivatives(curve, 0, 2)
    assert.deepEqual(first, expected)
    first[0][0] = 99
    first[1][0] = 99
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 0, 2), expected)
    assert.deepEqual(curve.controlPoints, [
        [0, 0, 0],
        [1, 0, 0]
    ])
    assert.deepEqual(curve.weights, [1, 2])
})

test('B-spline point evaluation bypasses derivative-state object allocation', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )
    const start = source.indexOf('static evaluatePoint(')
    const end = source.indexOf('static preparePointAxisState(', start)
    const pointFunction = source.slice(start, end)

    assert.ok(start >= 0 && end > start, 'Expected the point evaluator source')
    assert.doesNotMatch(pointFunction, /BsplineSurface\.evaluateDerivativeState/)
})

test('cached points reuse polynomial state without aliasing returned coordinates', () => {
    const surface = createCacheProbeSurface()
    const counter = { count: 0 }
    surface.controlPoints = monitorControlReads(surface.controlPoints, counter)
    const options = { evaluationContext: new BsplineSurfaceEvaluationContext() }
    const first = CachedSurfaceEvaluation.evaluateCachedPoint(surface, [0.25, 0.75], options)
    assert.deepEqual(first, [0.25, 0.75, 0])
    const readsAfterFirstPoint = counter.count
    first[0] = 99
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, [0.75, 0.25], options), [0.75, 0.25, 0])
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, [0.25, 0.75], options), [0.25, 0.75, 0])
    assert.equal(counter.count, readsAfterFirstPoint)
})

test('B-spline surface basis caches use surface-fixed exact numeric keys', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-basis-cache.mjs'),
        'utf8'
    )

    assert.match(source, /import\s+\{[^}]*\bFixedBsplineParameterCache\b[^}]*\}/)
    assert.match(source, /new\s+FixedBsplineParameterCache\(BsplineSurfaceBasisCache\.#MAX_SURFACE_BASIS_CACHE_ENTRIES\)/)
    assert.doesNotMatch(source, /new\s+NumericBsplineParameterCache/)
    assert.doesNotMatch(source, /`\$\{span\}\|\$\{degree\}\|\$\{parameter\}`/)
    assert.doesNotMatch(source, /`\$\{span\}\|\$\{degree\}\|\$\{derivativeOrder\}\|\$\{parameter\}`/)
    assert.doesNotMatch(source, /`\$\{axis\}:\$\{kind\}`/)
})

test('B-spline face sampling shares operation-scoped evaluator caches', async () => {
    const evaluationSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )
    const samplerSource = await readFile(path.join(repoRoot, 'src/mesh/sampler/core.mjs'), 'utf8')

    assert.match(evaluationSource, /resolveBsplineSurfaceEvaluationContext/)
    assert.match(evaluationSource, /resolveActiveControlBlock/)
    assert.match(samplerSource, /withBsplineSurfaceEvaluationContext/)
})

test('B-spline owner-tolerance scans share one surface evaluation scope', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'), 'utf8')
    const entryStart = source.indexOf('static resolveCurveOnSurfaceBsplineEdgeBoundingGap')
    const entryEnd = source.indexOf('static resolveCurveOnSurfaceEdgeTolerance', entryStart)
    const entrySource = source.slice(entryStart, entryEnd)
    const projectedStart = source.indexOf('static #resolveProjectedBsplineEdgeBoundingGap')
    const projectedEnd = source.indexOf('\n    }', projectedStart)
    const projectedSource = source.slice(projectedStart, projectedEnd)

    assert.match(source, /import\s+\{[^}]*\bwithBsplineSurfaceEvaluationContext\b[^}]*\}/)
    assert.match(source, /BsplineSurfaceProjection\.projectCurveParameterToSurface/)
    assert.match(entrySource, /surface\.type === 'bspline_surface'/)
    assert.match(entrySource, /withBsplineSurfaceEvaluationContext\(surface,/)
    assert.match(projectedSource, /continuationOnly:\s*true/)
})

test('B-spline point kernels specialize complete repeated control blocks', async () => {
    const contextSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'),
        'utf8'
    )
    const evaluationSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'),
        'utf8'
    )
    const completeStart = evaluationSource.indexOf('if (controlBlock.complete)')
    const incompleteStart = evaluationSource.indexOf('const valid = controlBlock.valid', completeStart)
    const completeSource = evaluationSource.slice(completeStart, incompleteStart)

    assert.match(contextSource, /#lastActiveControlBlock/)
    assert.match(contextSource, /uSpan === this\.#lastActiveControlUSpan && vSpan === this\.#lastActiveControlVSpan/)
    assert.match(contextSource, /const block = \{ complete, values, weights, valid \}/)
    assert.ok(completeStart >= 0 && incompleteStart > completeStart, 'Missing complete compiled-control kernel')
    assert.match(completeSource, /const uBasisValue = uBasis\[uIndex\]/)
    assert.doesNotMatch(completeSource, /valid\[/)
    assert.match(evaluationSource, /static\s+#evaluateCompleteUnweightedBsplineSurfacePointFromControlBlock\(/)
    const plainStart = evaluationSource.indexOf('static #evaluateCompleteUnweightedBsplineSurfacePointFromControlBlock')
    const plainEnd = evaluationSource.indexOf('\n    }', plainStart)
    const plainSource = evaluationSource.slice(plainStart, plainEnd)
    assert.match(plainSource, /const basis = uBasisValue \* vBasis\[vIndex\]/)
    assert.doesNotMatch(plainSource, /weightedDenominator|valid\[/)
    assert.match(plainSource, /if\s*\(vDegree === 1\)/)
    assert.match(plainSource, /const firstBasis = uBasisValue \* vBasis\[0\]/)
    assert.match(plainSource, /const secondBasis = uBasisValue \* vBasis\[1\]/)
    assert.match(plainSource, /if\s*\(uDegree === 1\)/)
    assert.match(plainSource, /uBasisValue = uBasis\[1\]/)
})

test('B-spline operation scopes cache only exact default point projections', async () => {
    const contextSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'),
        'utf8'
    )
    const projectionSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/projection/surface-projection.mjs'),
        'utf8'
    )

    assert.match(contextSource, /NEGATIVE_ZERO_POINT_PROJECTION_KEY/)
    assert.match(contextSource, /getPointProjection\(point\)/)
    assert.match(contextSource, /setPointProjection\(point, uv\)/)
    assert.match(projectionSource, /seedUv === null && options != null && Object\.keys\(options\)\.length === 0/)
    assert.match(projectionSource, /surfaceContext\.getPointProjection\(point\)/)
    assert.match(projectionSource, /surfaceContext\.setPointProjection\(point, projection\)/)
})

test('B-spline projection batches the rectangular coarse point grid', async () => {
    const contextSource = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'),
        'utf8'
    )
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/projection/surface-projection.mjs'),
        'utf8'
    )
    const projectionStart = source.indexOf('static #projectPointToBsplineSurfaceWithContext')
    const projectionEnd = source.indexOf('\n    }', projectionStart)
    const projectionSource = source.slice(projectionStart, projectionEnd)
    const coarseGridStart = projectionSource.indexOf('const { uParameters, vParameters, coarsePoints }')
    const coarseGridEnd = projectionSource.indexOf('const candidateSeeds', coarseGridStart)

    assert.match(source, /import\s+\{[^}]*\bevaluatePreparedBsplineSurfaceGridPoints\b[^}]*\}/)
    assert.match(contextSource, /resolvePointProjectionCoarseGrid\(uStart, uEnd, uSampleCount, vStart, vEnd, vSampleCount, buildGrid\)/)
    assert.match(projectionSource, /surfaceContext\.resolvePointProjectionCoarseGrid\(/)
    assert.match(projectionSource, /const\s+\{\s*uParameters,\s*vParameters,\s*coarsePoints\s*\}\s*=/)
    const gridStart = source.indexOf('static #buildBsplineSurfaceProjectionCoarseGrid(')
    const gridEnd = source.indexOf('\n    }', gridStart)
    assert.ok(gridStart >= 0 && gridEnd > gridStart, 'Expected the coarse-grid evaluator source')
    assert.match(projectionSource, /BsplineSurfaceProjection\.#buildBsplineSurfaceProjectionCoarseGrid\(/)
    assert.match(source.slice(gridStart, gridEnd), /evaluatePreparedBsplineSurfaceGridPoints\(/)
    assert.match(projectionSource, /function\s+registerCoarseSeed\(u, v, distance\)/)
    assert.doesNotMatch(projectionSource, /registerCoarseSeed\(\[u, v\],\s*distance\)/)
    assert.ok(coarseGridStart >= 0 && coarseGridEnd > coarseGridStart, 'Missing rectangular coarse-grid evaluation')
    assert.doesNotMatch(projectionSource.slice(coarseGridStart, coarseGridEnd), /BsplineSurface\.evaluatePoint\(/)
})

test('reference B-spline extrema reuses one exact point-independent surface lattice', async () => {
    const { withBsplineSurfaceEvaluationContext } =
        await import('../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs')
    const { BsplineSurfaceExtrema } =
        await import('../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs')
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
    withBsplineSurfaceEvaluationContext(surface, (context) => {
        const entry = context.resolveSurface(surface)
        const resolve = entry.resolveExtremaLattice.bind(entry)
        let builds = 0
        /** Counts expensive grid construction while leaving every projection calculation intact. */
        entry.resolveExtremaLattice = (u, v, build) =>
            resolve(u, v, () => {
                builds += 1
                return build()
            })
        for (const point of [
            [0.2, 0.7, 1],
            [0.8, 0.3, -2],
            [0.2, 0.7, 1]
        ]) {
            const result = BsplineSurfaceExtrema.projectPointToBsplineSurfaceExtrema(surface, point)
            assert.ok(Math.abs(result.uv[0] - point[0]) < 1e-12)
            assert.ok(Math.abs(result.uv[1] - point[1]) < 1e-12)
        }
        assert.equal(builds, 1, 'distinct targets must reuse the same surface-only grid')
    })
})

test('B-spline iso searches reuse one exact fixed-axis state', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'),
        'utf8'
    )
    const isoStart = source.indexOf('static projectPointToIsoLine')
    const isoEnd = source.indexOf('static projectBsplineIsoCurve', isoStart)
    const isoSource = source.slice(isoStart, isoEnd)

    assert.match(source, /BsplineSurface\.evaluatePointFromPreparedFixedAxis/)
    assert.match(source, /BsplineSurface\.preparePointAxisState/)
    assert.match(isoSource, /const\s+fixedState\s*=[\s\S]*BsplineSurface\.preparePointAxisState\(/)
    assert.match(isoSource, /BsplineSurface\.evaluatePointFromPreparedFixedAxis\(/)
    assert.match(isoSource, /BsplineIsoProjection\.#refineIsoLineParameter\([\s\S]*fixedState/)
})

test('boundary iso projection cache preserves exact results without caller aliasing', () => {
    const surface = createCacheProbeSurface()
    const counter = { count: 0 }
    surface.controlPoints = monitorControlReads(surface.controlPoints, counter)
    withBsplineSurfaceEvaluationContext(surface, () => {
        const expected = { uv: [0, 0.75], distance: 0.0625 }
        const first = BsplineIsoProjection.projectPointToIsoLine(surface, [0.25, 0.75, 0], 0, 0)
        assert.deepEqual(first, expected)
        const readsAfterFirstProjection = counter.count
        first.uv[1] = 99
        first.distance = 99
        assert.deepEqual(BsplineIsoProjection.projectPointToIsoLine(surface, [0.25, 0.75, 0], 0, 0), expected)
        assert.equal(counter.count, readsAfterFirstProjection)
    })
})

test('reference iso searches share exact prepared geometry across distinct points without a redundant surface scan', () => {
    const surface = createCacheProbeSurface()
    withBsplineSurfaceEvaluationContext(surface, (evaluationContext) => {
        const context = evaluationContext.resolveSurface(surface)
        assert.deepEqual(BsplineIsoProjection.projectPointToIsoLine(surface, [0.25, 0.25, 0], 0, 0), {
            uv: [0, 0.25],
            distance: 0.0625
        })
        const batch = context.getIsoSampleBatch(0, 0, 1e-7, true)
        assert.ok(batch?.isoCurve && batch.fixedState && batch.variableBounds.length === 2)
        assert.equal(batch.points, undefined, 'A successful reference curve solve must not sample the surface first')
        assert.deepEqual(BsplineIsoProjection.projectPointToIsoLine(surface, [0.25, 0.75, 0], 0, 0), {
            uv: [0, 0.75],
            distance: 0.0625
        })
        assert.equal(context.getIsoSampleBatch(0, 0, 1e-7, true), batch)
        assert.equal(context.getIsoSampleBatch(0, Number.EPSILON, 1e-7, true), undefined)
        assert.equal(context.getIsoSampleBatch(0, 0, 1e-7, false), undefined)
    })
})

test('B-spline reference Newton reuses the exact cached seed point once', async () => {
    const source = await readFile(path.join(repoRoot, 'src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'), 'utf8')
    const refineStart = source.indexOf('static refine(')
    const refineEnd = source.indexOf('static #finish(', refineStart)
    const refineSource = source.slice(refineStart, refineEnd)

    // Evaluate the starting point once into its own buffer before the loop.
    assert.match(refineSource, /const\s+hasSeedPoint\s*=\s*CachedSurfaceEvaluation\.evaluateCachedPointInto\([^)]*seedPoint/)
    // On a cache miss, retry point evaluation before using the order-zero derivative state.
    assert.match(refineSource, /if\s*\(!hasSeedPoint\)\s*\{[\s\S]*#evaluateDerivativesInto\(surface,\s*uv,\s*0,\s*state\)/)
    // Reuse the cached seed on the first iteration before checking the normal.
    assert.match(refineSource, /const\s+usesSeedPoint\s*=\s*iteration\s*===\s*0\s*&&\s*hasSeedPoint/)
    assert.match(refineSource, /if\s*\(!usesSeedPoint\)\s*\{\s*const\s+evaluated\s*=\s*CachedSurfaceEvaluation\.evaluateCachedPointInto\(/)
    assert.match(refineSource, /usesSeedPoint\s*&&\s*CachedSurfaceEvaluation\.evaluateCachedPointInto\(/)
})
