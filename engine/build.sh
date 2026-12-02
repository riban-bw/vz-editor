#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# engine/vz_wasm.c -> engine/vz_engine.wasm (clang with the wasm32 target, and wasm-ld: Debian / Ubuntu "clang lld").
#   sh engine/build.sh [out.wasm]
set -e
cd "$(dirname "$0")"
OUT="${1:-vz_engine.wasm}"
CC="${CC:-clang}"
$CC --target=wasm32 -O2 -std=c11 -Wall -Wno-unused-function -ffreestanding -nostdlib -mbulk-memory \
    -fno-ident -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=65536 -o "$OUT" vz_wasm.c
echo "$OUT: $(wc -c < "$OUT") bytes"
