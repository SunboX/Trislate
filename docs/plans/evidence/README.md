# Verification archives

These records refer to the development archive that predates the GitHub repository.
The GitHub history starts with the source snapshot for Trislate 1.0.0. The archive commits,
retired inputs and raw measurements are absent from this checkout and the npm package.
For current tests, follow the [generated scene procedure](../../performance-tooling.md#exact-output-across-the-gallery).

The development archive stores the October 2026 measurements, program snapshots, logs and their original JSON indexes at commit
`7b6721af735b28e710c629c5cf1945dfabea96f8`. Each section gives the two Git object IDs and the SHA-256 digest
of the compressed archive. The names inside each archive match the paths used during that run.

Run the commands for one experiment from a clone with that commit in its history. The commands create
a temporary directory and retrieve both files without changing your checkout. Compare the printed digest
to the one in the section before extracting files. To inspect or unpack the archive, use the same shell.

```sh
tar -tzf "$run/data.tar.gz"
tar -xzf "$run/data.tar.gz" -C "$run"
```

The [historical gallery reports](#historical-gallery-reports) have a separate recovery procedure below.
The October archives retain the original profiler symbols and asset names for tracing individual measurements.

## 2026-10-23-pcurve-ownership-performance

9 files, 657,109 compressed bytes. SHA-256 `ed158cd5b215eb097d3425e01624b6e3aca96b90818b5c9022c7ea764d7615eb`

```sh
run=$(mktemp -d) &&
    git cat-file blob 9d87e90af6abc9655ca348ed6c76044ce8eb043e > "$run/data.tar.gz" &&
    git cat-file blob 43501299861eb5f01c82f7d2bcaac513c74453c4 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-23-raw-reference-parity-219

76 files, 6,918,747 compressed bytes. SHA-256 `8484d298ad5f2a7d57f6aff631489f7e015d9414f4f67b5965c91f72f8ea2b4f`

```sh
run=$(mktemp -d) &&
    git cat-file blob a0eb3bbce8d0d2f134dba4c49a0fa3c7ec694bf6 > "$run/data.tar.gz" &&
    git cat-file blob 85d4c35e4b545abd5ab53ee33a213a26fb0adc69 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-23-render-speed

88 files, 6,297,551 compressed bytes. SHA-256 `438bbe2330c2bb832e09da161d73e7d845d37357db5b995ad420fada5246aa50`

```sh
run=$(mktemp -d) &&
    git cat-file blob 8f6632a13e21cd9a4517f0b0283c39aa651648bb > "$run/data.tar.gz" &&
    git cat-file blob 3997ba1188bc796813d83b83ab0efba57c3d93d0 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-control-evaluation-performance

721 files, 4,584,054 compressed bytes. SHA-256 `27d0720db494516af130980238f2b5d422536bbfbf576ab326a649ffcdf25d1c`

```sh
run=$(mktemp -d) &&
    git cat-file blob 5d34432de39b8325b41e85626eca762a9c9da399 > "$run/data.tar.gz" &&
    git cat-file blob 4d2e3ddaa80d4eb649937ec7d19e7a28bb829445 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-mesh-control-allocation-performance

2,871 files, 16,413,598 compressed bytes. SHA-256 `e2fdf77d2f920938532dfc79ba67a81884d788439c3a60652b27a3e57ece3ce9`

```sh
run=$(mktemp -d) &&
    git cat-file blob 8a4a30e816d076dbae0b83e6d3cc6df38a021ed1 > "$run/data.tar.gz" &&
    git cat-file blob 4a8f2a6cf639cdab081f08be2962fc8c8845f19f > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-pcurve-retention-performance

117 files, 4,376,115 compressed bytes. SHA-256 `bccf87faeee9b8f48392d572569f670e12c93d1b3bee82fee49bc19e98661e73`

```sh
run=$(mktemp -d) &&
    git cat-file blob 2b7fc4a4331ec56ad151c84fd2e3a49a4f01f325 > "$run/data.tar.gz" &&
    git cat-file blob 7227485afa2ad216c74fdec3c2fbaca7559d10ed > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-periodic-query-allocation-performance

197 files, 4,775,455 compressed bytes. SHA-256 `b16e8caaf241e3eefd1a53970b8da8989cbe829e37365e8f7f4229ac6dcd8dc6`

```sh
run=$(mktemp -d) &&
    git cat-file blob 097b3a0bd7ece660a99bee8a1f628782aa9c7ece > "$run/data.tar.gz" &&
    git cat-file blob 30a777ada560ba29f9575cafa3d581dc7bbbc536 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-periodic-wire-retention-performance

149 files, 5,601,911 compressed bytes. SHA-256 `023456f38a8adaa64ae2b04a148f18215b5383abf0c5e95a04f18ac2289f5edf`

```sh
run=$(mktemp -d) &&
    git cat-file blob 9891a02906cd8fb3104201a85a7fe60f4a1342ff > "$run/data.tar.gz" &&
    git cat-file blob 92efcd223afa48b786ae570d1bd81f5b9560fd21 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-24-projection-key-allocation-performance

924 files, 11,572,752 compressed bytes. SHA-256 `e49fa613adfd7085bf1a133123ce4b32738443080b808b5fb4d1a7149f66e71b`

```sh
run=$(mktemp -d) &&
    git cat-file blob da477b018a4d3939684f9b9c176d771e63f988d5 > "$run/data.tar.gz" &&
    git cat-file blob 8ad09bb88f1423cc1c9c942d1e6ccc36315fce56 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-29-fresh-import-allocation-performance

40 files, 243,788 compressed bytes. SHA-256 `702f14f42f8510815f588801fb68f1cd3db4a59c60a5b2a13213db7e95faa84b`

```sh
run=$(mktemp -d) &&
    git cat-file blob 51070aaae66978ca69d99d5344a1616ca1b2e0b1 > "$run/data.tar.gz" &&
    git cat-file blob 42c605f28f474a9d027cc9b171319273cdee15d8 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-29-tolerance-propagation-performance

70 files, 305,199 compressed bytes. SHA-256 `b8d4963fde0eea310de75b1d842d8f643ddd1622dd77dbeb87cd328a04d731a2`

```sh
run=$(mktemp -d) &&
    git cat-file blob 4ad094353728baa34382ea84efface1e80b1b7a9 > "$run/data.tar.gz" &&
    git cat-file blob 455e74f465a50cf3032015bc97d36372d012e5fa > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## 2026-10-29-whole-import-performance

114 files, 319,346 compressed bytes. SHA-256 `7a5f5762a49218dcdfa11931506f1a6339817a07f1c1ef7611e6dad17ca86570`

```sh
run=$(mktemp -d) &&
    git cat-file blob 37ca85217f99a522feb9905a683d1417fda904e4 > "$run/data.tar.gz" &&
    git cat-file blob 9cefe30c4069aef91eff7235707073bf8cf20187 > "$run/index.json" &&
    shasum -a 256 "$run/data.tar.gz"
```

## Retired STEP inputs and tests

The dated plans describe the models, file names, test cases and measurements available at the time.
Their face numbers, timings, image comparisons and digests belong to those inputs.
The archived STEP inputs and regression tests
at commit `79b3499ecd01c21d7dcd67c0eb0ea2426490d918` preserve the files that preceded the generated STEP gallery.
Earlier experiments with different inputs have separate recovery instructions below.

For a new measurement, use the generated `step-scenes` gallery and record a fresh baseline.
These commands profile one generated scene and run the [gallery audit](../../reference-parity-audit.md)
with a matching reference loader and WebAssembly binary. The default reference root is
`reference-builds/` in this checkout. Set `CAD_REFERENCE_ROOT` to use another directory.
Use `dist/` under that root for the release pair and `build/wasm/Release/` for diagnostics.

```sh
node tools/profile-src-import.mjs test/testfiles/step-scenes/gear-array.step --progress
node tools/audit-gallery-reference-parity.mjs --folder step-scenes --exact-result
```

See the [independent feature checks and digest procedure](../../performance-tooling.md#independent-feature-tests)
for validation without a reference build.

## Archived recovery inputs

The [24 October recovery audit](../2026-10-24-damaged-step-recovery.md) covered 2,590 STEP files.
The original JSON report retains one row per model, including diagnostics,
worker timings and rendering outcomes. Its file names and folder IDs match the
archived manifest.
The input tree at commit `aa341edd92a0f80683964f18c0754fb585711a34`
also preserves the six retired WRL components. These files are separate from the 48 STEP and
19 VRML scenes in the [current gallery](../../../test/testfiles/models-manifest.json).

To inspect the JSON in a clone with that commit in its history, retrieve the original blob
and check its SHA-256 against `c8ba24edcfbb51f66d4da90b2c12d2bc8497b6960dc4601744c10d4c0ed7f29d`.

```sh
run=$(mktemp -d) &&
    git cat-file blob 093976b15cf952a5271a248cc536382d8d873bc2 > "$run/recovery.json" &&
    shasum -a 256 "$run/recovery.json"
```

The 2,791-file checks in the December plans also included STEP inputs from the
[earlier gallery](#retired-step-inputs-and-tests). Use the [current test procedure](../../performance-tooling.md#independent-feature-tests)
for new measurements. It exercises damaged records and geometry with generated inputs in memory.

## Historical gallery reports

The reports below record the inputs used for each experiment. They include three retired groups
of STEP models. Groups B, S and M contained 74, 30 and 9 models respectively. Codes such as `M8`
identify rows in these records. Current gallery selectors come from the [model manifest](../../../test/testfiles/models-manifest.json).
The generated feature tests use independent inputs and have no corresponding historical timings.

Git commit `4230a415b1034324193584347d7bfc9225029860` contains the original reports.
In a clone with that commit in its history, retrieve an individual file by its Git blob ID.
The example retrieves the first JSON report. For other entries, substitute the listed ID and
use the indicated file extension. Check the printed SHA-256 against the entry before analysis.

```sh
run=$(mktemp -d) &&
    git cat-file blob a13066932df75fd5ae36630910855c919031e9cb > "$run/report.json" &&
    shasum -a 256 "$run/report.json"
```

### 2026-10-22-replay-iso-performance-results-json

JSON blob `a13066932df75fd5ae36630910855c919031e9cb` · SHA-256 `d21bea3911232b02f6200373d8fa40220d70b8a1e1f79c7ee67c44fa37864859`

### 2026-10-23-pcurve-ownership-performance-results-json

JSON blob `86f54ba64b524be7cd4d54916e3608dc1561db2b` · SHA-256 `53925684356195ba7d5d72d62845557b93827b4c3a34d5e5c2b844b99a6c806b`

### 2026-10-23-render-speed-results-json

JSON blob `5052dadc1bffeee53db06d3307a7b3451a74eb83` · SHA-256 `3549034c9ef69be5139968d446e26e6944e75ddd921773f23f60a05fb5a45588`

### 2026-10-24-control-evaluation-performance-results-json

JSON blob `c54ecb9e659092d35f17819a3a054ab6bc08f971` · SHA-256 `c713415d10048ebd89d5672259e1f433dd9830d9ce0d8203fa4176b02a7f230b`

### 2026-10-24-mesh-control-allocation-performance-results-json

JSON blob `764a0ee9900cf924611eb1b74749560949a6ce12` · SHA-256 `99f628ed92679985da5484c87e1f16e3d8277058d4b5913e596ba577d405d099`

### 2026-10-24-pcurve-retention-performance-results-json

JSON blob `4a9743b61ebb1675e4a2d2507c5825a1754f1953` · SHA-256 `20ceaf76c713bf50e1745fa50aefc0a78df1523b3175161481bc40e790d7fad2`

### 2026-10-24-periodic-query-allocation-performance-results-json

JSON blob `1d3a643005c868e07a7b0906c103e062d18131f4` · SHA-256 `86c3d2dc9563c0a7b6efa0058f33dd4a9e365113360a23f2dcc7ac0b98f2b0fa`

### 2026-10-24-periodic-wire-retention-performance-results-json

JSON blob `140fde1fbebcc1277bfab76b42d9e9cf54fcac3a` · SHA-256 `a54890ff1191561f848147e86f33f6b74e3c5287215593c2558787d21cc82040`

### 2026-10-24-projection-key-allocation-performance-results-json

JSON blob `c964c8a6b699c80cae171ec42525431d9f4f5b5f` · SHA-256 `245c3f5355c7ddd06e5d93086fc4239541d347fc04d8ec3ff7dd8654b4330504`

### 2026-10-29-fresh-import-allocation-performance-results-json

JSON blob `467660bfc0c09dd449f52d07675b84f7cfcbf22a` · SHA-256 `75c31e23ef95139120c37ce76f9132e51c60c205ac2d0f1ef9e1842d30aa911d`

### 2026-10-29-record-buffered-parsing-performance-results-json

JSON blob `323a11f5cd22de1bcb22ddf8220200c43a69d65f` · SHA-256 `399fbd25a9beb3c986dbadeea38e00c48f951a6bd2e13b6a08400eafbd51a031`

### 2026-10-29-tolerance-propagation-performance-results-json

JSON blob `b44c0d7aa3a384b0b612cb5cc706ae18398c1a0c` · SHA-256 `84b401c53ec795615f1d814f615aa1d6ad4b3db03141dffa5e48b24a40a87e56`

### 2026-10-29-whole-import-performance-results-json

JSON blob `98d813e479d3a0632c2abc244efaab11a18d75d8` · SHA-256 `3387a1b5ee32fead4841b2950dbdf2aabe35f2aa0d23b7719de16b20867078ff`

### 2026-11-18-gallery-checkpoint-timings-csv

CSV blob `4d049b4a3e51c131c57ceafb447d946a5a421daa` · SHA-256 `3a08ad331ffb4fe2f7d47e29dfe6df9ed40bf52f79dbdf7aa9f2822c5426d52e`

### 2026-11-18-gallery-gpu-timings-csv

CSV blob `a2071b16ddf26f76bd06c813c22a39a01dfe3f19` · SHA-256 `aa50b1cdcba5dfeb0adbf6a97f4d994a6cb66a297ef8573b91741f736ffe8543`

### 2026-11-18-gallery-import-timings-csv

CSV blob `94c3ca3ffae8e6d272e8069c9ad801c82912d089` · SHA-256 `f608852515a7dc1296783a09173b18bd43e0db23864ee425585ae8c5d26e4fd3`

### 2026-11-18-gallery-verification-json

JSON blob `52fc67e7f86541f674e16a9b64a9977e9b4bad02` · SHA-256 `5adc8c391d4b32cb7bff9981b184c0c58acd4eaa7d67d789f2122c893a37ec6c`

### 2026-11-26-gallery-import-timings-csv

CSV blob `19709fd7ea265c8594459ba8de335ac3894de11f` · SHA-256 `7edc895f93c5e37d7ef0cdd9587f53bf27f497b6adc8786a4e201a0dd582bac2`

### 2026-11-26-gallery-navigation-csv

CSV blob `8dde6359579051c7e5009c527d1706fed2ea1e74` · SHA-256 `61d621ee99f0c67f7919fade63f54bf3583ca9a1b132601fc65fda3cbe72556e`

### 2026-11-27-069-gallery-navigation-csv

CSV blob `37439570f55290b2e24cb6a138375f802634154c` · SHA-256 `205d402b998891899e62bb37236d1b3361704cf523696ecebe4379325429b1c1`

### 2026-11-27-069-gallery-rendering-csv

CSV blob `b9b57515418d18ca2f2a66599dda1de658c76794` · SHA-256 `c8166d8644cf16a4d358f744e9e818d9a391b6b6bf64591787b18c90d8e2b941`

### 2026-11-27-069-gallery-worker-timings-csv

CSV blob `9518e39e26ccbb094981580dd192c62d73a1fa6d` · SHA-256 `787603296f5142806316aec3b8feaf2ef496ffcf07320d4b53a6a47e845c9906`

### 2026-11-27-070-gallery-navigation-first-three-csv

CSV blob `9e751db3b0187c4884f1b4312bfabf01e53bcdf2` · SHA-256 `02a5eee9373b02a2857b14bed39f3aba1289cbae69d520c1c3066b460fa68ce8`

### 2026-11-27-070-gallery-navigation-csv

CSV blob `089dea8563cb2afd61aa8018fc15cda998ed4f3b` · SHA-256 `193fec7343716fc41143ceda11efdbd2a0e661bf1afe6622a795e653dd1378cb`

### 2026-11-27-070-gallery-rendering-csv

CSV blob `b9b57515418d18ca2f2a66599dda1de658c76794` · SHA-256 `c8166d8644cf16a4d358f744e9e818d9a391b6b6bf64591787b18c90d8e2b941`

### 2026-11-27-070-gallery-worker-timings-csv

CSV blob `cf4f80c9edfbfab206479079d01278a59f1651f5` · SHA-256 `c21568092ce689a420dd2034568f9ef10ef8bb999e140c75eb0c89a111a5a97a`

### 2026-11-27-070-nine-model-cold-csv

CSV blob `4458081f8a7f1b1d529a3091ca6644bcf35b2693` · SHA-256 `3b21a08cda12e6e2688c68341c11b18166af81757d63922ca72d874e8d5a114c`

### 2026-11-27-070-whole-result-parity-csv

CSV blob `7fdc5e41003f24f7e2eaa4186a654fbc0d778361` · SHA-256 `ec9dbeccd91afaa13cd873e390da9f6f1f4e25b0550700714b6ba942a87dbf14`

### 2026-11-27-gallery-navigation-csv

CSV blob `69cbfa084b1f8179b052f5cb053a7e5b0871807e` · SHA-256 `f5e447158b7223686985a7405f7835841992f345cb7a2769b8bd4bc1669137b1`

### 2026-11-27-gallery-worker-timings-csv

CSV blob `39d5e74171a29732bf45fa1f4dfdc9457c8a3eb8` · SHA-256 `4a8cc169aa04e85513acfbf4158943af62bfc276b7a1fe8441808cc6aa69e4c0`

### 2026-11-28-071-chrome-cpu-samples-csv

CSV blob `6c3baec71390552cb2c38a5f5fdc1ae1dbe26e69` · SHA-256 `b78e8bcaac316d15fae645f8759823157e8899aeb03f493e7567e79488c77e19`

### 2026-11-28-071-gallery-navigation-first-three-csv

CSV blob `9cf5914f6413f4698d54313f337c5da7633ebf6b` · SHA-256 `b217d876f0fa8b802f2d61b81dac4ef49944f2ba6f9599afaa9bdf62a17dbdbe`

### 2026-11-28-071-gallery-navigation-csv

CSV blob `f366368f33b574f93e857d77544fc7d59dd369cb` · SHA-256 `b1c456a905f087433c2b2a00645dab7363f48a4b69faa9eaf77eb275c9fc073e`

### 2026-11-28-071-gallery-rendering-csv

CSV blob `b9b57515418d18ca2f2a66599dda1de658c76794` · SHA-256 `c8166d8644cf16a4d358f744e9e818d9a391b6b6bf64591787b18c90d8e2b941`

### 2026-11-28-071-gallery-worker-timings-csv

CSV blob `2384846215e29e38a0a5540adfa5e1ab6af9321f` · SHA-256 `381399d66682e81ad3c073d54a8d5432ab4d7d3f711ff519e066df7a7b1d9dfd`

### 2026-11-28-071-isolated-pilots-csv

CSV blob `0733f780186d046cc6284583fbcf2f62ef763365` · SHA-256 `10375d5af63f4df52158fd006da5c99a3bc8505cc09f5c5645087a7e86c25629`

### 2026-11-28-071-m9-worker-repeats-csv

CSV blob `eb08204ef3a48e68762d8a531ca4bd411eaed3e2` · SHA-256 `0d08b677c74af9f8a29ac0cee924e19f225fb4a3d7ef65c358f60725ef7e1f51`

### 2026-11-28-071-nine-model-cold-csv

CSV blob `b270626af893faad40c784adb32d0594f6c3c764` · SHA-256 `a6b7efa64d70a1586cdb5b7faf4b505769cb82dda6748286e399d6d6067b94b0`

### 2026-11-28-071-nine-model-warm-csv

CSV blob `54b5ea6c6f0adadea7c7a5e4dfb52b1ccd5c2074` · SHA-256 `602d65797c7c1661ddd4f0785c43f3458797fa60ee9646df877e0b46e5a1efc8`

### 2026-11-28-071-terminal-stations-csv

CSV blob `2345453b1894c7fcf455d713a0b9c544ce01922c` · SHA-256 `4bdb095589154d6ae39ec7779eac89b6e4d1fbfc8c184a1f2485adf620ed838b`

### 2026-11-28-071-torus-full-results-csv

CSV blob `f3f9bc368fa9c98041e81c2e294d4c2f533633c3` · SHA-256 `e97a9e6471fbadd01edbe268e9e1a0243904ea990a97b042404fbfafdd0ceebc`

### 2026-11-28-071-whole-result-parity-csv

CSV blob `7fdc5e41003f24f7e2eaa4186a654fbc0d778361` · SHA-256 `ec9dbeccd91afaa13cd873e390da9f6f1f4e25b0550700714b6ba942a87dbf14`

### 2026-12-19-079-frames-csv

CSV blob `cdaa7dd97efa99d081199f85a390c56fe22373b9` · SHA-256 `1ad2bd15dc7e42748a44d1f255c26d165f0127f020a2c99bfe6619daba7dac8b`

### 2026-12-19-079-retired-gallery-png

PNG blob `7b5d55101388bf1314c1335be30f7df3e2ff85f5` · SHA-256 `33082bb27979abde488428d7f62759e9e382ac81c3659666f53a0cfb71db226f`

### 2026-12-19-079-navigation-csv

CSV blob `134e2b4b439a3dd4172806f74637df254c0d8f17` · SHA-256 `07ccc51a75dcb8571716b1783713cab6cca24441b75391d5629009fbaf8a85a9`

### 2026-12-19-079-public-results-csv

CSV blob `2127d7b1f88647d75b3ee24809f6e6075cd033f4` · SHA-256 `2040d561c5bbd911bf107354478e77041ba65902ca4deea580e5912cd04cb486`

### 2026-12-19-079-warm-csv

CSV blob `8bdf14ac41fa5a27eaf3c6c7353c3281d4208681` · SHA-256 `6654217dd448c556b76ced72cf39cd5ddfb0b2accb80c42e410059acef3a23c2`

### 2026-12-19-080-cold-csv

CSV blob `9eb29112a111d4a00d9a6696ffaf2e4a1882868e` · SHA-256 `e163b26c9dd3907c3fdc00cc16c428a8eb63edadafae6d519c1e51410085c516`

### 2026-12-19-081-cold-csv

CSV blob `d23e2531c83912713f0c1b474b2b97e8baeefedd` · SHA-256 `79c2592a2af44cc1fdee511a3b657a1dcdf632a0e62ef8a16ff5d3e76c2124a6`

### 2026-12-19-081-focused-csv

CSV blob `9647a62098d46fe8151a6c0ce974248395dfc8b5` · SHA-256 `a3fc1792571bac493ef5b0b7327d7842a44f57d3ccdb2ea15b48b977a8d1ba84`

### 2026-12-19-082-cold-csv

CSV blob `46d5d0ff8ff270952a0d7de8d7b9bb43adf390bf` · SHA-256 `73629b3e144f1c81076d6a99379652de265f72e71838e78f847b691bb359123f`

### 2026-12-19-082-focused-csv

CSV blob `b67a7c0f5f04545359373e609a347b7d76fdb893` · SHA-256 `07819df4f7ba6b012cc82b55294ef70e6236803cd48fd1786a8c97640dc8ee9b`

### 2026-12-19-083-cold-csv

CSV blob `b1f98534875bf269df378c804c126847cd0724b3` · SHA-256 `abe090f0d2441268bb0f2a7d5d16459efa7bd07153b0c793f4320285274dd889`

### 2026-12-19-083-focused-csv

CSV blob `ebe53d170e4c7641ec881a989e27c3af29ef6bb4` · SHA-256 `b1df466bddcb33271f785e92d34c298078ec6cc44fcfc4ea3dcc8f77c0e810e1`

### 2026-12-19-084-intersections-csv

CSV blob `7dc80706f6b7fc10304328620ef29bcfa01dc850` · SHA-256 `bedecaadf8c66837051c8721e1db3869a1b3975686608893098810aa14d34eed`
