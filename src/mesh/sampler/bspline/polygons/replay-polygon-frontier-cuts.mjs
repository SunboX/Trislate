import { ReplayPolygonPredicates } from './simple-polygon-predicates.mjs'
import { ReplayInteriorInsertion } from './interior-insertion.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'

/** Handles frontier intersections and retains the links needed to mesh a replay polygon. */
export class ReplayFrontierCuts {
    /**
     * Ports polygon triangulation, including frontier intersections before
     * simple polygon decomposition. Link allocation and triangle insertion happen
     * immediately, because later polygons observe the mesh's shared links.
     * @param {object} state Mutable replay state.
     * @param {number[][]} positions Metric UV positions.
     * @param {number[]} vertices Ordered vertices of the collected closed polygon.
     * @param {(first: number, last: number) => number} addLink Signed shared-link allocator.
     * @param {(triangle: number[], links?: number[]) => void} addTriangle Shared triangle insertion.
     * @param {Set<number>|null} [skipped=null] Intersecting frontiers excluded by subsequent polygon walks.
     * @param {number[]|null} [retainedPolygonLinks=null] Signed polygon links collected before boundary cleanup.
     * @returns {void}
     */
    static meshPolygonWithFrontierCuts(
        state,
        positions,
        vertices,
        addLink,
        addTriangle,
        skipped = null,
        retainedPolygonLinks = null
    ) {
        const links = state.links
        /**
         * Allocates through the live mesh, retaining signed orientation and IDs.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {number} Value.
         */
        const allocate = (first, last) => {
            const info = addLink(first, last)
            return info
        }
        const polygon =
            retainedPolygonLinks?.slice() ?? vertices.map((first, index) => allocate(first, vertices[(index + 1) % vertices.length]))
        /**
         * Returns oriented endpoints of a retained polygon link.
         * @param {unknown} info Info used by the operation.
         * @returns {number[]} Value.
         */
        const nodes = (info) => ReplayPolygonPredicates.orientedNodes(links, info)
        /**
         * Builds the enlarged edge box.
         * @param {number} info Info used by the operation.
         * @returns {{ min: number[], max: number[] }} Value.
         */
        const box = (info) => {
            const pair = nodes(info)
            return ReplayPolygonPredicates.buildBox(positions[pair[0]], positions[pair[1]])
        }
        /**
         * Integrates an edge sequence's signed area, including non-closed loop slices.
         * @param {unknown[]} loop Loop used by the operation.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {number} Value.
         */
        const area = (loop, first, last) => {
            if (first >= last || first >= loop.length) {
                return 0
            }
            const reference = positions[nodes(loop[first])[0]]
            let sum = 0
            for (let index = first + 1; index <= last; index += 1) {
                const pair = nodes(loop[index])
                sum += ReplayFrontierCuts.#crossFrom(reference, positions[pair[0]], positions[pair[1]])
            }
            return sum / 2
        }
        /**
         * Replaces or inserts a link and its corresponding box together.
         * @param {object} loop Input loop supplying `splice`.
         * @param {object} boxes Input boxes supplying `splice`.
         * @param {number} index Zero-based index in the current sequence.
         * @param {number[]} pair Pair used by the operation.
         * @param {boolean} [insert=false] Whether to insert.
         * @returns {number} Value.
         */
        const replace = (loop, boxes, index, pair, insert = false) => {
            const info = allocate(pair[0], pair[1])
            loop.splice(index + (insert ? 1 : 0), insert ? 0 : 1, info)
            boxes.splice(index + (insert ? 1 : 0), insert ? 0 : 1, box(info))
            return info
        }
        /**
         * Meshes an interior edge slice exactly as processLoop.
         * @param {object} loop Loop used by the operation.
         * @param {object} boxes Boxes used by the operation.
         * @param {number} first First scalar in the calculation.
         * @param {number} last Last scalar in the calculation.
         * @returns {void}
         */
        const processLoop = (loop, boxes, first, last) => {
            if (last - first - 1 >= 3) {
                mesh(loop.slice(first + 1, last), boxes.slice(first + 1, last), null)
            }
        }
        /**
         * Handles the three-link shortcut without reconstructing its edge orientation.
         * @param {unknown[]} loop Loop used by the operation.
         * @returns {boolean} Whether the operation succeeds.
         */
        const elementary = (loop) => {
            if (loop.length > 3) {
                return false
            }
            if (loop.length === 3) {
                const first = state.links.get(Math.abs(loop[0]))
                const second = state.links.get(Math.abs(loop[1]))
                const third = second.firstNode === first.firstNode || second.firstNode === first.lastNode ? second.lastNode : second.firstNode
                if (globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1') {
                    console.error('TRACE_FRONTIER_ELEMENTARY', JSON.stringify({
                    links: loop, nodes: loop.map((id) => [state.links.get(Math.abs(id)).firstNode, state.links.get(Math.abs(id)).lastNode]),
                    circleNodes: [first.firstNode, first.lastNode, third]
                }))
                }
                addTriangle([first.firstNode, first.lastNode, third], loop)
            }
            return true
        }
        /**
         * Corrects crossing frontiers, then decomposes the resulting edge sequences.
         * @param {number[]} loop Input loop supplying `splice`.
         * @param {{ min: number[], max: number[] }[]} boxes Input boxes supplying `splice`.
         * @param {Set<number>|null} skippedLinks Skipped links used by the operation.
         * @returns {void}
         */
        const mesh = (loop, boxes, skippedLinks) => {
            const trace = globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1'
            if (trace) {
                console.error('TRACE_FRONTIER_POLYGON_INPUT', JSON.stringify({ links: loop }))
            }
            if (elementary(loop)) {
                return
            }
            const smallLoopArea = 0.001 * Math.abs(area(loop, 0, loop.length - 1))
            for (let current = 0; current < loop.length - 1; current += 1) {
                let currentLink = state.links.get(Math.abs(loop[current]))
                if (!currentLink.frontier || currentLink.fixed) {
                    continue
                }
                const currentNodes = nodes(loop[current])
                for (let next = current + 1; next < loop.length; next += 1) {
                    const nextLink = state.links.get(Math.abs(loop[next]))
                    if (!nextLink.frontier || nextLink.fixed) {
                        continue
                    }
                    const nextNodes = nodes(loop[next])
                    // intSegSeg uses stored link directions, independently of polygon orientation.
                    const intersection = ReplayFrontierCuts.describeFrontierIntersection(
                        positions[currentLink.firstNode],
                        positions[currentLink.lastNode],
                        positions[nextLink.firstNode],
                        positions[nextLink.lastNode]
                    )
                    if (!intersection) {
                        continue
                    }
                    if (trace) {
                        console.error('TRACE_FRONTIER_POLYGON_INTERSECTION', JSON.stringify({
                        current, next, firstLink: loop[current], secondLink: loop[next], kind: intersection.kind, links: loop
                    }))
                    }
                    let removeFirst = false
                    let addReplacement = true
                    let removeTo = next
                    if (intersection.kind === 'cross') {
                        const loopArea =
                            area(loop, current + 1, next) +
                            ReplayFrontierCuts.#crossFrom(intersection.point, positions[currentNodes[1]], positions[nextNodes[0]]) / 2
                        if (Math.abs(loopArea) > smallLoopArea) {
                            replace(loop, boxes, next, [nextNodes[0], currentNodes[0]])
                            processLoop(loop, boxes, current, next)
                            return
                        }
                        const closeToStart =
                            ReplayFrontierCuts.#squareDistance(intersection.point, positions[nextNodes[0]]) <
                            ReplayFrontierCuts.#squareDistance(intersection.point, positions[nextNodes[1]])
                        currentNodes[1] = nextNodes[closeToStart ? 0 : 1]
                        if (closeToStart) {
                            removeTo -= 1
                        }
                        for (let index = current; skippedLinks && index <= removeTo; index += 1) {
                            skippedLinks.add(Math.abs(loop[index]))
                        }
                    } else if (intersection.kind === 'point_on_segment') {
                        const chopping = currentNodes.findIndex(
                            (node) => Math.abs(ReplayFrontierCuts.#crossFrom(positions[node], positions[nextNodes[0]], positions[nextNodes[1]])) < 1e-9
                        )
                        if (chopping >= 0) {
                            addReplacement = false
                            removeFirst = chopping === 0
                            replace(loop, boxes, next, [nextNodes[0], currentNodes[chopping]])
                            replace(loop, boxes, next, [currentNodes[chopping], nextNodes[1]], true)
                            processLoop(loop, boxes, current + chopping, removeTo)
                        } else {
                            replace(loop, boxes, current, [nextNodes[1], currentNodes[1]], true)
                            currentNodes[1] = nextNodes[1]
                            removeTo += 1
                            processLoop(loop, boxes, current + 1, removeTo)
                        }
                    } else if (intersection.kind === 'glued') {
                        if (currentNodes[1] === nextNodes[0]) {
                            currentNodes[1] = nextNodes[1]
                        }
                    } else if (intersection.kind === 'same') {
                        processLoop(loop, boxes, current, next)
                        removeFirst = true
                        addReplacement = false
                    }
                    if (addReplacement) {
                        currentLink = state.links.get(Math.abs(replace(loop, boxes, current, currentNodes)))
                    }
                    const removeFrom = removeFirst ? current : current + 1
                    loop.splice(removeFrom, removeTo - removeFrom + 1)
                    boxes.splice(removeFrom, removeTo - removeFrom + 1)
                    if (removeFirst) {
                        current -= 1
                        break
                    }
                    next = current
                }
            }
            if (trace) {
                console.error('TRACE_FRONTIER_POLYGON_CORRECTED', JSON.stringify({ links: loop }))
            }
            const pending = [{ loop, boxes }]
            while (pending.length > 0) {
                let { loop: current, boxes: currentBoxes } = pending.shift()
                while (!elementary(current)) {
                    const result = ReplayInteriorInsertion.decomposeOrderedSimplePolygon(current, currentBoxes, positions, links, allocate)
                    // The solver clears an unmeshable polygon; it does not substitute an ear-clipping fan.
                    if (!result) {
                        break
                    }
                    addTriangle(result.triangle, result.triangleLinks)
                    if (result.cutPolygon.length) {
                        pending.push({ loop: result.cutPolygon, boxes: result.cutPolygonBoxes })
                    }
                    current = result.remainingPolygon
                    currentBoxes = result.remainingPolygonBoxes
                }
            }
        }
        mesh(polygon, polygon.map(box), skipped)
    }

    /**
     * Returns segment intersection's detailed result with endpoint touch
     * disabled and point-on-segment enabled, as required for polygon triangulation.
     * @param {number[]} first First segment start.
     * @param {number[]} last First segment end.
     * @param {number[]} otherFirst Second segment start.
     * @param {number[]} otherLast Second segment end.
     * @returns {{kind: string, point?: number[]}|null} Intersection event.
     */
    static describeFrontierIntersection(first, last, otherFirst, otherLast) {
        const hashes = [
            ReplayPolygonPredicates.classifyPoint(first, last, otherFirst),
            ReplayPolygonPredicates.classifyPoint(first, last, otherLast),
            ReplayPolygonPredicates.classifyPoint(otherFirst, otherLast, first),
            ReplayPolygonPredicates.classifyPoint(otherFirst, otherLast, last)
        ]
        const sum = hashes.reduce((total, value) => total + value, 0)
        if (hashes[0] < 0 || hashes[1] < 0) {
            return sum === -1 ? { kind: 'glued' } : null
        }
        if (sum === 1) {
            return { kind: 'point_on_segment' }
        }
        if (sum === 2) {
            return { kind: 'glued' }
        }
        const direction = [last[0] - first[0], last[1] - first[1]]
        const otherDirection = [otherLast[0] - otherFirst[0], otherLast[1] - otherFirst[1]]
        const offset = [otherFirst[0] - first[0], otherFirst[1] - first[1]]
        const denominator = direction[0] * otherDirection[1] - direction[1] * otherDirection[0]
        const numerator = offset[0] * otherDirection[1] - offset[1] * otherDirection[0]
        if (Math.abs(denominator) < 2 ** -1022) {
            if (Math.abs(numerator) < 2 ** -1022 && sum < -2) {
                return { kind: 'same' }
            }
            return null
        }
        const parameter = numerator / denominator
        const otherParameter = (offset[0] * direction[1] - offset[1] * direction[0]) / denominator
        if (parameter < 1e-9 || parameter > 1 - 1e-9 || otherParameter < 1e-9 || otherParameter > 1 - 1e-9) {
            return null
        }
        return { kind: 'cross', point: [first[0] + parameter * direction[0], first[1] + parameter * direction[1]] }
    }

    /**
     * Captures the signed link IDs of a collected polygon before cleanup can delete their slots.
     * @param {object} state Working state shared by this operation with `links`.
     * @param {number[]} vertices Vertices used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static retainPolygonLinkInfos(state, vertices) {
        return vertices.map((first, index) => {
            const last = vertices[(index + 1) % vertices.length]
            const id = ReplayLinkIndex.findStoredId(state, first, last)
            const link = state.links.get(id)
            if (!link) {
                throw new Error('Missing collected polygon link before boundary cleanup')
            }
            return link.firstNode === first ? id : -id
        })
    }

    /**
     * Returns the cross product of vectors from one reference point.
     * @param {number[]} origin Origin used by the operation.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #crossFrom(origin, first, second) {
        return (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (second[0] - origin[0])
    }

    /**
     * Returns squared distance with the multiply/add operation order.
     * @param {number[]|undefined} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        return x * x + y * y
    }
}
