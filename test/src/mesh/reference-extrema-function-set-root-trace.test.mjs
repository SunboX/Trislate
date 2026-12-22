import { ExtremaFunctionSetRoot } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { ReferenceExtremaFunctionSetRoot } from '../helpers/reference-extrema-function-set-root.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * Creates a deterministic generator of doubles in [0, 1).
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator advancing one mulberry32 step per call.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let mixed = state
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * @typedef {object} RootProblem
 * @property {string} name Case label.
 * @property {number[]} seed Initial parameters.
 * @property {number[][]} bounds Per-axis bounds.
 * @property {(parameter: number[]) => ({residual: number[], jacobian: number[][]}|null)} values System evaluator.
 * @property {boolean} separateValue Whether the solver receives a residual-only callback.
 * @property {number|number[]|undefined} parameterTolerance Scalar, per-axis or default tolerance.
 * @property {number|undefined} maxIterations Iteration limit, or the solver default.
 */

/**
 * Runs one solver on a problem and records everything a caller can observe.
 * @param {{solveExtremaFunctionSetRoot: function}} solver Solver class under test.
 * @param {RootProblem} problem Problem definition.
 * @returns {{result: number[]|null, trace: Array<[string, number, number]>, arrays: number[][], snapshots: number[][], states: number}} Observed run.
 */
function runProblem(solver, problem) {
    const trace = []
    const arrays = []
    const snapshots = []
    let states = 0
    /**
     * Records one callback argument together with a snapshot of its content.
     * @param {string} kind Callback name.
     * @param {number[]} parameter Parameter array received from the solver.
     * @returns {void}
     */
    const record = (kind, parameter) => {
        trace.push([kind, parameter[0], parameter[1]])
        arrays.push(parameter)
        snapshots.push(Array.from(parameter))
    }
    const options = {
        /**
         * Counts solver state capture notifications.
         * @returns {void}
         */
        onStateNumber() {
            states += 1
            trace.push(['state', NaN, NaN])
        }
    }
    if (problem.parameterTolerance !== undefined) {
        options.parameterTolerance = problem.parameterTolerance
    }
    if (problem.maxIterations !== undefined) {
        options.maxIterations = problem.maxIterations
    }
    if (problem.separateValue) {
        /**
         * Residual-only evaluation used by the line minimizers.
         * @param {number[]} parameter Probe parameters.
         * @returns {number[]|null} Residual, or null when the system fails.
         */
        options.value = (parameter) => {
            record('value', parameter)
            return problem.values(parameter)?.residual ?? null
        }
    }
    const result = solver.solveExtremaFunctionSetRoot(
        problem.seed.slice(),
        problem.bounds.map((bound) => bound.slice()),
        (parameter) => {
            record('values', parameter)
            return problem.values(parameter)
        },
        options
    )
    return { result, trace, arrays, snapshots, states }
}

/**
 * Builds structurally varied systems: bowls, valleys, trigonometric fields, singular and failing systems.
 * @returns {RootProblem[]} Problems in a fixed order.
 */
function buildProblems() {
    const random = createRandom(7203)
    const problems = []
    /**
     * Adds one problem per callback and tolerance variant.
     * @param {string} name Case label.
     * @param {number[]} seed Initial parameters.
     * @param {number[][]} bounds Per-axis bounds.
     * @param {(parameter: number[]) => ({residual: number[], jacobian: number[][]}|null)} values System evaluator.
     * @returns {void}
     */
    const add = (name, seed, bounds, values) => {
        const variant = problems.length % 4
        problems.push({
            name,
            seed,
            bounds,
            values,
            separateValue: variant !== 1,
            parameterTolerance: variant === 0 ? [1e-9, 1e-7] : variant === 2 ? 1e-10 : undefined,
            maxIterations: variant === 3 ? 12 : undefined
        })
    }
    for (let index = 0; index < 120; index += 1) {
        const a = 0.2 + random() * 5
        const b = (random() - 0.5) * 3
        const c = 0.2 + random() * 5
        const targetU = (random() - 0.5) * 6
        const targetV = (random() - 0.5) * 6
        const lowerU = -1 - random() * 2
        const upperU = 1 + random() * 2
        const lowerV = -1 - random() * 2
        const upperV = 1 + random() * 2
        const seed = [lowerU + random() * (upperU - lowerU), lowerV + random() * (upperV - lowerV)]
        add(
            `linear ${index}`,
            seed,
            [
                [lowerU, upperU],
                [lowerV, upperV]
            ],
            ([u, v]) => ({
                residual: [a * (u - targetU) + b * (v - targetV), b * (u - targetU) + c * (v - targetV)],
                jacobian: [
                    [a, b],
                    [b, c]
                ]
            })
        )
        add(
            `valley ${index}`,
            seed,
            [
                [lowerU, upperU],
                [lowerV, upperV]
            ],
            ([u, v]) => ({
                residual: [a * (v - u * u), c * (targetU - u)],
                jacobian: [
                    [-2 * a * u, a],
                    [-c, 0]
                ]
            })
        )
        add(
            `trigonometric ${index}`,
            seed,
            [
                [lowerU, upperU],
                [lowerV, upperV]
            ],
            ([u, v]) => ({
                residual: [Math.sin(a * u) + b * v - targetU * 0.1, Math.cos(c * v) * u - targetV * 0.1],
                jacobian: [
                    [a * Math.cos(a * u), b],
                    [Math.cos(c * v), -c * Math.sin(c * v) * u]
                ]
            })
        )
        add(
            `singular ${index}`,
            seed,
            [
                [lowerU, upperU],
                [lowerV, upperV]
            ],
            ([u, v]) => ({
                residual: [a * (u + v - targetU * 0.2), 2 * a * (u + v - targetU * 0.2)],
                jacobian: [
                    [a, a],
                    [2 * a, 2 * a]
                ]
            })
        )
        add(
            `quartic ${index}`,
            seed,
            [
                [lowerU, upperU],
                [lowerV, upperV]
            ],
            ([u, v]) => ({
                residual: [(u - targetU * 0.3) ** 3 + b * v, c * (v - targetV * 0.3) ** 3],
                jacobian: [
                    [3 * (u - targetU * 0.3) ** 2, b],
                    [0, 3 * c * (v - targetV * 0.3) ** 2]
                ]
            })
        )
    }
    /**
     * Evaluates a convex test system with its root at (4, -3).
     * @param {number[]} parameters Current [u, v].
     * @returns {object} Residual and Jacobian record for the solver.
     */
    const bowl = ([u, v]) => ({
        residual: [u - 4, v + 3],
        jacobian: [
            [1, 0],
            [0, 1]
        ]
    })
    add(
        'fixed first axis',
        [1, 1],
        [
            [1, 1],
            [-5, 5]
        ],
        bowl
    )
    add(
        'fixed second axis',
        [1, 1],
        [
            [-5, 5],
            [1, 1]
        ],
        bowl
    )
    add(
        'both axes fixed',
        [1, 1],
        [
            [1, 1],
            [1, 1]
        ],
        bowl
    )
    add(
        'both axes fixed again',
        [2, -1],
        [
            [2, 2],
            [-1, -1]
        ],
        bowl
    )
    add(
        'seed outside bounds',
        [50, -50],
        [
            [-2, 2],
            [-2, 2]
        ],
        bowl
    )
    add(
        'root in a corner',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        bowl
    )
    add(
        'root at the seed',
        [4, -3],
        [
            [-10, 10],
            [-10, 10]
        ],
        bowl
    )
    add(
        'unbounded axes',
        [0, 0],
        [
            [-Infinity, Infinity],
            [-2e100, 2e100]
        ],
        bowl
    )
    add(
        'failing evaluator',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => null
    )
    add(
        'evaluator failing after the first step',
        [0, 0],
        [
            [-10, 10],
            [-10, 10]
        ],
        ([u, v]) => (u === 0 && v === 0 ? bowl([u, v]) : null)
    )
    add(
        'non-finite residual',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [NaN, 1],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'overflowing residual',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1e100, 1],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'overflowing gradient',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1e60, 1],
            jacobian: [
                [1e60, 0],
                [0, 1]
            ]
        })
    )
    add(
        'overflowing second residual',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1, 1e100],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'negative overflowing second residual',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1, -1e101],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'overflowing second gradient',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1, 1e60],
            jacobian: [
                [1, 0],
                [0, 1e60]
            ]
        })
    )
    add(
        'negative overflowing first gradient',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [-1e60, 1],
            jacobian: [
                [1e60, 0],
                [0, 1]
            ]
        })
    )
    add(
        'second residual overflowing after the first step',
        [0, 0],
        [
            [-10, 10],
            [-10, 10]
        ],
        ([u, v]) => ({
            residual: [u - 4, u === 0 && v === 0 ? v + 3 : 1e100],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'second gradient overflowing after the first step',
        [0, 0],
        [
            [-10, 10],
            [-10, 10]
        ],
        ([u, v]) => ({
            residual: [u - 4, v + 3],
            jacobian: [
                [1, 0],
                [0, u === 0 && v === 0 ? 1 : 1e100]
            ]
        })
    )
    // A small Jacobian keeps the gradient below its own limit, so only the residual guard can stop these.
    add(
        'overflowing first residual with a finite gradient',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1e100, 1],
            jacobian: [
                [1e-50, 0],
                [0, 1]
            ]
        })
    )
    add(
        'overflowing second residual with a finite gradient',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        () => ({
            residual: [1, 1e100],
            jacobian: [
                [1, 0],
                [0, 1e-50]
            ]
        })
    )
    add(
        'late second residual overflow with a finite gradient',
        [0, 0],
        [
            [-10, 10],
            [-10, 10]
        ],
        ([u, v]) => ({
            residual: [u - 4, u === 0 && v === 0 ? v + 3 : -1e100],
            jacobian: [
                [1, 0],
                [0, u === 0 && v === 0 ? 1 : 1e-50]
            ]
        })
    )
    add(
        'non-finite Jacobian',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        ([u, v]) => ({
            residual: [u - 0.5, v - 0.5],
            jacobian: [
                [NaN, 0],
                [0, 1]
            ]
        })
    )
    add(
        'zero Jacobian',
        [0, 0],
        [
            [-1, 1],
            [-1, 1]
        ],
        ([u, v]) => ({
            residual: [u - 0.5, v - 0.5],
            jacobian: [
                [0, 0],
                [0, 0]
            ]
        })
    )
    add(
        'tiny constrained pivot',
        [1, 1],
        [
            [-10, 10],
            [0, 10]
        ],
        ([u, v]) => ({
            residual: [1e-11 * (u - 2), v + 1],
            jacobian: [
                [1e-11, 0],
                [0, 1]
            ]
        })
    )
    add(
        'three residual components',
        [0.2, 0.3],
        [
            [-2, 2],
            [-2, 2]
        ],
        ([u, v]) => ({
            residual: [u - 1, v + 1, 0],
            jacobian: [
                [1, 0],
                [0, 1]
            ]
        })
    )
    add(
        'three seed components',
        [0.2, 0.3, 0.4],
        [
            [-2, 2],
            [-2, 2],
            [-2, 2]
        ],
        bowl
    )
    add(
        'typed residual',
        [0.2, 0.3],
        [
            [-2, 2],
            [-2, 2]
        ],
        ([u, v]) => ({
            residual: new Float64Array([u * u - 1, v + u]),
            jacobian: [
                [2 * u, 0],
                [1, 1]
            ]
        })
    )
    return problems
}

/**
 * Compares two optional parameter vectors bit for bit.
 * @param {number[]|null} actual Result of the solver under test.
 * @param {number[]|null} expected Result of the reference solver.
 * @param {string} label Case label.
 * @returns {void}
 */
function assertSameVector(actual, expected, label) {
    if (expected === null) {
        assert.equal(actual, null, label)
        return
    }
    assert.ok(Array.isArray(actual), label)
    assert.equal(actual.length, expected.length, label)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Object.is(actual[index], expected[index]), `${label} result ${index}: ${actual[index]} vs ${expected[index]}`)
    }
}

test('the in-place nonlinear solver matches the copying solver at every call', () => {
    const problems = buildProblems()
    let converged = 0
    let failed = 0
    let lineSearches = 0
    for (const problem of problems) {
        const expected = runProblem(ReferenceExtremaFunctionSetRoot, problem)
        const actual = runProblem(ExtremaFunctionSetRoot, problem)
        assertSameVector(actual.result, expected.result, problem.name)
        assert.equal(actual.states, expected.states, problem.name)
        assert.equal(actual.trace.length, expected.trace.length, `${problem.name} callback count`)
        for (let index = 0; index < expected.trace.length; index += 1) {
            assert.equal(actual.trace[index][0], expected.trace[index][0], `${problem.name} callback ${index}`)
            assert.ok(Object.is(actual.trace[index][1], expected.trace[index][1]), `${problem.name} callback ${index} first parameter`)
            assert.ok(Object.is(actual.trace[index][2], expected.trace[index][2]), `${problem.name} callback ${index} second parameter`)
        }
        // Shared solution vectors are legal only while nothing edits a vector a callback has seen.
        for (let index = 0; index < actual.arrays.length; index += 1) {
            assert.deepEqual(
                Array.from(actual.arrays[index]),
                actual.snapshots[index],
                `${problem.name} callback ${index} argument edited later`
            )
        }
        converged += expected.result === null ? 0 : 1
        failed += expected.result === null ? 1 : 0
        lineSearches += expected.trace.some((entry) => entry[0] === 'value') ? 1 : 0
    }
    // The corpus must reach convergence, reference failure and the line minimizers.
    assert.ok(converged > 100, `converged ${converged}`)
    assert.ok(failed > 5, `failed ${failed}`)
    assert.ok(lineSearches > 20, `line searches ${lineSearches}`)
})

test('function-set root runs do not influence each other through shared storage', () => {
    const problems = buildProblems().slice(0, 40)
    const isolated = problems.map((problem) => runProblem(ExtremaFunctionSetRoot, problem))
    /**
     * Starts a complete inner solve from inside an outer evaluation.
     * @param {RootProblem} outer Outer problem.
     * @param {RootProblem} inner Problem solved during each outer evaluation.
     * @returns {number[]|null} Outer result.
     */
    const solveNested = (outer, inner) =>
        ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot(
            outer.seed.slice(),
            outer.bounds,
            (parameter) => {
                runProblem(ExtremaFunctionSetRoot, inner)
                return outer.values(parameter)
            },
            {
                parameterTolerance: outer.parameterTolerance,
                maxIterations: outer.maxIterations,
                value: outer.separateValue ? (parameter) => outer.values(parameter)?.residual ?? null : undefined
            }
        )
    for (let index = 0; index < problems.length; index += 1) {
        const nested = solveNested(problems[index], problems[(index + 7) % problems.length])
        assertSameVector(nested, isolated[index].result, `${problems[index].name} nested`)
        const repeated = runProblem(ExtremaFunctionSetRoot, problems[index])
        assertSameVector(repeated.result, isolated[index].result, `${problems[index].name} repeated`)
        assert.equal(repeated.trace.length, isolated[index].trace.length, `${problems[index].name} repeated callbacks`)
    }
})
