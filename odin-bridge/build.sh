#!/bin/sh
set -eu
cd "$(dirname "$0")"

export PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$PATH"

if [ ! -f third_party/sqlite/sqlite3.c ]; then
	echo "downloading sqlite amalgamation"
	tmp="$(mktemp -d)"
	curl -fL --retry 3 -o "$tmp/sqlite.zip" https://sqlite.org/2024/sqlite-amalgamation-3460100.zip
	unzip -q -o "$tmp/sqlite.zip" -d "$tmp"
	mkdir -p third_party/sqlite
	cp "$tmp"/sqlite-amalgamation-*/sqlite3.c "$tmp"/sqlite-amalgamation-*/sqlite3.h third_party/sqlite/
	rm -rf "$tmp"
fi

CLANG_RES="$("$(brew --prefix llvm)/bin/clang" -print-resource-dir)/include"
CFLAGS="-O2 -fno-stack-protector -ffunction-sections -fdata-sections --target=wasm32-unknown-unknown -nostdinc -isystem third_party/stub -isystem $CLANG_RES"
SQLITE_FLAGS="-DSQLITE_OS_OTHER=1 -DSQLITE_ENABLE_MEMSYS5=1 -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_OMIT_DEPRECATED=1 -DSQLITE_DEFAULT_MEMSTATUS=0 -DSQLITE_TEMP_STORE=3 -DSQLITE_OMIT_WAL=1 -DSQLITE_OMIT_DATETIME_FUNCS=1 -DSQLITE_OMIT_PROGRESS_CALLBACK=1"

echo "compiling sqlite"
clang $CFLAGS $SQLITE_FLAGS -I third_party/sqlite -c third_party/sqlite/sqlite3.c -o sqlite3.o
clang $CFLAGS -I third_party/sqlite -c vfs.c -o vfs.o
clang $CFLAGS -c libcmin.c -o libcmin.o

crt_objs=""
for src in third_party/compiler-rt/*.c; do
	obj="crt_$(basename "$src" .c).o"
	clang $CFLAGS -I third_party/compiler-rt -c "$src" -o "$obj"
	crt_objs="$crt_objs $obj"
done

echo "compiling odin"
odin build . -target:js_wasm32 -out:../wasm/quokkadoc.wasm -o:speed \
	-extra-linker-flags:"--export-table --gc-sections $crt_objs"

echo "built $(pwd)/../wasm/quokkadoc.wasm"
ls -lh ../wasm/quokkadoc.wasm
