import { BsplineSurface } from '../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { ReplayBoundaryTriangles } from '../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { DelaunayTriangles } from '../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import { fileURLToPath } from 'node:url'


/**
 * Creates one deterministic perturbed planar grid and triangulation.
 *
 * @param {number} size Vertex count on each grid axis.
 * @returns {{positions: number[][], triangles: number[][], triangleOrders: number[]}} Benchmark triangulation.
 */
function createLegalizationInput(size) {
    const positions = []
    for (let row = 0; row < size; row += 1) {
        for (let column = 0; column < size; column += 1) {
            positions.push([column + Math.sin(row * 0.73 + column * 0.19) * 0.11, row + Math.cos(column * 0.61 + row * 0.23) * 0.09])
        }
    }

    const triangles = []
    for (let row = 0; row < size - 1; row += 1) {
        for (let column = 0; column < size - 1; column += 1) {
            const lowerLeft = row * size + column
            const lowerRight = lowerLeft + 1
            const upperLeft = lowerLeft + size
            const upperRight = upperLeft + 1
            if ((row + column) % 2 === 0) {
                triangles.push([lowerLeft, lowerRight, upperRight], [lowerLeft, upperRight, upperLeft])
            } else {
                triangles.push([lowerLeft, lowerRight, upperLeft], [lowerRight, upperRight, upperLeft])
            }
        }
    }

    return {
        positions,
        triangles,
        triangleOrders: triangles.map((unusedTriangle, triangleIndex) => triangleIndex + 1)
    }
}

/**
 * Creates one deterministic non-rational cubic tensor surface.
 *
 * @returns {object} Synthetic B-spline surface descriptor.
 */
function createBsplineSurface() {
    const controlPoints = Array.from({ length: 8 }, (_, uIndex) =>
        Array.from({ length: 8 }, (_, vIndex) => [
            uIndex * 0.7,
            vIndex * 0.6,
            Math.sin(uIndex * 0.47) * Math.cos(vIndex * 0.39) * 0.25 + uIndex * vIndex * 0.003
        ])
    )
    return {
        type: 'bspline_surface',
        uDegree: 3,
        vDegree: 3,
        uKnotVector: [0, 0, 0, 0, 1, 2, 3, 4, 5, 5, 5, 5],
        vKnotVector: [0, 0, 0, 0, 1, 2, 3, 4, 5, 5, 5, 5],
        uDomain: [0, 5],
        vDomain: [0, 5],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints,
        weights: null
    }
}

/**
 * Runs one deterministic legalization workload and returns a result checksum.
 *
 * @param {object} input Benchmark triangulation.
 * @returns {number} Triangle-index checksum.
 */
function runLegalization(input) {
    const result = DelaunayTriangles.legalizeWithOrder(
        input.positions,
        input.triangles,
        input.triangleOrders,
        new Set(),
        input.triangleOrders.length + 1
    )
    let checksum = 0
    for (const triangle of result.triangles) {
        checksum += triangle[0] + triangle[1] * 3 + triangle[2] * 7
    }
    return checksum
}

/**
 * Runs one deterministic repeated B-spline point workload and returns a result checksum.
 *
 * @param {object} surface Synthetic surface descriptor.
 * @returns {number} Point-coordinate checksum.
 */
function runBsplineEvaluation(surface) {
    let checksum = 0
    for (let sampleIndex = 0; sampleIndex < 5000; sampleIndex += 1) {
        const u = ((sampleIndex * 37) % 4999) / 1000
        const v = ((sampleIndex * 83) % 4999) / 1000
        const point = BsplineSurface.evaluatePoint(surface, [u, v])
        checksum += point[0] + point[1] * 3 + point[2] * 7
    }
    return checksum
}

/**
 * Creates many disconnected triangles plus one point outside every triangle.
 *
 * @param {number} triangleCount Number of disconnected triangles.
 * @returns {{positions: number[][], triangles: number[][], triangleOrders: number[], pointIndex: number}} Benchmark input.
 */
function createMissingPointInsertionInput(triangleCount) {
    const positions = []
    const triangles = []
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
        const firstIndex = positions.length
        const offset = triangleIndex * 3
        positions.push([offset, 0], [offset + 1, 0], [offset, 1])
        triangles.push([firstIndex, firstIndex + 1, firstIndex + 2])
    }
    const pointIndex = positions.length
    positions.push([-10, -10])
    return {
        positions,
        triangles,
        triangleOrders: triangles.map((unusedTriangle, triangleIndex) => triangleIndex + 1),
        pointIndex
    }
}

/**
 * Runs one missing-point insertion that must not construct full edge adjacency.
 *
 * @param {object} input Missing-point benchmark input.
 * @returns {number} Stable result checksum.
 */
function runMissingPointInsertion(input) {
    const result = ReplayBoundaryTriangles.insertConstrainedPointWithOrder(
        input.positions,
        input.triangles,
        input.triangleOrders,
        input.pointIndex,
        new Set(),
        input.triangleOrders.length + 1
    )
    return result.triangles.length * 31 + result.nextTriangleOrder
}

/**
 * Measures one synchronous workload over a fixed iteration count.
 *
 * @param {number} iterations Timed iteration count.
 * @param {function(): number} operation Synchronous benchmark operation.
 * @returns {{milliseconds: number, checksum: number}} Median-independent total time per iteration plus checksum.
 */
function measureOperation(iterations, operation) {
    operation()
    let checksum = 0
    const startedAt = performance.now()
    for (let iteration = 0; iteration < iterations; iteration += 1) {
        checksum += operation()
    }
    return {
        milliseconds: (performance.now() - startedAt) / iterations,
        checksum
    }
}

/**
 * Parses a positive integer iteration count from command-line arguments.
 *
 * @param {string[]} args Command-line arguments after the script path.
 * @returns {number} Positive iteration count.
 */
function parseIterations(args) {
    const argument = args.find((value) => value.startsWith('--iterations='))
    const iterations = Number(argument?.slice('--iterations='.length))
    return Number.isFinite(iterations) && iterations > 0 ? Math.floor(iterations) : 5
}

/**
 * Runs both deterministic hot-path benchmarks and writes one JSON record.
 *
 * @returns {void}
 */
function main() {
    const iterations = parseIterations(process.argv.slice(2))
    const legalizationInput = createLegalizationInput(18)
    const surface = createBsplineSurface()
    const missingPointInput = createMissingPointInsertionInput(5000)
    const legalization = measureOperation(iterations, () => runLegalization(legalizationInput))
    const bspline = measureOperation(iterations, () => runBsplineEvaluation(surface))
    const missingPointInsertion = measureOperation(iterations, () => runMissingPointInsertion(missingPointInput))
    console.log(
        JSON.stringify({
            iterations,
            legalizationMs: legalization.milliseconds,
            bsplineMs: bspline.milliseconds,
            missingPointInsertionMs: missingPointInsertion.milliseconds,
            legalizationChecksum: legalization.checksum,
            bsplineChecksum: bspline.checksum,
            missingPointInsertionChecksum: missingPointInsertion.checksum
        })
    )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    main()
}
