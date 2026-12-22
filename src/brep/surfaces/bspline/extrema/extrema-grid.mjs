import { ExtremaGridBlocks } from './extrema-grid-blocks.mjs'
import { resolveExtremaScratch } from './extrema-workspace-cache.mjs'

/** Samples and orders initial seeds for a surface extrema search. */
export class SurfaceExtremaGrid {
    static #STRIDE = 5
    static #U = 0
    static #V = 1
    static #X = 2
    static #Y = 3
    static #Z = 4
    static #CHECK_DOWN = 1
    static #CHECK_LEFT = 2
    static #CHECK_SURROUNDING_FACES = 3
    // Surface sampling grid construction uses 2 * parameter tolerance.
    static #DIFFERENCE_TOLERANCE = 2e-9

    /**
     * Applies surface sampling grid construction and its ordered minimum/maximum owner scans.
     * Reuse the two-dimensional storage across projection targets. A workspace keeps the nodes of one
     * support, and grids of equal shape share the storage that every target overwrites. Edge/face
     * references select either their own slot or an existing owner.
     * Only independently owned root seeds escape this synchronous storage.
     * @param {object} surface Working surface.
     * @param {number[]} target Projection target.
     * @param {number[]} uParameters U sampling lattice.
     * @param {number[]} vParameters V sampling lattice.
     * @param {import('./types.mjs').ExtremaLatticeContext|null} context Cache for the current immutable support and lattice, or null.
     * @param {function(number[]): number[]} gridValue Evaluates a point on the initial grid.
     * @param {function(number[]): number[]} value Distance-probe evaluator.
     * @param {boolean} includeMaxima Whether distance extrema on an extrusion/distance extrema on a surface of revolution also request maxima.
     * @param {boolean} trace Whether to retain face-edge diagnostics.
     * @param {function(number[], number[]): number[][][]|null} [evaluateGrid=null] Optional initial grid evaluator for this surface type.
     * @param {import('./types.mjs').SurfaceGridWriter|null} [fillGrid=null] Packed grid evaluation; replaces `evaluateGrid` when given.
     * @param {import('./types.mjs').ExtremaProbeFill|null} [valueInto=null] Packed form of `value` for edge and face probes, or null.
     * @returns {import('./types.mjs').ExtremaSeed[]} Independent ordered root seeds.
     */
    static collectSeeds(
        surface,
        target,
        uParameters,
        vParameters,
        context,
        gridValue,
        value,
        includeMaxima,
        trace,
        evaluateGrid = null,
        fillGrid = null,
        valueInto = null
    ) {
        /**
         * Builds this support's lattice and scratch storage on a miss or reentrant projection.
         * @returns {import('./types.mjs').ExtremaWorkspace} New private workspace.
         */
        const build = () =>
            SurfaceExtremaGrid.#createWorkspace(uParameters, vParameters, gridValue, evaluateGrid, fillGrid, Boolean(context) && !includeMaxima)
        const workspace = context?.resolveExtremaLattice(uParameters, vParameters, build) ?? build()
        let scratch = workspace.scratch
        // A diagnostic callback or custom surface evaluator may nest a projection.
        // Never overwrite storage that its caller is still scanning.
        if (scratch.busy) {
            scratch = SurfaceExtremaGrid.#createScratch(workspace.nu, workspace.nv)
        }
        scratch.busy = true
        try {
            // The extrema lattice and its block bounds both depend only on the support. Use them
            // from the first Perform call unless the maximum scan needs all node distances.
            if (workspace.blocks && !includeMaxima) {
                ExtremaGridBlocks.classify(workspace.blocks, target, workspace.nv, scratch.corners)
            } else {
                scratch.corners.fill(ExtremaGridBlocks.ACTIVE)
            }
            SurfaceExtremaGrid.#updateNodesAndEdges(workspace, scratch, target, value, valueInto)
            return SurfaceExtremaGrid.#collectSeeds(workspace, scratch, target, value, valueInto, includeMaxima, trace)
        } finally {
            scratch.busy = false
        }
    }

    /**
     * Evaluates and retains the point-independent nodes and chords of one support's grid block.
     * @param {number[]} uParameters Ordered U lattice of the support.
     * @param {number[]} vParameters Ordered V lattice of the support.
     * @param {(uv: number[]) => number[]} evaluate point evaluation evaluator for a single grid node.
     * @param {((u: number[], v: number[]) => number[][][]|null)|null} evaluateGrid Optional block evaluator, indexed by U then V.
     * @param {import('./types.mjs').SurfaceGridWriter|null} fillGrid Optional packed block evaluator writing node XYZ into the workspace.
     * @param {boolean} prepareBlocks Whether the caller can retain bounds for subsequent minimum searches.
     * @returns {import('./types.mjs').ExtremaWorkspace} Workspace containing immutable nodes and the storage of its grid shape.
     */
    static #createWorkspace(uParameters, vParameters, evaluate, evaluateGrid, fillGrid, prepareBlocks) {
        const nu = uParameters.length
        const nv = vParameters.length
        const nodes = nu * nv
        const uEdges = (nu - 1) * nv
        const points = new Float64Array(nodes * SurfaceExtremaGrid.#STRIDE)
        const chordLengthsSquared = new Float64Array(uEdges + nu * (nv - 1))
        // The whole block is evaluated before any single-node fallback, in both forms.
        const missing = fillGrid ? fillGrid(uParameters, vParameters, points, SurfaceExtremaGrid.#STRIDE, SurfaceExtremaGrid.#X) : null
        const grid = fillGrid ? null : evaluateGrid?.(uParameters, vParameters)
        let nextMissing = 0
        // A confused chord returns its first endpoint even when the second is closer.
        // Only an ordinary grid can infer strict distance ordering from endpoint ownership.
        let hasConfusedEdge = false
        for (let u = 0; u < nu; u += 1) {
            const uParameter = uParameters[u]
            for (let v = 0; v < nv; v += 1) {
                const node = u * nv + v
                if (fillGrid && (missing === null || missing[nextMissing] !== node)) {
                    SurfaceExtremaGrid.#writeParameters(points, node, uParameter, vParameters[v])
                } else {
                    if (fillGrid) {
                        nextMissing += 1
                    }
                    const point = grid?.[u]?.[v] ?? evaluate([uParameter, vParameters[v]])
                    SurfaceExtremaGrid.#writePoint(points, node, uParameter, vParameters[v], point)
                }
                // Grid edge parameter calculation divides by the squared chord of the two grid nodes.
                // It depends only on the support, even when a new target chooses different owners.
                // NaN chords count as confused, as in the negated comparison of the scan.
                if (u > 0) {
                    const chord = SurfaceExtremaGrid.#squaredDistance(points, node - nv, points, node)
                    chordLengthsSquared[node - nv] = chord
                    hasConfusedEdge = hasConfusedEdge || !(chord > SurfaceExtremaGrid.#DIFFERENCE_TOLERANCE)
                }
                if (v > 0) {
                    const chord = SurfaceExtremaGrid.#squaredDistance(points, node - 1, points, node)
                    chordLengthsSquared[uEdges + u * (nv - 1) + v - 1] = chord
                    hasConfusedEdge = hasConfusedEdge || !(chord > SurfaceExtremaGrid.#DIFFERENCE_TOLERANCE)
                }
            }
        }
        const scratch = resolveExtremaScratch(nu, nv, SurfaceExtremaGrid.#createScratch)
        const blocks = prepareBlocks && !hasConfusedEdge ? ExtremaGridBlocks.create(points, nu, nv) : null
        return { nu, nv, nodes, points, chordLengthsSquared, hasConfusedEdge, blocks, scratch }
    }

    /**
     * Allocates the storage that every target overwrites, together with the neighbor checks of the grid shape.
     * @param {number} nu Number of U lattice parameters.
     * @param {number} nv Number of V lattice parameters.
     * @returns {import('./types.mjs').ExtremaScratch} Storage for any support sampled with this grid shape.
     */
    static #createScratch(nu, nv) {
        const nodes = nu * nv
        const uEdges = (nu - 1) * nv
        const vEdges = nu * (nv - 1)
        const faces = (nu - 1) * (nv - 1)
        const size = nodes + uEdges + vEdges + faces
        const blockColumns = Math.ceil((nv - 1) / ExtremaGridBlocks.SIZE)
        const minimumRule = new Uint8Array(size)
        const uStart = nodes
        const vStart = nodes + uEdges
        for (let u = 0; u < nu; u += 1) {
            for (let v = 0; v < nv; v += 1) {
                const node = u * nv + v
                const borderU = u === 0 || u + 1 === nu
                const borderV = v === 0 || v + 1 === nv
                // Surface distance minimization checks the element type and its one-based
                // grid indices. Both belong to the immutable lattice. A zero rule marks
                // faces, boundary edges and corners, which are unconditional minimum seeds.
                if (!borderU || !borderV) {
                    if (borderU) {
                        minimumRule[node] = SurfaceExtremaGrid.#CHECK_DOWN
                    } else if (borderV) {
                        minimumRule[node] = SurfaceExtremaGrid.#CHECK_LEFT
                    } else {
                        minimumRule[node] = SurfaceExtremaGrid.#CHECK_SURROUNDING_FACES
                    }
                }
                if (u + 1 < nu && !borderV) {
                    minimumRule[uStart + node] = SurfaceExtremaGrid.#CHECK_DOWN
                }
                if (v + 1 < nv && !borderU) {
                    minimumRule[vStart + u * (nv - 1) + v] = SurfaceExtremaGrid.#CHECK_LEFT
                }
            }
        }
        return {
            nu,
            nv,
            uStart,
            vStart,
            faceStart: vStart + vEdges,
            distances: new Float64Array(size),
            probes: new Float64Array((size - nodes) * SurfaceExtremaGrid.#STRIDE),
            minimumRule,
            uEdges: new Int32Array(uEdges),
            vEdges: new Int32Array(vEdges),
            faces: new Int32Array(faces),
            insideU: new Int32Array(uEdges),
            insideV: new Int32Array(vEdges),
            corners: new Int32Array(Math.ceil((nu - 1) / ExtremaGridBlocks.SIZE) * blockColumns),
            runs: new Int32Array(2 * blockColumns),
            borderRuns: new Int32Array(2 * blockColumns),
            busy: false
        }
    }

    /**
     * Writes one independently evaluated point without changing its component arithmetic.
     * @param {Float64Array} data Packed UV and XYZ coordinates.
     * @param {number} slot Index of the node, edge, or face to write.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static #writePoint(data, slot, u, v, point) {
        const offset = slot * SurfaceExtremaGrid.#STRIDE
        data[offset + SurfaceExtremaGrid.#U] = u
        data[offset + SurfaceExtremaGrid.#V] = v
        data[offset + SurfaceExtremaGrid.#X] = point[0]
        data[offset + SurfaceExtremaGrid.#Y] = point[1]
        data[offset + SurfaceExtremaGrid.#Z] = point[2]
    }

    /**
     * Completes a slot whose XYZ a packed grid evaluation already wrote.
     * @param {Float64Array} data Packed UV and XYZ coordinates.
     * @param {number} slot Index of the node to complete.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {void}
     */
    static #writeParameters(data, slot, u, v) {
        const offset = slot * SurfaceExtremaGrid.#STRIDE
        data[offset + SurfaceExtremaGrid.#U] = u
        data[offset + SurfaceExtremaGrid.#V] = v
    }

    /**
     * Evaluates one target-dependent edge or face probe into its slot.
     * The packed probe reads the UV stored in the slot and writes XYZ behind it. It fails exactly where
     * the ordinary probe returns null, and that failure takes the same `#writePoint` rejection.
     * @param {Float64Array} data Packed UV and XYZ coordinates.
     * @param {number} slot Edge or face slot receiving the probe.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {(uv: number[]) => number[]} evaluate Ordinary surface point evaluation probe.
     * @param {import('./types.mjs').ExtremaProbeFill|null} evaluateInto Packed surface point evaluation probe, or null.
     * @returns {void}
     * @throws {TypeError} When the probe cannot evaluate the surface, as with a null ordinary probe point.
     */
    static #writeProbe(data, slot, u, v, evaluate, evaluateInto) {
        if (evaluateInto === null) {
            SurfaceExtremaGrid.#writePoint(data, slot, u, v, evaluate([u, v]))
            return
        }
        SurfaceExtremaGrid.#writeParameters(data, slot, u, v)
        if (!evaluateInto(data, slot * SurfaceExtremaGrid.#STRIDE)) {
            // The ordinary probe returns null here; `#writePoint` rejects it with the same TypeError.
            SurfaceExtremaGrid.#writePoint(data, slot, u, v, null)
        }
    }

    /**
     * Computes squared 3D distance in the same axis and summation order.
     * @param {Float64Array} firstData Packed coordinates holding the first point.
     * @param {number} first Record of the first point in `firstData`.
     * @param {Float64Array} secondData Packed coordinates holding the second point.
     * @param {number} second Record of the second point in `secondData`.
     * @returns {number} Squared Cartesian distance.
     */
    static #squaredDistance(firstData, first, secondData, second) {
        const a = first * SurfaceExtremaGrid.#STRIDE
        const b = second * SurfaceExtremaGrid.#STRIDE
        const x = firstData[a + SurfaceExtremaGrid.#X] - secondData[b + SurfaceExtremaGrid.#X]
        const y = firstData[a + SurfaceExtremaGrid.#Y] - secondData[b + SurfaceExtremaGrid.#Y]
        const z = firstData[a + SurfaceExtremaGrid.#Z] - secondData[b + SurfaceExtremaGrid.#Z]
        return x * x + y * y + z * z
    }

    /**
     * Computes the squared distance of two owners, each a lattice node or a probe of the current target.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes.
     * @param {Float64Array} probes Edge and face probes; the probe of slot `nodes` comes first.
     * @param {number} first First owner slot.
     * @param {number} second Second owner slot.
     * @returns {number} Squared Cartesian distance.
     */
    static #squaredOwnerDistance(workspace, probes, first, second) {
        const { nodes, points } = workspace
        return SurfaceExtremaGrid.#squaredDistance(
            first < nodes ? points : probes,
            first < nodes ? first : first - nodes,
            second < nodes ? points : probes,
            second < nodes ? second : second - nodes
        )
    }

    /**
     * Measures the target's squared distance to one packed probe or selected corner node.
     * @param {Float64Array} data Packed UV and XYZ coordinates.
     * @param {number} node Record index in the packed coordinates.
     * @param {number[]} target Cartesian projection target.
     * @param {Float64Array} distances Target-specific squared distances indexed by slot.
     * @param {number} slot Slot of this probe or node in the distances array.
     * @returns {void}
     */
    static #measure(data, node, target, distances, slot) {
        const offset = node * SurfaceExtremaGrid.#STRIDE + SurfaceExtremaGrid.#X
        const x = target[0] - data[offset]
        const y = target[1] - data[offset + 1]
        const z = target[2] - data[offset + 2]
        distances[slot] = x * x + y * y + z * z
    }

    /**
     * Evaluates the interior branch of grid edge parameter calculation.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes.
     * @param {import('./types.mjs').ExtremaScratch} scratch Receives the edge probe and its distance.
     * @param {number} lengthSquared Squared chord length of the initial grid edge.
     * @param {number} first Node of the first endpoint.
     * @param {number} second Node of the second endpoint.
     * @param {number} slot Slot reserved for the interior edge.
     * @param {number[]} target Cartesian projection target.
     * @param {boolean} isU Whether to interpolate the U parameter.
     * @param {(uv: number[]) => number[]} evaluate Surface point evaluation evaluator at the projected parameters.
     * @param {import('./types.mjs').ExtremaProbeFill|null} evaluateInto Packed form of `evaluate`, or null.
     * @returns {void}
     */
    static #projectEdge(workspace, scratch, lengthSquared, first, second, slot, target, isU, evaluate, evaluateInto) {
        const { points } = workspace
        const a = first * SurfaceExtremaGrid.#STRIDE
        const b = second * SurfaceExtremaGrid.#STRIDE
        const dx = target[0] - points[a + SurfaceExtremaGrid.#X]
        const dy = target[1] - points[a + SurfaceExtremaGrid.#Y]
        const dz = target[2] - points[a + SurfaceExtremaGrid.#Z]
        const ex = points[b + SurfaceExtremaGrid.#X] - points[a + SurfaceExtremaGrid.#X]
        const ey = points[b + SurfaceExtremaGrid.#Y] - points[a + SurfaceExtremaGrid.#Y]
        const ez = points[b + SurfaceExtremaGrid.#Z] - points[a + SurfaceExtremaGrid.#Z]
        const ratio = (dx * ex + dy * ey + dz * ez) / lengthSquared
        const u = isU
            ? points[a + SurfaceExtremaGrid.#U] + ratio * (points[b + SurfaceExtremaGrid.#U] - points[a + SurfaceExtremaGrid.#U])
            : points[a + SurfaceExtremaGrid.#U]
        const v = isU
            ? points[a + SurfaceExtremaGrid.#V]
            : points[a + SurfaceExtremaGrid.#V] + ratio * (points[b + SurfaceExtremaGrid.#V] - points[a + SurfaceExtremaGrid.#V])
        const probe = slot - workspace.nodes
        SurfaceExtremaGrid.#writeProbe(scratch.probes, probe, u, v, evaluate, evaluateInto)
        SurfaceExtremaGrid.#measure(scratch.probes, probe, target, scratch.distances, slot)
    }

    /**
     * Lists the maximal runs of face columns that need the ordinary scan in one or two adjacent block rows.
     * @param {Int32Array} corners Face corner of every block, or {@link ExtremaGridBlocks.ACTIVE}, in U-major order.
     * @param {number} firstRow First block row.
     * @param {number} lastRow Last block row, equal to `firstRow` or its successor.
     * @param {number} columns Number of blocks per row.
     * @param {number} faceColumns Number of faces per lattice row.
     * @param {Int32Array} runs Receives the first face column and the end of each run in ascending order.
     * @returns {number} Number of runs.
     */
    static #collectRuns(corners, firstRow, lastRow, columns, faceColumns, runs) {
        const upper = firstRow * columns
        const lower = lastRow * columns
        let count = 0
        let isOpen = false
        for (let column = 0; column < columns; column += 1) {
            const isActive = corners[upper + column] === ExtremaGridBlocks.ACTIVE || corners[lower + column] === ExtremaGridBlocks.ACTIVE
            if (isActive && !isOpen) {
                runs[2 * count] = column * ExtremaGridBlocks.SIZE
            } else if (!isActive && isOpen) {
                runs[2 * count + 1] = column * ExtremaGridBlocks.SIZE
                count += 1
            }
            isOpen = isActive
        }
        if (isOpen) {
            runs[2 * count + 1] = faceColumns
            count += 1
        }
        return count
    }

    /**
     * Classifies the edges from the endpoint-distance predicate before evaluating interior probes.
     * Only the latter call surface point evaluation and affect the selected knot span. Both queues
     * retain ascending node indices so merging them computes surface search grid construction's U-then-V traversal.
     * Edges of a block with a known face corner all select a node. They are neither measured nor
     * classified, and no later step reads them.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes and chords.
     * @param {import('./types.mjs').ExtremaScratch} scratch Storage whose distances and edge owners will be updated.
     * @param {number[]} target Cartesian projection target.
     * @param {(uv: number[]) => number[]} evaluate Surface point evaluation evaluator at each edge or face probe.
     * @param {import('./types.mjs').ExtremaProbeFill|null} evaluateInto Packed form of `evaluate`, or null.
     * @returns {void}
     */
    static #updateNodesAndEdges(workspace, scratch, target, evaluate, evaluateInto) {
        const { nu, nv, chordLengthsSquared } = workspace
        const { corners, runs, borderRuns, insideU, insideV, uStart, vStart } = scratch
        const faceColumns = nv - 1
        const columns = Math.ceil(faceColumns / ExtremaGridBlocks.SIZE)
        const lastBlockRow = Math.ceil((nu - 1) / ExtremaGridBlocks.SIZE) - 1
        let runCount = 0
        let countU = 0
        let countV = 0
        for (let u = 0; u < nu; u += 1) {
            const row = u * nv
            // A node row on a block border serves the faces on both of its sides.
            const isBorder = u % ExtremaGridBlocks.SIZE === 0
            let nodeRuns = runs
            let nodeRunCount = runCount
            let blockRow = 0
            if (isBorder) {
                blockRow = Math.min(u / ExtremaGridBlocks.SIZE, lastBlockRow)
                nodeRuns = borderRuns
                nodeRunCount = SurfaceExtremaGrid.#collectRuns(
                    corners, Math.max(u / ExtremaGridBlocks.SIZE - 1, 0), blockRow, columns, faceColumns, borderRuns
                )
            }
            for (let run = 0; run < nodeRunCount; run += 1) {
                const first = nodeRuns[2 * run]
                const last = nodeRuns[2 * run + 1]
                countV = SurfaceExtremaGrid.#measureRow(workspace, scratch, row + first, row + last, u, target, countV)
            }
            for (let run = 0; run < runCount; run += 1) {
                const first = row - nv + runs[2 * run]
                const end = row - nv + runs[2 * run + 1] + 1
                countU = SurfaceExtremaGrid.#classifyUEdges(workspace, scratch, first, end, countU)
            }
            if (isBorder) {
                runCount = SurfaceExtremaGrid.#collectRuns(corners, blockRow, blockRow, columns, faceColumns, runs)
            }
        }
        let nextU = 0
        let nextV = 0
        while (nextU < countU || nextV < countV) {
            const firstU = nextU < countU ? insideU[nextU] : Infinity
            const firstV = nextV < countV ? insideV[nextV] : Infinity
            if (firstU <= firstV) {
                SurfaceExtremaGrid.#projectEdge(
                    workspace,
                    scratch,
                    chordLengthsSquared[firstU],
                    firstU,
                    firstU + nv,
                    uStart + firstU,
                    target,
                    true,
                    evaluate,
                    evaluateInto
                )
                nextU += 1
            } else {
                // Each V-edge row has one fewer entry than the node row.
                const slot = vStart + firstV - Math.floor(firstV / nv)
                SurfaceExtremaGrid.#projectEdge(
                    workspace, scratch, chordLengthsSquared[slot - uStart], firstV, firstV + 1, slot, target, false, evaluate, evaluateInto
                )
                nextV += 1
            }
        }
    }

    /**
     * Selects the nearest endpoint if grid edge parameter calculation does not need a point evaluation probe.
     * A confused chord always keeps its first node, even if the second node is closer.
     * @param {number} chord Squared edge length.
     * @param {number} difference First squared target distance minus the second.
     * @param {number} first Index of the first node.
     * @param {number} second Index of the second node.
     * @returns {number} Selected node index, or -1 for an interior projection.
     */
    static #edgeEndpoint(chord, difference, first, second) {
        const threshold = chord - SurfaceExtremaGrid.#DIFFERENCE_TOLERANCE
        if (threshold <= 0 || difference <= -threshold) {
            return first
        }
        return difference >= threshold ? second : -1
    }

    /**
     * Fuses surface search grid construction's distance scan with the V-edge tests in one contiguous node run.
     * A V edge needs only the new squared distance and its predecessor. Interior point evaluation calls
     * remain queued until both axes are classified to preserve the adaptor's knot-span order.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Packed lattice and squared chords.
     * @param {import('./types.mjs').ExtremaScratch} scratch Receives node distances, V owners and queued interior edges.
     * @param {number} first First node in this row segment.
     * @param {number} last Last node in the segment, inclusive.
     * @param {number} u Row index. There is one fewer V edge than nodes per row.
     * @param {number[]} target Projection target in working coordinates.
     * @param {number} count Previous length of the V queue.
     * @returns {number} Updated length of the V queue.
     */
    static #measureRow(workspace, scratch, first, last, u, target, count) {
        const { points, chordLengthsSquared } = workspace
        const { distances, vEdges, insideV, vStart, uStart } = scratch
        const tx = target[0]
        const ty = target[1]
        const tz = target[2]
        let offset = first * SurfaceExtremaGrid.#STRIDE + SurfaceExtremaGrid.#X
        let dx = tx - points[offset]
        let dy = ty - points[offset + 1]
        let dz = tz - points[offset + 2]
        let previous = dx * dx + dy * dy + dz * dz
        distances[first] = previous
        for (let node = first; node < last; node += 1) {
            offset += SurfaceExtremaGrid.#STRIDE
            dx = tx - points[offset]
            dy = ty - points[offset + 1]
            dz = tz - points[offset + 2]
            const current = dx * dx + dy * dy + dz * dz
            distances[node + 1] = current
            const slot = vStart + node - u
            const endpoint = SurfaceExtremaGrid.#edgeEndpoint(chordLengthsSquared[slot - uStart], previous - current, node, node + 1)
            if (endpoint < 0) {
                insideV[count] = node
                count += 1
            }
            vEdges[node - u] = endpoint < 0 ? slot : endpoint
            previous = current
        }
        return count
    }

    /**
     * Classifies each U edge after both rows of squared distances are available.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Packed lattice and squared chords.
     * @param {import('./types.mjs').ExtremaScratch} scratch Receives U owners and queued interior edges.
     * @param {number} first First node starting a U edge.
     * @param {number} end Node after the last U edge start.
     * @param {number} count Previous length of the U queue.
     * @returns {number} Updated length of the U queue.
     */
    static #classifyUEdges(workspace, scratch, first, end, count) {
        const { nv, chordLengthsSquared } = workspace
        const { distances, uStart, uEdges, insideU } = scratch
        for (let node = first; node < end; node += 1) {
            const endpoint = SurfaceExtremaGrid.#edgeEndpoint(chordLengthsSquared[node], distances[node] - distances[node + nv], node, node + nv)
            if (endpoint < 0) {
                insideU[count] = node
                count += 1
            }
            uEdges[node] = endpoint < 0 ? node + uStart : endpoint
        }
        return count
    }

    /**
     * Returns a seed detached from all storage reused by the next projection.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice owning the selected slot.
     * @param {import('./types.mjs').ExtremaScratch} scratch Distances, owners and probes of the current target.
     * @param {number} slot Selected node, edge, or face.
     * @param {boolean} trace Whether to include the bounding edges of face seeds.
     * @returns {import('./types.mjs').ExtremaSeed} Independent seed with one-based indices.
     */
    static #copySeed(workspace, scratch, slot, trace) {
        const { nodes, nv, points } = workspace
        const { probes, distances, uEdges, vEdges, uStart, vStart, faceStart } = scratch
        let type = 'node'
        let start = 0
        if (slot >= faceStart) {
            type = 'face'
            start = faceStart
        } else if (slot >= vStart) {
            type = 'v_edge'
            start = vStart
        } else if (slot >= uStart) {
            type = 'u_edge'
            start = uStart
        }
        const localIndex = slot - start
        const columns = slot >= vStart ? nv - 1 : nv
        const data = slot < nodes ? points : probes
        const offset = (slot < nodes ? slot : slot - nodes) * SurfaceExtremaGrid.#STRIDE
        const seed = {
            u: data[offset + SurfaceExtremaGrid.#U],
            v: data[offset + SurfaceExtremaGrid.#V],
            point: [data[offset + SurfaceExtremaGrid.#X], data[offset + SurfaceExtremaGrid.#Y], data[offset + SurfaceExtremaGrid.#Z]],
            distance: distances[slot],
            type,
            uIndex: Math.floor(localIndex / columns) + 1,
            vIndex: (localIndex % columns) + 1
        }
        if (trace && type === 'face') {
            const u = seed.uIndex - 1
            const v = seed.vIndex - 1
            /**
             * Copies the recorded UV of a bounding edge owner.
             * @param {number} index Owner slot in the grid.
             * @returns {number[]} Independent UV pair.
             */
            const uv = (index) => [
                SurfaceExtremaGrid.#ownerParameter(workspace, probes, index, SurfaceExtremaGrid.#U),
                SurfaceExtremaGrid.#ownerParameter(workspace, probes, index, SurfaceExtremaGrid.#V)
            ]
            seed.debugEdges = {
                lowerUEdge: uv(uEdges[u * nv + v]),
                upperUEdge: uv(uEdges[u * nv + v + 1]),
                lowerVEdge: uv(vEdges[u * (nv - 1) + v]),
                upperVEdge: uv(vEdges[(u + 1) * (nv - 1) + v])
            }
        }
        return seed
    }

    /**
     * Reads one surface parameter of an owner, a lattice node or a probe of the current target.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes.
     * @param {Float64Array} probes Edge and face probes; the probe of slot `nodes` comes first.
     * @param {number} slot Owner slot.
     * @param {number} axis Parameter index inside the record.
     * @returns {number} U or V of the owner.
     */
    static #ownerParameter(workspace, probes, slot, axis) {
        const { nodes } = workspace
        return slot < nodes
            ? workspace.points[slot * SurfaceExtremaGrid.#STRIDE + axis]
            : probes[(slot - nodes) * SurfaceExtremaGrid.#STRIDE + axis]
    }

    /**
     * Select each face owner and record its minimum before advancing. Test
     * only previously visited neighbors (down, left and lower left). Maxima follow
     * the minima in traversal order, and no seed escapes until the scan finishes.
     * Each lattice row is scanned by a single-loop helper: an optimizing compiler that entered a
     * long inner loop on-stack would otherwise deoptimize at every return to the row loop.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes and chords.
     * @param {import('./types.mjs').ExtremaScratch} scratch Storage with updated node distances and edge owners.
     * @param {number[]} target Projection target in the support's working coordinates.
     * @param {(uv: number[]) => number[]} evaluate Surface point evaluation for an interior face probe.
     * @param {import('./types.mjs').ExtremaProbeFill|null} evaluateInto Packed form of `evaluate`, or null.
     * @param {boolean} includeMaxima Whether to append the local maximum nodes.
     * @param {boolean} trace Whether to retain the bounding-edge parameters of face seeds.
     * @returns {import('./types.mjs').ExtremaSeed[]} Ordered, independently owned extrema seeds.
     */
    static #collectSeeds(workspace, scratch, target, evaluate, evaluateInto, includeMaxima, trace) {
        const { nu, nv } = workspace
        const { corners, runs } = scratch
        const columns = Math.ceil((nv - 1) / ExtremaGridBlocks.SIZE)
        const seeds = []
        let runCount = 0
        for (let u = 0; u < nu - 1; u += 1) {
            const isFirstRow = u % ExtremaGridBlocks.SIZE === 0
            if (isFirstRow) {
                const blockRow = u / ExtremaGridBlocks.SIZE
                runCount = SurfaceExtremaGrid.#collectRuns(corners, blockRow, blockRow, columns, nv - 1, runs)
            }
            // Faces of a block with one known corner own distinct nodes, so a minimum needs a face of
            // another block below or to the left, or a node on the U border of the lattice.
            const scansCorners = isFirstRow || u === nu - 2
            let column = 0
            for (let run = 0; run < runCount; run += 1) {
                const first = runs[2 * run]
                if (scansCorners) {
                    SurfaceExtremaGrid.#collectCornerRow(workspace, scratch, u, column, first, target, trace, seeds)
                }
                column = runs[2 * run + 1]
                SurfaceExtremaGrid.#collectMinimumRow(workspace, scratch, u, first, column, target, evaluate, evaluateInto, trace, seeds)
            }
            if (scansCorners) {
                SurfaceExtremaGrid.#collectCornerRow(workspace, scratch, u, column, nv - 1, target, trace, seeds)
            }
        }
        if (includeMaxima) {
            for (let u = 0; u < nu; u += 1) {
                SurfaceExtremaGrid.#collectMaximumRow(workspace, scratch, u, trace, seeds)
            }
        }
        return seeds
    }

    /**
     * Appends the minima of row `u` in consecutive blocks whose faces all own the same relative corner.
     * Surface distance minimization compares each owned node to the preceding U and V faces, except
     * at grid boundaries. Within a block those faces always own distinct nodes. Only its first
     * row and column (or the final grid row or column) can therefore contribute a minimum.
     * Save only the last row and column that subsequent blocks may read.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes.
     * @param {import('./types.mjs').ExtremaScratch} scratch Storage receiving face owners and seed distances.
     * @param {number} u Face row index.
     * @param {number} first First face column, at the start of a block.
     * @param {number} end Face column after the last block, equal to `first` when there is none.
     * @param {number[]} target Projection target in the support's working coordinates.
     * @param {boolean} trace Whether to retain the bounding-edge parameters of seeds.
     * @param {import('./types.mjs').ExtremaSeed[]} seeds Ordered seeds; this row's minima are appended.
     * @returns {void}
     */
    static #collectCornerRow(workspace, scratch, u, first, end, target, trace, seeds) {
        const { nu, nv } = workspace
        const { corners, faces } = scratch
        const size = ExtremaGridBlocks.SIZE
        const firstBlock = Math.floor(u / size) * Math.ceil((nv - 1) / size)
        const lastRow = Math.min(u + size, nu - 1) - 1
        for (let v = first; v < end; v += size) {
            const offset = corners[firstBlock + Math.floor(v / size)]
            const lastColumn = Math.min(v + size, end) - 1
            if (u % size === 0) {
                for (let row = u; row < lastRow; row += 1) {
                    faces[row * (nv - 1) + lastColumn] = row * nv + lastColumn + offset
                }
                for (let column = v; column <= lastColumn; column += 1) {
                    faces[lastRow * (nv - 1) + column] = lastRow * nv + column + offset
                }
            }
            // An owner at the far end of either axis can only be a minimum on that grid border.
            if ((offset >= nv ? u !== nu - 2 : u % size !== 0) || (offset % nv !== 0 && lastColumn !== nv - 2)) {
                continue
            }
            const column = offset % nv !== 0 ? lastColumn : v
            const slot = u * nv + column + offset
            if (SurfaceExtremaGrid.#isMinimum(scratch, slot, u, column, nv)) {
                SurfaceExtremaGrid.#measure(workspace.points, slot, target, scratch.distances, slot)
                seeds.push(SurfaceExtremaGrid.#copySeed(workspace, scratch, slot, trace))
            }
        }
    }

    /**
     * Applies the neighbor checks of surface distance minimization to the owner of face `(u, v)`.
     * @param {import('./types.mjs').ExtremaScratch} scratch Owners of all faces up to this one.
     * @param {number} slot Owner of the face.
     * @param {number} u Face row index.
     * @param {number} v Face column index.
     * @param {number} nv Number of nodes per lattice row.
     * @returns {boolean} Whether the owner is a minimum recorded at this face.
     */
    static #isMinimum(scratch, slot, u, v, nv) {
        const { faces } = scratch
        const rule = scratch.minimumRule[slot]
        const index = u * (nv - 1) + v
        if (rule === SurfaceExtremaGrid.#CHECK_DOWN) {
            return v > 0 && faces[index - 1] === slot
        }
        if (rule === SurfaceExtremaGrid.#CHECK_LEFT) {
            return u > 0 && faces[index - (nv - 1)] === slot
        }
        if (rule === SurfaceExtremaGrid.#CHECK_SURROUNDING_FACES) {
            return (
                slot === u * nv + v &&
                u > 0 &&
                v > 0 &&
                faces[index - 1] === slot &&
                faces[index - nv] === slot &&
                faces[index - (nv - 1)] === slot
            )
        }
        return true
    }

    /**
     * Resolves the owners of consecutive faces in lattice row `u` in increasing V and appends their
     * minima to `seeds`, in the order of surface distance minimization's face scan.
     * Writes face owners and interior face probes into the scratch storage.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes and chords.
     * @param {import('./types.mjs').ExtremaScratch} scratch Storage with updated node distances and edge owners.
     * @param {number} u Face row index, from 0 to `nu - 2`.
     * @param {number} first First face column.
     * @param {number} end Face column after the last one.
     * @param {number[]} target Projection target in the support's working coordinates.
     * @param {(uv: number[]) => number[]} evaluate Surface point evaluation for an interior face probe.
     * @param {import('./types.mjs').ExtremaProbeFill|null} evaluateInto Packed form of `evaluate`, or null.
     * @param {boolean} trace Whether to retain the bounding-edge parameters of face seeds.
     * @param {import('./types.mjs').ExtremaSeed[]} seeds Ordered seeds; this row's minima are appended.
     * @returns {void}
     */
    static #collectMinimumRow(workspace, scratch, u, first, end, target, evaluate, evaluateInto, trace, seeds) {
        const { nv, nodes, hasConfusedEdge } = workspace
        const { uEdges, vEdges, distances, faces, probes } = scratch
        for (let v = first; v < end; v += 1) {
            const index = u * (nv - 1) + v
            const lowerU = uEdges[u * nv + v]
            const upperU = uEdges[u * nv + v + 1]
            const lowerV = vEdges[index]
            const upperV = vEdges[index + nv - 1]
            const lowerVertex = u * nv + v
            let slot
            if (!hasConfusedEdge && lowerU < nodes && upperU === lowerU + 1 && lowerV < nodes && upperV === lowerV + nv) {
                // Aligned edge owners select the nearer endpoint along each of the two axes.
                // The tested U endpoints form an ordinary V edge with a node owner; the
                // face 'outside' inequality has therefore already passed, strictly
                // ordering both nodes. Both pairs have the same unique closest corner.
                slot = lowerU + (lowerV - lowerVertex)
                // Perform can report an interior node only at the face starting there. Keep its
                // owner for later neighbors even when the current face cannot emit a seed.
                if (slot !== lowerVertex && scratch.minimumRule[slot] === SurfaceExtremaGrid.#CHECK_SURROUNDING_FACES) {
                    faces[index] = slot
                    continue
                }
            } else {
                // When both U edges selected endpoints on the same V edge, surface search grid construction already
                // measured this exact pair of nodes when it created the lattice.
                let chord
                if (lowerU < nodes && upperU === lowerU + 1) {
                    const vEdge = lowerU === u * nv + v ? index : index + nv - 1
                    chord = workspace.chordLengthsSquared[uEdges.length + vEdge]
                } else {
                    chord = SurfaceExtremaGrid.#squaredOwnerDistance(workspace, probes, lowerU, upperU)
                }
                let outside = Math.abs(distances[lowerU] - distances[upperU]) >= chord - SurfaceExtremaGrid.#DIFFERENCE_TOLERANCE
                if (!outside) {
                    outside =
                        Math.abs(distances[lowerV] - distances[upperV]) >=
                        SurfaceExtremaGrid.#squaredOwnerDistance(workspace, probes, lowerV, upperV) -
                            SurfaceExtremaGrid.#DIFFERENCE_TOLERANCE
                }
                if (outside) {
                    const closestU = distances[lowerU] < distances[upperU] ? lowerU : upperU
                    const closestV = distances[lowerV] < distances[upperV] ? lowerV : upperV
                    slot = distances[closestU] < distances[closestV] ? closestU : closestV
                } else {
                    slot = scratch.faceStart + index
                    const uParameter =
                        0.5 *
                        (SurfaceExtremaGrid.#ownerParameter(workspace, probes, lowerU, SurfaceExtremaGrid.#U) +
                            SurfaceExtremaGrid.#ownerParameter(workspace, probes, upperU, SurfaceExtremaGrid.#U))
                    const vParameter =
                        0.5 *
                        (SurfaceExtremaGrid.#ownerParameter(workspace, probes, lowerV, SurfaceExtremaGrid.#V) +
                            SurfaceExtremaGrid.#ownerParameter(workspace, probes, upperV, SurfaceExtremaGrid.#V))
                    SurfaceExtremaGrid.#writeProbe(probes, slot - nodes, uParameter, vParameter, evaluate, evaluateInto)
                    SurfaceExtremaGrid.#measure(probes, slot - nodes, target, distances, slot)
                }
            }
            faces[index] = slot
            if (SurfaceExtremaGrid.#isMinimum(scratch, slot, u, v, nv)) {
                seeds.push(SurfaceExtremaGrid.#copySeed(workspace, scratch, slot, trace))
            }
        }
    }

    /**
     * Appends the local maximum nodes of lattice row `u` in increasing V. A node is a maximum when
     * no existing neighbor among its eight surrounding nodes is farther from the target.
     * @param {import('./types.mjs').ExtremaWorkspace} workspace Lattice nodes.
     * @param {import('./types.mjs').ExtremaScratch} scratch Storage with updated node distances.
     * @param {number} u Node row index, from 0 to `nu - 1`.
     * @param {boolean} trace Whether to retain the bounding-edge parameters of seeds.
     * @param {import('./types.mjs').ExtremaSeed[]} seeds Ordered seeds; this row's maxima are appended.
     * @returns {void}
     */
    static #collectMaximumRow(workspace, scratch, u, trace, seeds) {
        const { nu, nv } = workspace
        const { distances } = scratch
        for (let v = 0; v < nv; v += 1) {
            const slot = u * nv + v
            if (SurfaceExtremaGrid.#isLocalMaximum(distances, nu, nv, u, v)) {
                seeds.push(SurfaceExtremaGrid.#copySeed(workspace, scratch, slot, trace))
            }
        }
    }

    /**
     * Tests whether node `(u, v)` is at least as far from the target as each of its existing
     * neighbors. A missing neighbor counts as distance -1; a NaN distance fails the test.
     * @param {ArrayLike<number>} distances Squared node distances in row-major `u * nv + v` order.
     * @param {number} nu Node count along U.
     * @param {number} nv Node count along V.
     * @param {number} u Node row index.
     * @param {number} v Node column index.
     * @returns {boolean} Whether no neighbor distance exceeds, or is unordered with, the node's own.
     */
    static #isLocalMaximum(distances, nu, nv, u, v) {
        const distance = distances[u * nv + v]
        for (let du = -1; du <= 1; du += 1) {
            for (let dv = -1; dv <= 1; dv += 1) {
                if (du === 0 && dv === 0) {
                    continue
                }
                const ou = u + du
                const ov = v + dv
                const otherDistance = ou >= 0 && ou < nu && ov >= 0 && ov < nv ? distances[ou * nv + ov] : -1
                if (!(otherDistance <= distance)) {
                    return false
                }
            }
        }
        return true
    }
}
