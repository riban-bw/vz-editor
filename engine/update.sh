#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Take the sound engine from a checkout of the FM-1 VZ-1 firmware (github.com/riban-bw/fm-1_vz-1), rebuild the
# WebAssembly module and say which commit it came from (engine/SOURCE). Then: python3 build.py && npm test.
#   sh engine/update.sh ~/fm-1/vz-1
set -e
FW="${1:?usage: sh engine/update.sh PATH-TO-fm-1_vz-1}"
cd "$(dirname "$0")"
cp "$FW/firmware/src/vz_engine.h" "$FW/firmware/gen/vz_tables.h" .
REV=$(git -C "$FW" rev-parse HEAD 2>/dev/null || echo unknown)
DIRTY=$(git -C "$FW" status --porcelain -- firmware/src/vz_engine.h firmware/gen/vz_tables.h 2>/dev/null | head -1)
printf 'vz_engine.h and vz_tables.h from github.com/riban-bw/fm-1_vz-1 commit %s%s\n' "$REV" "${DIRTY:+ (with local changes)}" > SOURCE
sh build.sh
