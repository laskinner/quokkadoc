package main

import "core:fmt"
import "core:strings"

SQLITE_OK :: 0
SQLITE_ROW :: 100
SQLITE_DONE :: 101
SQLITE_NULL :: 5
SQLITE_TRANSIENT :: rawptr(~uintptr(0))

Sqlite3 :: struct {}
Sqlite3_Stmt :: struct {}

foreign import sqlite "sqlite3.o"
foreign import vfs "vfs.o"
foreign import libcmin "libcmin.o"

@(default_calling_convention = "c")
foreign sqlite {
	sqlite3_close :: proc(db: ^Sqlite3) -> i32 ---
	sqlite3_exec :: proc(db: ^Sqlite3, sql: cstring, cb: rawptr, arg: rawptr, errmsg: ^cstring) -> i32 ---
	sqlite3_prepare_v2 :: proc(db: ^Sqlite3, sql: cstring, nByte: i32, ppStmt: ^^Sqlite3_Stmt, pzTail: ^cstring) -> i32 ---
	sqlite3_bind_text :: proc(s: ^Sqlite3_Stmt, i: i32, text: cstring, n: i32, d: rawptr) -> i32 ---
	sqlite3_bind_int64 :: proc(s: ^Sqlite3_Stmt, i: i32, v: i64) -> i32 ---
	sqlite3_bind_null :: proc(s: ^Sqlite3_Stmt, i: i32) -> i32 ---
	sqlite3_step :: proc(s: ^Sqlite3_Stmt) -> i32 ---
	sqlite3_reset :: proc(s: ^Sqlite3_Stmt) -> i32 ---
	sqlite3_column_text :: proc(s: ^Sqlite3_Stmt, i: i32) -> cstring ---
	sqlite3_column_int64 :: proc(s: ^Sqlite3_Stmt, i: i32) -> i64 ---
	sqlite3_column_type :: proc(s: ^Sqlite3_Stmt, i: i32) -> i32 ---
	sqlite3_finalize :: proc(s: ^Sqlite3_Stmt) -> i32 ---
	sqlite3_errmsg :: proc(db: ^Sqlite3) -> cstring ---
	sqlite3_free :: proc(p: rawptr) ---
}

@(default_calling_convention = "c")
foreign vfs {
	qd_sqlite_boot :: proc(heap: rawptr, nbytes: i32) -> i32 ---
	qd_open_memory :: proc(db: ^^Sqlite3) -> i32 ---
	qd_snapshot :: proc(db: ^Sqlite3, out: ^rawptr, n: ^i64) -> i32 ---
	qd_load_snapshot :: proc(db: ^Sqlite3, data: rawptr, n: i32) -> i32 ---
}

@(default_calling_convention = "c")
foreign libcmin {
	memcpy :: proc(dst, src: rawptr, n: uint) -> rawptr ---
}

DB :: struct {
	db:   ^Sqlite3,
	path: string,
}

SCHEMA :: `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = MEMORY;
PRAGMA temp_store = MEMORY;
CREATE TABLE IF NOT EXISTS files (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	type TEXT NOT NULL,
	size INTEGER NOT NULL,
	chunk_count INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	relative_path TEXT,
	directory_path TEXT
);
CREATE TABLE IF NOT EXISTS chunks (
	id TEXT PRIMARY KEY,
	file_id TEXT NOT NULL,
	file_name TEXT NOT NULL,
	chunk_index INTEGER NOT NULL,
	text TEXT NOT NULL,
	page INTEGER NULL,
	embedding_json TEXT NOT NULL,
	FOREIGN KEY(file_id) REFERENCES files(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
CREATE TABLE IF NOT EXISTS marks (
	chunk_id TEXT PRIMARY KEY,
	file_id TEXT NOT NULL,
	file_name TEXT NOT NULL,
	chunk_index INTEGER NOT NULL,
	text TEXT NOT NULL,
	page INTEGER NULL,
	color TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	FOREIGN KEY(file_id) REFERENCES files(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_marks_file ON marks(file_id);
`

g_heap: []byte

db_errmsg :: proc(db: ^DB) -> string {
	msg := sqlite3_errmsg(db.db)
	if msg == nil do return "sqlite error"
	return strings.clone(string(msg))
}

db_open :: proc() -> (db: ^DB, err: string) {
	g_heap = make([]byte, 96 * 1024 * 1024)
	memcpy(raw_data(g_heap), raw_data(g_heap), 0)
	if qd_sqlite_boot(raw_data(g_heap), i32(len(g_heap))) != SQLITE_OK {
		return nil, "sqlite boot failed"
	}
	raw: ^Sqlite3
	if qd_open_memory(&raw) != SQLITE_OK {
		return nil, "sqlite open failed"
	}
	db = new(DB)
	db.db = raw
	db.path = "browser"
	if e := db_exec(db, SCHEMA); e != "" {
		sqlite3_close(db.db)
		return nil, e
	}
	return db, ""
}

db_snapshot :: proc(db: ^DB) -> (data: []byte, err: string) {
	p: rawptr
	n: i64
	if qd_snapshot(db.db, &p, &n) != SQLITE_OK {
		return nil, "snapshot failed"
	}
	defer sqlite3_free(p)
	if n <= 0 do return {}, ""
	src := ([^]byte)(p)
	out := make([]byte, int(n))
	copy(out, src[:n])
	return out, ""
}

db_restore :: proc(db: ^DB, data: []byte) -> string {
	if len(data) == 0 do return ""
	if qd_load_snapshot(db.db, raw_data(data), i32(len(data))) != SQLITE_OK {
		return db_fail(db, "restore")
	}
	return db_exec(db, "PRAGMA foreign_keys = ON;")
}

db_exec :: proc(db: ^DB, sql: string) -> string {
	csql := strings.clone_to_cstring(sql)
	defer delete(csql)
	msg: cstring
	rc := sqlite3_exec(db.db, csql, nil, nil, &msg)
	if rc != SQLITE_OK {
		text := "sqlite exec failed"
		if msg != nil {
			text = strings.clone(string(msg))
			sqlite3_free(rawptr(msg))
		}
		return text
	}
	return ""
}

prepare :: proc(db: ^DB, sql: string) -> (st: ^Sqlite3_Stmt, err: string) {
	csql := strings.clone_to_cstring(sql)
	defer delete(csql)
	if sqlite3_prepare_v2(db.db, csql, -1, &st, nil) != SQLITE_OK {
		return nil, db_errmsg(db)
	}
	return st, ""
}

bind_text :: proc(st: ^Sqlite3_Stmt, i: i32, value: string) {
	c := strings.clone_to_cstring(value)
	sqlite3_bind_text(st, i, c, -1, SQLITE_TRANSIENT)
	delete(c)
}

bind_i64 :: proc(st: ^Sqlite3_Stmt, i: i32, value: i64) {
	sqlite3_bind_int64(st, i, value)
}

bind_page :: proc(st: ^Sqlite3_Stmt, i: i32, page: Maybe(int)) {
	if p, ok := page.?; ok {
		sqlite3_bind_int64(st, i, i64(p))
	} else {
		sqlite3_bind_null(st, i)
	}
}

column_text :: proc(st: ^Sqlite3_Stmt, i: i32) -> string {
	c := sqlite3_column_text(st, i)
	if c == nil do return ""
	return strings.clone(string(c))
}

column_page :: proc(st: ^Sqlite3_Stmt, i: i32) -> Maybe(int) {
	if sqlite3_column_type(st, i) == SQLITE_NULL {
		return nil
	}
	return int(sqlite3_column_int64(st, i))
}

db_fail :: proc(db: ^DB, what: string) -> string {
	return fmt.aprintf("%s: %s", what, db_errmsg(db))
}
