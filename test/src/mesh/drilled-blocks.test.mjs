import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { DrilledBlocks } from '../helpers/drilled-blocks.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

/**
 * Describes a block with a single wall and a ball at its end.
 * @param {import('../helpers/drilled-blocks.mjs').Ring} ring Properties of the ring between them, by default with the radius 1 in the
 *     middle of the block.
 * @param {import('../helpers/drilled-blocks.mjs').Wall} wall Notation of the wall.
 * @param {number[]|{ring: number}|{cut: number}} pole Pole of the ball.
 * @param {number} [turn=0] Angle of its seam.
 * @param {object} [ball={}] Other properties of the ball.
 * @returns {import('../helpers/drilled-blocks.mjs').DrilledBlock} Block.
 */
function drill(ring, wall, pole, turn = 0, ball = {}) {
    const end = { radius: 1, height: 2, ...ring }
    return { rings: [{ radius: end.radius, height: 4 }, end], walls: [wall], ball: { ...ball, faces: [{ pole, turn }] } }
}

/** @type {Record<string, import('../helpers/drilled-blocks.mjs').DrilledBlock[]>} Blocks by what is special about them. */
const BLOCKS = {
    'the parameters of the ring count against the wall': [
        drill({ start: 3, zero: 1, direction: -1 }, {}, [0, 0, -1]),
        drill({ start: 4, zero: 1, direction: -1 }, {}, [0, 0, -1])
    ],
    'closed spline walls divide different arcs of a common ring': [
        {
            rings: [
                { radius: 1.6, height: 4, start: 2 },
                { radius: 0.8, height: 3.2, count: 2, start: 1 },
                { radius: 0.8, height: 2 }
            ],
            walls: [{ kind: 'spline', seam: 2 }, { kind: 'spline' }]
        }
    ],
    'the ball has its poles on the ring': [
        drill({}, {}, [0, 1, 0]),
        drill({}, {}, { ring: 1 }),
        drill({ start: 1 }, { kind: 'spline' }, { ring: 1 }),
        drill({ height: 6, zero: 1 }, { kind: 'spline' }, { ring: 5 }),
        {
            rings: [
                { radius: 1, height: 4 },
                { radius: 1, height: 2, count: 2 }
            ],
            walls: [{}],
            ball: { radius: 1.1, isDeep: true, faces: [{ pole: { cut: 0.5 } }, { pole: { cut: 0.2 } }], cut: { count: 2 } }
        }
    ],
    'the seam of the ball leaves a vertex beside the circle': [
        drill({}, { kind: 'extruded' }, [1, 1, 1], 0, { radius: 1.2 }),
        drill({ radius: 0.8 }, { kind: 'extruded' }, [1.6, -1.4, -1.2], 0, { radius: 0.88 }),
        drill({}, { kind: 'extruded' }, [1.1, -1.7, -0.1])
    ],
    'the seams of the wall and the ball divide the same ring': [
        drill({ start: 1 }, {}, [1, 0, 0], 0, { radius: 1.1 }),
        drill({ start: 1 }, {}, [1, 0, 0], 0, { radius: 1.2 }),
        drill({ start: 1 }, {}, [0, 0, 1]),
        {
            rings: [
                { radius: 1, height: 4, start: 1 },
                { radius: 1, height: 2, direction: -1 }
            ],
            walls: [{ seam: 1 }],
            ball: { radius: 1.2, faces: [{ pole: { ring: 2 } }] }
        },
        drill({ height: 6 }, { kind: 'spline' }, [0, 0, 1], 3),
        drill({ radius: 0.8, height: 6, start: 5 }, { kind: 'spline' }, [1, 0, 0], 0, { radius: 0.88, isDeep: true }),
        drill({ count: 3, zero: 0.6 }, { kind: 'extruded' }, [1, 0, 1])
    ],
    'the seam of the wall divides a part of the ring next to a pole': [
        {
            rings: [
                { radius: 0.8, height: 4, count: 3 },
                { radius: 0.8, height: 2, start: 3 }
            ],
            walls: [{ seam: 2 }],
            ball: { radius: 0.88, faces: [{ pole: { ring: 6.2 } }] }
        },
        {
            rings: [
                { radius: 1, height: 4, count: 2, start: 1 },
                { radius: 1, height: 2 }
            ],
            walls: [{ seam: 3 }],
            ball: { radius: 1.2, faces: [{ pole: { ring: 5.6 } }] }
        }
    ],
    'the curve on the wall has a knot right before its end': [
        {
            rings: [
                { radius: 1, height: 4, count: 3, start: 4.7 },
                { radius: 1, height: 2 }
            ],
            walls: [{ kind: 'spline', seam: 2 }],
            ball: { faces: [{ pole: [0, 0, 1] }] }
        }
    ],
    'the ring crosses the seam of the ball several times beside a pole': [
        drill({}, {}, [1, 1, 1], 0, { radius: 1.2 }),
        drill({ count: 3, start: 1.6376189574599267 }, {}, [0.7031615536364154, -0.7108264451288876, -0.017017473168809232]),
        drill({ start: 6.065653395745904 }, {}, [0.818891973660599, 0.3702687232191472, -0.43853963113943467], 2.8931387630301475, {
            radius: 1.1
        }),
        drill({ radius: 0.8 }, {}, [-0.7451062994927737, 0.5160739531857553, 0.4224739960037919], 2.8179981373220993, { radius: 0.88 })
    ],
    'the ring touches the seam of the ball at its first vertex': [
        drill({ start: Math.PI / 2, radius: 0.8 }, {}, [0, 0, 1], 0, { radius: 0.96 }),
        drill({}, {}, [0.8870060241627767, -0.4150911827398774, 0.2022859933622526], 2.7335856193824966),
        drill(
            { height: 6, start: Math.PI },
            { seam: 2 },
            [-0.560792677044287, -0.3484099362692614, -0.7510806146362397],
            0.01684889964271499,
            {
                radius: 1.4,
                isDeep: true
            }
        ),
        drill(
            { height: 6, start: 6.142334651887289 },
            { kind: 'spline', seam: 4 },
            [0.7652493088000872, 0.3855244349554634, -0.5155234285978275],
            -0.05356763579573562,
            {
                radius: 1.1,
                isDeep: true
            }
        )
    ],
    'both poles of the ball are near an arc of the ring': [
        {
            rings: [
                { radius: 1, height: 4 },
                { radius: 1, height: 2, count: 4 }
            ],
            walls: [{}],
            ball: { radius: 1.1, isDeep: true, faces: [{ pole: { cut: 0 }, turn: 4.4 }, { pole: [0, 1, 0] }] }
        }
    ],
    'the seams of the wall and the ball meet at one point of the ring': [
        ...['native', 'turned', 'spline'].map((kind) => drill({ height: 6, count: 2, start: 1 }, { kind }, [0, 1, 1])),
        {
            rings: [
                { radius: 0.8, height: 4, count: 3 },
                { radius: 0.8, height: 6, count: 2, start: 5, zero: 5, direction: -1 }
            ],
            walls: [{ kind: 'extruded', up: -1 }],
            ball: { faces: [{ pole: [0, 1.5, 1.1] }, { pole: [1.4, -1.2, 0.4], turn: 2.8 }], cut: { zero: 4.5, direction: -1 } },
            order: ['ball 0', 'ball 1', 'wall 0']
        }
    ],
    'the seams of the wall and the ball are closer together than the curve on the ball is accurate': [
        drill({ start: 3 }, {}, [1, 0, 1], Math.PI / 2),
        drill(
            { radius: 0.8, start: 3.0439789472613485 },
            {},
            [0.698957560135935, -0.5388194401098914, 0.47024668003983205],
            2.593849104610862
        )
    ],
    'no seam divides the ring between a spline wall and a ball': [
        drill({ height: 6 }, { kind: 'spline' }, [0.006769015017747015, -0.7306752184642071, -0.6826916621418284], 2.8241607561582667, {
            radius: 1.1,
            isDeep: true
        }),
        drill(
            { height: 6, start: 0.6308810020174594 },
            { kind: 'spline', seam: 1 },
            [0.7036719141911698, 0.2688522850874093, 0.657696195809139],
            2.3081002744174666,
            {
                radius: 1.1
            }
        ),
        drill(
            { height: 6, start: 5.5656882933261365 },
            { kind: 'spline', seam: 3 },
            [0.23667741906027648, -0.7544294845366046, -0.612225409607278],
            -2.844533029178945,
            {
                radius: 1.1,
                isDeep: true
            }
        )
    ],
    'a spline wall and its neighbor need the same points behind the start of their ring': [
        {
            rings: [
                { radius: 2, height: 4, start: 1.6 },
                { radius: 0.8, height: 5, zero: 1 },
                { radius: 0.8, height: 6 }
            ],
            walls: [{ kind: 'spline', seam: 1 }, { kind: 'extruded' }],
            ball: { radius: 1, faces: [{ pole: { ring: 5 } }] }
        }
    ]
}

/**
 * Checks that an imported block has the right size and neither gaps nor folds.
 * @param {import('../helpers/drilled-blocks.mjs').DrilledBlock} block Shape and notation.
 * @returns {Promise<void>} Resolves when the block is right.
 */
async function assertBlock(block) {
    const { bytes, area, volume } = DrilledBlocks.build(block)
    const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, null))
    const message = JSON.stringify({ block, area, volume, mesh })
    // Curves can end 0.0000001 beside a vertex. That is no gap.
    assert.ok(mesh.border < 1e-3, message)
    assert.ok(mesh.folded < 1e-4 * area, message)
    assert.ok(Math.abs(mesh.area / area - 1) < 0.005, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.005, message)
}

/** Chooses blocks with any shape and notation. */
class RandomBlocks {
    #random

    /**
     * Keeps the source of all decisions.
     * @param {() => number} random Generator of numbers in [0, 1).
     */
    constructor(random) {
        this.#random = random
    }

    /**
     * Chooses the next block.
     * @returns {import('../helpers/drilled-blocks.mjs').DrilledBlock} Shape and notation.
     */
    next() {
        const side = this.#pick([1, -1])
        const end = this.#pick(side > 0 ? ['ball', 'ball', 'ball', 'flat'] : ['ball', 'ball', 'ball', 'flat', 'through'])
        const radius = this.#pick([0.8, 1])
        const last = { radius, height: end === 'through' ? 0 : 4 + side * 2 }
        const isConical = this.#random() < 0.4
        const shapes = isConical
            ? [{ radius: radius + 0.8, height: 4 }, { radius, height: 4 + side * 0.8 }, last]
            : [{ radius, height: 4 }, last]
        const halves = end === 'ball' ? this.#pick([1, 2]) : 1
        const rings = shapes.map((shape, index) => {
            const count = index === shapes.length - 1 && halves === 2 ? 2 * this.#pick([1, 1, 2, 3]) : this.#pick([1, 2, 2, 3, 4])
            const start = this.#angle()
            return { ...shape, count, start, zero: this.#pick([0, start, this.#angle()]), direction: this.#pick([1, -1]) }
        })
        const walls = rings.slice(1).map((ring, index) => {
            const kinds = ring.radius === rings[index].radius ? ['native', 'extruded', 'turned', 'spline'] : ['native', 'turned', 'spline']
            return { kind: this.#pick(kinds), seam: this.#angle(), up: this.#pick([1, -1]), direction: this.#pick([1, -1]) }
        })
        const ball = end === 'ball' ? this.#chooseBall(radius, halves) : null
        const names = [...walls.map((wall, index) => `wall ${index}`), ...(ball?.faces ?? []).map((face, index) => `ball ${index}`)]
        const order = names.map((name) => ({ name, place: this.#random() })).sort((first, second) => first.place - second.place)
        return { rings, walls, ball, order: order.map(({ name }) => name) }
    }

    /**
     * Chooses the ball at the end.
     * @param {number} radius Radius of the last ring.
     * @param {number} halves Number of faces.
     * @returns {import('../helpers/drilled-blocks.mjs').Ball} Notation of the ball.
     */
    #chooseBall(radius, halves) {
        const size = this.#pick([1, 1.1, 1.2])
        const faces = Array.from({ length: halves }, () => {
            const tilted = [0, 1, 2].map(() => this.#random() * 2 - 1)
            const poles = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0], tilted, tilted, { ring: this.#angle() }]
            return { pole: this.#pick(poles), turn: this.#angle() }
        })
        const cut = { count: this.#pick([1, 1, 2, 3]), zero: this.#angle(), direction: this.#pick([1, -1]) }
        return { radius: radius * size, isDeep: size > 1 && this.#random() < 0.5, faces, cut }
    }

    /**
     * Chooses an entry of a list.
     * @template T
     * @param {T[]} list Entries.
     * @returns {T} One of them.
     */
    #pick(list) {
        return list[Math.floor(this.#random() * list.length)]
    }

    /**
     * Chooses an angle. Half of them are quarter turns, so that vertices and seams often meet.
     * @returns {number} Angle from 0 to a full turn.
     */
    #angle() {
        return this.#random() < 0.5 ? (this.#pick([0, 0, 1, 2, 3]) * Math.PI) / 2 : this.#random() * 2 * Math.PI
    }
}

for (const [name, blocks] of Object.entries(BLOCKS)) {
    test(`a drilled block is closed when ${name}`, async () => {
        for (const block of blocks) {
            const names = [
                ...block.walls.map((wall, index) => `wall ${index}`),
                ...(block.ball?.faces ?? []).map((face, index) => `ball ${index}`)
            ]
            for (const order of [names, names.toReversed(), ...(block.order ? [block.order] : [])]) {
                await assertBlock({ ...block, order })
            }
        }
    })
}

test('drilled blocks are closed in any notation', async () => {
    const blocks = new RandomBlocks(createRandom(1))
    for (let count = 0; count < 200; count += 1) {
        await assertBlock(blocks.next())
    }
})
