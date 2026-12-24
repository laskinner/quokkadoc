package main

import "core:encoding/json"
import "core:fmt"

g_db: ^DB
g_result: []byte
g_input: []byte

Engine_Request :: struct {
	op:             string `json:"op"`,
	name:           string `json:"name"`,
	type:           string `json:"type"`,
	size:           i64 `json:"size"`,
	relative_path:  string `json:"relativePath"`,
	pieces:         []Chunk_Piece `json:"pieces"`,
	query:          string `json:"query"`,
	embedding:      []f64 `json:"embedding"`,
	top_k:          Maybe(f64) `json:"topK"`,
	min_score:      Maybe(f64) `json:"minScore"`,
	vector_weight:  Maybe(f64) `json:"vectorWeight"`,
	keyword_weight: Maybe(f64) `json:"keywordWeight"`,
	file_id:        string `json:"fileId"`,
	chunk_id:       string `json:"chunkId"`,
	mark:           Stored_Mark `json:"mark"`,
	files:          []Stored_File `json:"files"`,
	chunks:         []Stored_Chunk `json:"chunks"`,
	marks:          []Stored_Mark `json:"marks"`,
	snapshot:       []u8 `json:"snapshot"`,
}

main :: proc() {
	db, err := db_open()
	if err != "" {
		fmt.eprintln(err)
		return
	}
	g_db = db
}

ok_body :: proc() -> []byte {
	data, _ := json.marshal(struct {
		ok: bool `json:"ok"`,
	}{true})
	return data
}

set_result :: proc(body: []byte) {
	delete(g_result)
	g_result = body
}

set_error :: proc(message: string) {
	data, _ := json.marshal(struct {
		error: string `json:"error"`,
	}{message})
	set_result(data)
}

@(export)
qd_input :: proc(n: int) -> [^]u8 {
	if len(g_input) < n {
		delete(g_input)
		g_input = make([]u8, n)
	}
	return raw_data(g_input)
}

@(export)
qd_exec :: proc(ptr: [^]u8, n: int) -> i32 {
	if g_db == nil {
		set_error("Library is not open.")
		return 1
	}
	if ptr == nil || n < 0 {
		set_error("Empty request.")
		return 1
	}
	raw := ptr[:n]
	req: Engine_Request
	if err := json.unmarshal(raw, &req); err != nil {
		set_error("Invalid request.")
		return 1
	}
	body, status, message := dispatch(&req)
	if status >= 400 {
		if message == "" do message = "Request failed."
		set_error(message)
		return 1
	}
	set_result(body)
	return 0
}

@(export)
qd_result_ptr :: proc() -> [^]u8 {
	if len(g_result) == 0 do return nil
	return raw_data(g_result)
}

@(export)
qd_result_len :: proc() -> int {
	return len(g_result)
}

@(export)
qd_restore :: proc(ptr: [^]u8, n: int) -> i32 {
	if g_db == nil || ptr == nil || n <= 0 {
		set_error("Nothing to restore.")
		return 1
	}
	if err := db_restore(g_db, ptr[:n]); err != "" {
		set_error(err)
		return 1
	}
	set_result(nil)
	return 0
}

@(export)
qd_snapshot_ptr :: proc() -> [^]u8 {
	data, err := db_snapshot(g_db)
	if err != "" {
		set_error(err)
		return nil
	}
	set_result(data)
	if len(g_result) == 0 do return nil
	return raw_data(g_result)
}

@(export)
qd_snapshot_len :: proc() -> int {
	return len(g_result)
}

dispatch :: proc(req: ^Engine_Request) -> (body: []byte, status: int, err: string) {
	switch req.op {
	case "status":
		return library_status(g_db), 200, ""
	case "files":
		files, ferr := list_files(g_db)
		if ferr != "" do return nil, 500, ferr
		data, _ := json.marshal(struct {
			files: []Stored_File `json:"files"`,
		}{files})
		return data, 200, ""
	case "chunks":
		chunks, cerr := list_chunks(g_db)
		if cerr != "" do return nil, 500, cerr
		data, _ := json.marshal(struct {
			chunks: []Stored_Chunk `json:"chunks"`,
		}{chunks})
		return data, 200, ""
	case "marks":
		marks, merr := list_marks(g_db)
		if merr != "" do return nil, 500, merr
		data, _ := json.marshal(struct {
			marks: []Stored_Mark `json:"marks"`,
		}{marks})
		return data, 200, ""
	case "index":
		return index_file(
			g_db,
			Index_Request {
				name = req.name,
				type = req.type,
				size = req.size,
				relative_path = req.relative_path,
				pieces = req.pieces,
			},
		)
	case "search":
		return search_library(
			g_db,
			Search_Request {
				query = req.query,
				embedding = req.embedding,
				top_k = req.top_k,
				min_score = req.min_score,
				vector_weight = req.vector_weight,
				keyword_weight = req.keyword_weight,
			},
		)
	case "mark":
		if e := save_mark(g_db, req.mark); e != "" do return nil, 500, e
		return ok_body(), 200, ""
	case "unmark":
		if e := delete_mark(g_db, req.chunk_id); e != "" do return nil, 500, e
		return ok_body(), 200, ""
	case "delete":
		if e := delete_file(g_db, req.file_id); e != "" do return nil, 500, e
		return ok_body(), 200, ""
	case "clear":
		if e := clear_library(g_db); e != "" do return nil, 500, e
		return ok_body(), 200, ""
	case "export":
		data, eerr := export_library(g_db)
		if eerr != "" do return nil, 500, eerr
		return data, 200, ""
	case "import":
		if e := import_library(g_db, Import_Payload{req.files, req.chunks, req.marks}); e != "" {
			return nil, 500, e
		}
		return ok_body(), 200, ""
	}
	return nil, 400, "Unknown operation."
}
