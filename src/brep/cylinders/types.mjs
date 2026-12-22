/**
 * @typedef {[number, number]} ParameterRange
 * @typedef {{type: 'line', origin: number[], direction: number[]}} WorkingLine
 * @typedef {{type: 'bspline_curve', controlPoints: number[][]}} WorkingSpline
 * @typedef {WorkingLine|WorkingSpline} WorkingPcurve
 * @typedef {{parameter: number, uv: number[], pcurve: WorkingPcurve}} PcurveSample
 * @typedef {{pcurve: WorkingPcurve, domain: ParameterRange, samples: PcurveSample[], reversed: boolean}} PcurveChain
 * @typedef {PcurveChain & {physical: {endpoints: {id: number, tolerance: number}[]}}} PhysicalChain
 */

export {}
