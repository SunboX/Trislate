# Attribution and notices

SPDX-FileCopyrightText: 2026 André Fiedler
SPDX-License-Identifier: CC-BY-SA-4.0

Copyright (C) 2026 André Fiedler / SunboX.

When distributing this library or a modified version, preserve the applicable
copyright notices, license terms, SPDX identifiers and third-party attributions.
Include this notice where required. If an application has a legal notices screen,
list `trislate` there and provide access to the applicable licenses.

## Numerical approximations

The [circular coefficients](src/brep/surfaces/analytic/numeric/circular-coefficients.mjs) and
the [exponential increment coefficients](src/brep/surfaces/analytic/numeric/exponential-data.mjs)
retain the Sun Microsystems notices from the math routines distributed with musl.

The [logarithm](src/brep/surfaces/analytic/numeric/logarithm.mjs),
[power](src/brep/surfaces/analytic/numeric/power.mjs) and
[exponential](src/brep/surfaces/analytic/numeric/exponential-data.mjs) approximations use
Arm Limited's polynomial coefficients and rounding conventions from musl under the
[MIT license](LICENSES/MIT.txt). The project generates the range reduction tables locally.
See [Numerical compatibility and notices](docs/numerical-compatibility.md) for the origin of each set.

Preserve the applicable notices when distributing these components. The modules carry the
permission texts or name the license file that ships with the package.

## Test data

The project generates its STEP and VRML scenes and numerical test cases from
local definitions. The project's GPL-3.0-or-later license covers these inputs
as recorded in `.reuse/dep5`. The npm package excludes the test data.
