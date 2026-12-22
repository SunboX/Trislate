# Mixed analytic support bounds and cylinder budget precision

## Reference first divergence

To expand the shape bounding box, the importer derives the restricted cone range from the UV hull of the stored pcurve poles and computes bounds for both latitude circles. The JavaScript support-box path used `buildProjectedBsplineCurveOnSurfaceApproximation`, whose cone fallback fitted a degree-five curve. Meshing already used the reference curve projection onto a surface cubic interpolation implemented by `buildInterpolatedProjectedConicalCurveOnSurface`.

An original-pass trace of the existing mixed analytic gallery fixture established that all six cubic pole arrays on the two cone support faces match the existing producer bit for bit. The fitted support box instead extended the working radius from reference `12.153900000001373` to `12.153900000018625`. This changed the shape deflection from reference `0.04080099167345212` to source `0.04080099167347513`.

The ruled support-box producer now calls the existing reference cone pcurve producer with the working scale and transfer precision. Its computed ordinary occurrence budget is exactly the reference scalar, without a model-specific override or a new approximation.

## Cylinder consumer

Cylindrical range initialization passes the transferred face deflection directly to circular arc angular increment. The JavaScript consumer converted the preserved working budget back through the document scalar. For the remaining cylinders this changed `0.04080099167345212` into `0.04080099167345213`, enough to change the angular step and cocircular Delaunay decisions.

The consumer now reuses the preserved working deflection and minimum length when their source-provenance scalars still match. This is the same guard used by the tangential-deflection walker; a caller changing the source face budget continues to trigger ordinary conversion.

## Planar pole projection

The remaining planar diagonal differences began in UV poles, before Delaunay insertion. Original-pass reference traces established that 3D spline poles, retained parameters, raw and placed plane frames, node allocation order, range and metric all matched. Analytic curve projection first calls planar curve projection; point projection onto a plane projects every 3D spline pole along the normal using a dot/divide/add sequence. Only then does planar projection convert those poles to UV. The JavaScript producer omitted the first projection, which changes rounded UV values even for nearly coplanar poles.

The planar B-spline producer now replays both projections. All eight traced reference UV pole arrays match bit for bit. The selected original trace points and triangles are also bitwise equal to checked-in dist, independently of the diagnostic public writer.

## Verification

The new regression compares every cylinder's positions, normals, and complete oriented triangle graph against checked-in dist at default settings, inch output, and absolute linear/angular settings. The working-budget test also compares the public occurrence budget directly with an immutable original reference pass. Existing cylinder range arithmetic, projected cylinder precision, and varied synthetic rational spline cone tests pass alongside these controls.

The whole mixed analytic fixture now passes at default, inch, and absolute linear/angular settings, including hierarchy, metadata, retained-node counts, complete oriented graph, positions and normals. Maximum normal distances are `4.93e-8`, `8.43e-8`, and `4.67e-8`, respectively; the regression retains a `1e-7` normal guard. No diagonal or count prescriptions are used.

Reference evidence: immutable `/tmp/comparison-reference-oracle-plane-frame-20261019-070745/comparison-loader.js` (plane frames) and `/tmp/comparison-reference-oracle-natural-curve-20261019-064230/comparison-loader.js`, original selected-face traces `/tmp/sphere-hose-reference-support.json`, `/tmp/sphere-hose-reference-cylinders.json`, and `/tmp/sphere-hose-reference-planar.json`. The selected trace uses `recordOriginalMeshingPass: true`; the checked-in dist remains the public acceptance reference.
