#!/bin/sh
# Creates an isolated work copy of the importer sources for experiments and parallel optimization
# rounds, without branches or worktrees: src/, test/ and tools/ are copied, everything else
# (node_modules, dist, build, docs) is symlinked to the repository. The copy shares any installed
# reference builds with the original checkout.
#
#   sh tools/perf/work-copy.sh <source-root> <destination>            writable copy
#   sh tools/perf/work-copy.sh --freeze <source-root> <destination>   read-only baseline for comparisons
#
# <source-root> is the repository or another work copy. Compare a copy against its baseline with
# `diff -ruN <baseline>/src <copy>/src > change.patch` and check it with tools/perf/parity-digest.mjs.
set -e
freeze=0
if [ "$1" = "--freeze" ]; then
    freeze=1
    shift
fi
repo=$(cd "$(dirname "$0")/../.." && pwd)
source=$(cd "$1" && pwd)
destination=$2
mkdir -p "$destination"
for directory in src test tools; do
    rsync -a --delete "$source/$directory/" "$destination/$directory/"
    chmod -R u+w "$destination/$directory"
done
cp "$repo/package.json" "$destination/"
for link in .prettierrc.json build dist node_modules docs; do
    [ -e "$destination/$link" ] || ln -s "$repo/$link" "$destination/$link"
done
reference=$(cd "$repo" && node --input-type=module -e 'import { REFERENCE_ROOT } from "./tools/lib/reference-build.mjs"; console.log(REFERENCE_ROOT)')
if [ -d "$reference" ] && [ ! -e "$destination/reference-builds" ]; then
    ln -s "$reference" "$destination/reference-builds"
fi
if [ "$freeze" = 1 ]; then
    chmod -R a-w "$destination/src" "$destination/test" "$destination/tools"
fi
echo "$destination"
