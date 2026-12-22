import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'

/** Combines polyline rails and measures the geometry used to sample a strip. */
export class ExtrusionRailGeometry {
    /**
     * Reports the shortest distance from one point to a line segment.
     *
     * @param {number[]} point Query point.
     * @param {number[]} start Segment start.
     * @param {number[]} end Segment end.
     * @returns {number} Point-to-segment distance.
     * @internal
     */
    static pointDistanceToSegment(point, start, end) {
        const direction = [end[0] - start[0], end[1] - start[1], end[2] - start[2]]
        const lengthSquared = direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2
        if (lengthSquared < 1e-12) {
            return CircularRailSampling.pointDistance(point, start)
        }

        const projection = Math.max(
            0,
            Math.min(
                1,
                ((point[0] - start[0]) * direction[0] + (point[1] - start[1]) * direction[1] + (point[2] - start[2]) * direction[2]) /
                    lengthSquared
            )
        )
        const closest = [start[0] + direction[0] * projection, start[1] + direction[1] * projection, start[2] + direction[2] * projection]
        return CircularRailSampling.pointDistance(point, closest)
    }

    /**
     * Estimates one representative radius for a trimmed conical strip.
     *
     * @param {object} surface Conical surface descriptor.
     * @param {{position: number[], uv: number[]}[]} loop Loop samples.
     * @returns {number} Approximate strip radius.
     * @internal
     */
    static estimateTrimmedStripRadius(surface, loop) {
        const averageV = loop.reduce((sum, sample) => sum + sample.uv[1], 0) / Math.max(loop.length, 1)
        return Math.abs(surface.radius + Math.tan(surface.semiAngle) * averageV)
    }
}
