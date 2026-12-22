# Complementary analytic shell face order

Conical and cylindrical faces separated by other shell faces retain their original STEP shell order during mesh serialization. Sharing an analytic surface and two seam connectors does not justify exchanging two face entries according to the type of their first wire edge.

During STEP shell transfer, the reader visits faces in index order and appends each transferred face to the shell in that order. The public WASM output and the reference output-face trace confirm this order for complementary conical bands in the existing ESP comparison fixture. Public WASM output also confirms the shell order for its complementary cylindrical bands with opposed circle axes. Their sampled geometry was already correct; the later serializer swap assigned each half to the other face span.

`analytic-face-order-reference-parity.test.mjs` (`79b3499ecd01:test/src/mesh/analytic-face-order-reference-parity.test.mjs`) compares the serialized face-entry boundary geometry with the public `dist` WASM output for both surface types. Synthetic serializer tests exercise a circle-leading half followed by a separated line-leading half. The old cylindrical test asserted the compensating swap; the new reference regression first demonstrated that it assigned each half to the wrong face before that assertion was corrected.
