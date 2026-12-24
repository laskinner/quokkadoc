package main

import "core:encoding/json"
import "core:fmt"
import "core:math"
import "core:slice"
import "core:strings"
import "core:time"
import "core:unicode"
import "core:unicode/utf8"

MODEL_ID :: "BAAI/bge-small-en-v1.5"

Chunk_Piece :: struct {
	text:       string `json:"text"`,
	embed_text: string `json:"embedText"`,
	page:       Maybe(int) `json:"page"`,
	index:      int `json:"index"`,
	embedding:  []f64 `json:"embedding"`,
}

Index_Request :: struct {
	name:          string `json:"name"`,
	type:          string `json:"type"`,
	size:          i64 `json:"size"`,
	relative_path: string `json:"relativePath"`,
	pieces:        []Chunk_Piece `json:"pieces"`,
}

Index_Result :: struct {
	file_id:     string `json:"fileId"`,
	name:        string `json:"name"`,
	chunk_count: int `json:"chunkCount"`,
}

Stored_File :: struct {
	id:             string `json:"id"`,
	name:           string `json:"name"`,
	type:           string `json:"type"`,
	size:           i64 `json:"size"`,
	chunk_count:    int `json:"chunkCount"`,
	created_at:     i64 `json:"createdAt"`,
	relative_path:  string `json:"relativePath"`,
	directory_path: string `json:"directoryPath"`,
}

Stored_Chunk :: struct {
	id:        string `json:"id"`,
	file_id:   string `json:"fileId"`,
	file_name: string `json:"fileName"`,
	index:     int `json:"index"`,
	text:      string `json:"text"`,
	page:      Maybe(int) `json:"page"`,
	embedding: []f32 `json:"embedding,omitempty"`,
}

Stored_Mark :: struct {
	chunk_id:   string `json:"chunkId"`,
	file_id:    string `json:"fileId"`,
	file_name:  string `json:"fileName"`,
	index:      int `json:"index"`,
	text:       string `json:"text"`,
	page:       Maybe(int) `json:"page"`,
	color:      string `json:"color"`,
	created_at: i64 `json:"createdAt"`,
}

Search_Request :: struct {
	query:          string `json:"query"`,
	embedding:      []f64 `json:"embedding"`,
	top_k:          Maybe(f64) `json:"topK"`,
	min_score:      Maybe(f64) `json:"minScore"`,
	vector_weight:  Maybe(f64) `json:"vectorWeight"`,
	keyword_weight: Maybe(f64) `json:"keywordWeight"`,
}

Search_Hit :: struct {
	chunk_id:      string `json:"chunkId"`,
	file_id:       string `json:"fileId"`,
	file_name:     string `json:"fileName"`,
	text:          string `json:"text"`,
	page:          Maybe(int) `json:"page"`,
	index:         int `json:"index"`,
	score:         f64 `json:"score"`,
	vector_score:  f64 `json:"vectorScore"`,
	keyword_score: f64 `json:"keywordScore"`,
	bm25_raw:      f64 `json:"bm25Raw"`,
}

Export_Payload :: struct {
	version:     int `json:"version"`,
	exported_at: string `json:"exportedAt"`,
	files:       []Stored_File `json:"files"`,
	chunks:      []Stored_Chunk `json:"chunks"`,
	marks:       []Stored_Mark `json:"marks"`,
}

Import_Payload :: struct {
	files:  []Stored_File `json:"files"`,
	chunks: []Stored_Chunk `json:"chunks"`,
	marks:  []Stored_Mark `json:"marks"`,
}

Chat_Context :: struct {
	file_name:   string `json:"fileName"`,
	chunk_id:    string `json:"chunkId"`,
	chunk_index: int `json:"chunkIndex"`,
	page:        Maybe(int) `json:"page"`,
	score:       f64 `json:"score"`,
	text:        string `json:"text"`,
}

Chat_Request :: struct {
	question: string `json:"question"`,
	contexts: []Chat_Context `json:"contexts"`,
}

Vec_Chunk :: struct {
	id, file_id, file_name, text: string,
	index:                        int,
	page:                         Maybe(int),
	embedding:                    []f32,
}

library_status :: proc(db: ^DB) -> []byte {
	body := struct {
		model_id:      string `json:"modelId"`,
		database_path: string `json:"databasePath"`,
	}{MODEL_ID, db.path}
	data, _ := json.marshal(body)
	return data
}

index_file :: proc(db: ^DB, req: Index_Request) -> (body: []byte, status: int, err: string) {
	if strings.trim_space(req.name) == "" || len(req.pieces) == 0 {
		return nil, 400, "File name and pieces are required."
	}
	pieces := slice.clone(req.pieces)
	slice.sort_by(pieces, proc(a, b: Chunk_Piece) -> bool {return a.index < b.index})

	if e := db_exec(db, "BEGIN IMMEDIATE"); e != "" {
		return nil, 500, e
	}
	committed := false
	defer if !committed {db_exec(db, "ROLLBACK")}

	file_id := new_id()
	now := unix_ms()
	relative := normalize_path(req.relative_path)
	if relative == "" do relative = req.name
	directory := directory_path(relative)
	file_type := req.type
	if file_type == "" do file_type = "application/octet-stream"

	st, perr := prepare(
		db,
		`
		INSERT INTO files (id, name, type, size, chunk_count, created_at, relative_path, directory_path)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
	`,
	)
	if perr != "" do return nil, 500, perr
	defer sqlite3_finalize(st)
	bind_text(st, 1, file_id)
	bind_text(st, 2, req.name)
	bind_text(st, 3, file_type)
	bind_i64(st, 4, req.size)
	bind_i64(st, 5, i64(len(pieces)))
	bind_i64(st, 6, now)
	bind_text(st, 7, relative)
	bind_text(st, 8, directory)
	if sqlite3_step(st) != SQLITE_DONE {
		return nil, 500, db_fail(db, "insert file")
	}

	cst, cerr := prepare(
		db,
		`
		INSERT INTO chunks (id, file_id, file_name, chunk_index, text, page, embedding_json)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
	`,
	)
	if cerr != "" do return nil, 500, cerr
	defer sqlite3_finalize(cst)

	for piece in pieces {
		source := piece.text
		if len(piece.embedding) == 0 {
			return nil, 400, "Each chunk needs an embedding."
		}
		vec := to_f32(piece.embedding)
		raw, merr := json.marshal(vec)
		if merr != nil do return nil, 500, "could not encode embedding"
		// sqlite3_reset is not bound; re-prepare would be slower. Bind overwrites.
		// Statements must be reset before reuse.
		sqlite3_reset(cst)
		bind_text(cst, 1, new_id())
		bind_text(cst, 2, file_id)
		bind_text(cst, 3, req.name)
		bind_i64(cst, 4, i64(piece.index))
		bind_text(cst, 5, source)
		bind_page(cst, 6, piece.page)
		bind_text(cst, 7, string(raw))
		if sqlite3_step(cst) != SQLITE_DONE {
			return nil, 500, db_fail(db, "insert chunk")
		}
	}

	if e := db_exec(db, "COMMIT"); e != "" {
		return nil, 500, e
	}
	committed = true
	data, _ := json.marshal(Index_Result{file_id, req.name, len(pieces)})
	return data, 200, ""
}

list_files :: proc(db: ^DB) -> (files: []Stored_File, err: string) {
	st, perr := prepare(
		db,
		`
		SELECT id, name, type, size, chunk_count, created_at, relative_path, directory_path
		FROM files ORDER BY created_at DESC
	`,
	)
	if perr != "" do return nil, perr
	defer sqlite3_finalize(st)
	out := make([dynamic]Stored_File)
	for sqlite3_step(st) == SQLITE_ROW {
		append(
			&out,
			Stored_File {
				id = column_text(st, 0),
				name = column_text(st, 1),
				type = column_text(st, 2),
				size = sqlite3_column_int64(st, 3),
				chunk_count = int(sqlite3_column_int64(st, 4)),
				created_at = sqlite3_column_int64(st, 5),
				relative_path = column_text(st, 6),
				directory_path = column_text(st, 7),
			},
		)
	}
	return out[:], ""
}

list_chunks :: proc(db: ^DB) -> (chunks: []Stored_Chunk, err: string) {
	st, perr := prepare(
		db,
		`
		SELECT id, file_id, file_name, chunk_index, text, page
		FROM chunks ORDER BY file_name, chunk_index
	`,
	)
	if perr != "" do return nil, perr
	defer sqlite3_finalize(st)
	out := make([dynamic]Stored_Chunk)
	for sqlite3_step(st) == SQLITE_ROW {
		append(
			&out,
			Stored_Chunk {
				id = column_text(st, 0),
				file_id = column_text(st, 1),
				file_name = column_text(st, 2),
				index = int(sqlite3_column_int64(st, 3)),
				text = column_text(st, 4),
				page = column_page(st, 5),
			},
		)
	}
	return out[:], ""
}

load_vectors :: proc(db: ^DB) -> (chunks: []Vec_Chunk, err: string) {
	st, perr := prepare(
		db,
		`
		SELECT id, file_id, file_name, chunk_index, text, page, embedding_json FROM chunks
	`,
	)
	if perr != "" do return nil, perr
	defer sqlite3_finalize(st)
	out := make([dynamic]Vec_Chunk)
	for sqlite3_step(st) == SQLITE_ROW {
		raw := column_text(st, 6)
		vec: []f32
		if uerr := json.unmarshal(transmute([]byte)(raw), &vec); uerr != nil {
			vec = {}
		}
		append(
			&out,
			Vec_Chunk {
				id = column_text(st, 0),
				file_id = column_text(st, 1),
				file_name = column_text(st, 2),
				index = int(sqlite3_column_int64(st, 3)),
				text = column_text(st, 4),
				page = column_page(st, 5),
				embedding = vec,
			},
		)
	}
	return out[:], ""
}

list_marks :: proc(db: ^DB) -> (marks: []Stored_Mark, err: string) {
	st, perr := prepare(
		db,
		`
		SELECT chunk_id, file_id, file_name, chunk_index, text, page, color, created_at
		FROM marks ORDER BY created_at DESC
	`,
	)
	if perr != "" do return nil, perr
	defer sqlite3_finalize(st)
	out := make([dynamic]Stored_Mark)
	for sqlite3_step(st) == SQLITE_ROW {
		append(
			&out,
			Stored_Mark {
				chunk_id = column_text(st, 0),
				file_id = column_text(st, 1),
				file_name = column_text(st, 2),
				index = int(sqlite3_column_int64(st, 3)),
				text = column_text(st, 4),
				page = column_page(st, 5),
				color = column_text(st, 6),
				created_at = sqlite3_column_int64(st, 7),
			},
		)
	}
	return out[:], ""
}

save_mark :: proc(db: ^DB, mark: Stored_Mark) -> string {
	st, err := prepare(
		db,
		`
		INSERT INTO marks (chunk_id, file_id, file_name, chunk_index, text, page, color, created_at)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
		ON CONFLICT(chunk_id) DO UPDATE SET
			file_id = excluded.file_id,
			file_name = excluded.file_name,
			chunk_index = excluded.chunk_index,
			text = excluded.text,
			page = excluded.page,
			color = excluded.color,
			created_at = excluded.created_at
	`,
	)
	if err != "" do return err
	defer sqlite3_finalize(st)
	bind_text(st, 1, mark.chunk_id)
	bind_text(st, 2, mark.file_id)
	bind_text(st, 3, mark.file_name)
	bind_i64(st, 4, i64(mark.index))
	bind_text(st, 5, mark.text)
	bind_page(st, 6, mark.page)
	bind_text(st, 7, mark.color)
	bind_i64(st, 8, mark.created_at)
	if sqlite3_step(st) != SQLITE_DONE do return db_fail(db, "save mark")
	return ""
}

delete_mark :: proc(db: ^DB, chunk_id: string) -> string {
	st, err := prepare(db, "DELETE FROM marks WHERE chunk_id = ?1")
	if err != "" do return err
	defer sqlite3_finalize(st)
	bind_text(st, 1, chunk_id)
	if sqlite3_step(st) != SQLITE_DONE do return db_fail(db, "delete mark")
	return ""
}

delete_file :: proc(db: ^DB, file_id: string) -> string {
	if e := db_exec(db, "BEGIN IMMEDIATE"); e != "" do return e
	committed := false
	defer if !committed {db_exec(db, "ROLLBACK")}
	sqls := []string {
		"DELETE FROM marks WHERE file_id = ?1",
		"DELETE FROM chunks WHERE file_id = ?1",
		"DELETE FROM files WHERE id = ?1",
	}
	for sql in sqls {
		st, err := prepare(db, sql)
		if err != "" do return err
		bind_text(st, 1, file_id)
		rc := sqlite3_step(st)
		sqlite3_finalize(st)
		if rc != SQLITE_DONE do return db_fail(db, "delete file")
	}
	if e := db_exec(db, "COMMIT"); e != "" do return e
	committed = true
	return ""
}

clear_library :: proc(db: ^DB) -> string {
	return db_exec(
		db,
		"BEGIN IMMEDIATE; DELETE FROM marks; DELETE FROM chunks; DELETE FROM files; COMMIT;",
	)
}

search_library :: proc(db: ^DB, req: Search_Request) -> (body: []byte, status: int, err: string) {
	query := strings.trim_space(req.query)
	if query == "" do return nil, 400, "Query is required."
	top_k := 8
	if v, ok := req.top_k.?; ok && v >= 1 do top_k = int(v)
	min_score := 0.12
	if v, ok := req.min_score.?; ok do min_score = v
	vw := 0.5
	kw := 0.5
	if v, ok := req.vector_weight.?; ok do vw = v
	if v, ok := req.keyword_weight.?; ok do kw = v
	sum := vw + kw
	if sum > 0 {
		vw /= sum
		kw /= sum
	} else {
		vw, kw = 0.5, 0.5
	}

	if len(req.embedding) == 0 do return nil, 400, "Query embedding is required."
	qvec := to_f32(req.embedding)
	docs, lerr := load_vectors(db)
	if lerr != "" do return nil, 500, lerr
	if len(docs) == 0 {
		data, _ := json.marshal(struct {
			hits: []Search_Hit `json:"hits"`,
		}{})
		return data, 200, ""
	}

	bm_docs := make([]Bm25_Doc, len(docs))
	for d, i in docs {
		bm_docs[i] = {d.id, d.text}
	}
	index := bm25_build(bm_docs)
	raw_scores := bm25_score(index, query)
	norm_scores := bm25_normalize(raw_scores)

	hits := make([dynamic]Search_Hit)
	for d in docs {
		vector_score := cosine(qvec, d.embedding)
		raw_kw := raw_scores[d.id]
		keyword_score := norm_scores[d.id]
		score := (vw * vector_score) + (kw * keyword_score)
		has_keyword := raw_kw > 0
		if score < min_score && !has_keyword && vector_score < 0.05 do continue
		if !has_keyword && vector_score < min_score && score < min_score do continue
		append(
			&hits,
			Search_Hit {
				chunk_id = d.id,
				file_id = d.file_id,
				file_name = d.file_name,
				text = d.text,
				page = d.page,
				index = d.index,
				score = score,
				vector_score = vector_score,
				keyword_score = keyword_score,
				bm25_raw = raw_kw,
			},
		)
	}
	slice.sort_by(hits[:], proc(a, b: Search_Hit) -> bool {
			if a.score != b.score do return a.score > b.score
			if a.keyword_score != b.keyword_score do return a.keyword_score > b.keyword_score
			return a.vector_score > b.vector_score
		})
	n := min(len(hits), top_k)
	payload := struct {
		hits: []Search_Hit `json:"hits"`,
	}{hits[:n]}
	data, merr := json.marshal(payload)
	if merr != nil do return nil, 500, "could not encode search results"
	return data, 200, ""
}

export_library :: proc(db: ^DB) -> (body: []byte, err: string) {
	files, ferr := list_files(db)
	if ferr != "" do return nil, ferr
	vecs, verr := load_vectors(db)
	if verr != "" do return nil, verr
	marks, merr := list_marks(db)
	if merr != "" do return nil, merr
	chunks := make([]Stored_Chunk, len(vecs))
	for v, i in vecs {
		chunks[i] = {
			id        = v.id,
			file_id   = v.file_id,
			file_name = v.file_name,
			index     = v.index,
			text      = v.text,
			page      = v.page,
			embedding = v.embedding,
		}
	}
	payload := Export_Payload{3, iso_now(), files, chunks, marks}
	data, jerr := json.marshal(payload)
	if jerr != nil do return nil, "could not encode export"
	return data, ""
}

import_library :: proc(db: ^DB, payload: Import_Payload) -> string {
	if payload.files == nil || payload.chunks == nil {
		return "Invalid import payload."
	}
	if e := db_exec(db, "BEGIN IMMEDIATE"); e != "" do return e
	committed := false
	defer if !committed {db_exec(db, "ROLLBACK")}
	if e := db_exec(db, "DELETE FROM marks; DELETE FROM chunks; DELETE FROM files;"); e != "" {
		return e
	}
	for f in payload.files {
		st, err := prepare(
			db,
			`
			INSERT INTO files (id, name, type, size, chunk_count, created_at, relative_path, directory_path)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
		`,
		)
		if err != "" do return err
		bind_text(st, 1, f.id)
		bind_text(st, 2, f.name)
		bind_text(st, 3, f.type)
		bind_i64(st, 4, f.size)
		bind_i64(st, 5, i64(f.chunk_count))
		bind_i64(st, 6, f.created_at)
		bind_text(st, 7, f.relative_path)
		bind_text(st, 8, f.directory_path)
		rc := sqlite3_step(st)
		sqlite3_finalize(st)
		if rc != SQLITE_DONE do return db_fail(db, "import file")
	}
	for c in payload.chunks {
		raw, merr := json.marshal(c.embedding)
		if merr != nil do return "could not encode imported embedding"
		st, err := prepare(
			db,
			`
			INSERT INTO chunks (id, file_id, file_name, chunk_index, text, page, embedding_json)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
		`,
		)
		if err != "" do return err
		bind_text(st, 1, c.id)
		bind_text(st, 2, c.file_id)
		bind_text(st, 3, c.file_name)
		bind_i64(st, 4, i64(c.index))
		bind_text(st, 5, c.text)
		bind_page(st, 6, c.page)
		bind_text(st, 7, string(raw))
		rc := sqlite3_step(st)
		sqlite3_finalize(st)
		if rc != SQLITE_DONE do return db_fail(db, "import chunk")
	}
	for m in payload.marks {
		if e := save_mark(db, m); e != "" do return e
	}
	if e := db_exec(db, "COMMIT"); e != "" do return e
	committed = true
	return ""
}

answer_locally :: proc(req: Chat_Request) -> string {
	q := strings.trim_space(req.question)
	if q == "" do return "Ask a question about the documents in the library."
	if len(req.contexts) == 0 {
		return(
			"No retrieved passages were attached. Search the library first, then ask again. This bridge answers from local documents and does not call GitHub Copilot." \
		)
	}
	b := strings.builder_make()
	strings.write_string(
		&b,
		"Local answer from the Tulane library. This bridge does not call GitHub Copilot.\n\n",
	)
	q_tokens := token_set(q)
	best := make([dynamic]Scored_Sentence)
	for c, i in req.contexts {
		cite := fmt.aprintf("%s, chunk %d", c.file_name, c.chunk_index + 1)
		if p, ok := c.page.?; ok {
			cite = fmt.aprintf("%s, page %d", cite, p)
		}
		for sentence in split_sentences(c.text) {
			score := overlap(q_tokens, token_set(sentence))
			append(&best, Scored_Sentence{score, sentence, cite})
		}
		if i >= 7 do break
	}
	slice.sort_by(best[:], proc(a, b: Scored_Sentence) -> bool {return a.score > b.score})
	written := 0
	seen := make(map[string]bool)
	defer delete(seen)
	for item in best {
		if item.score <= 0 && written > 0 do continue
		if seen[item.text] do continue
		seen[item.text] = true
		fmt.sbprintf(&b, "- %s\n  (%s)\n\n", strings.trim_space(item.text), item.cite)
		written += 1
		if written >= 4 do break
	}
	if written == 0 {
		c := req.contexts[0]
		fmt.sbprintf(&b, "%s\n(%s, chunk %d)\n", c.text, c.file_name, c.chunk_index + 1)
	}
	return strings.to_string(b)
}

split_sentences :: proc(text: string) -> []string {
	out := make([dynamic]string)
	start := 0
	for i in 0 ..< len(text) {
		if text[i] == '.' || text[i] == '?' || text[i] == '!' || text[i] == '\n' {
			part := strings.trim_space(text[start:i + 1])
			if len(part) >= 20 do append(&out, part)
			start = i + 1
		}
	}
	tail := strings.trim_space(text[start:])
	if len(tail) >= 20 do append(&out, tail)
	if len(out) == 0 && strings.trim_space(text) != "" {
		append(&out, strings.trim_space(text))
	}
	return out[:]
}

token_set :: proc(text: string) -> map[string]bool {
	out := make(map[string]bool)
	for t in tokenize_terms(text) {
		out[t] = true
	}
	return out
}

overlap :: proc(a, b: map[string]bool) -> int {
	n := 0
	for k in a {
		if b[k] do n += 1
	}
	return n
}

normalize_path :: proc(value: string) -> string {
	trimmed := strings.trim_space(value)
	if trimmed == "" do return ""
	s, _ := strings.replace_all(trimmed, "\\", "/")
	return strings.trim(s, "/")
}

directory_path :: proc(value: string) -> string {
	normalized := normalize_path(value)
	if normalized == "" do return ""
	idx := strings.last_index(normalized, "/")
	if idx <= 0 do return ""
	return normalized[:idx]
}

unix_ms :: proc() -> i64 {
	return time.to_unix_nanoseconds(time.now()) / 1_000_000
}

iso_now :: proc() -> string {
	t := time.now()
	y, m, d := time.date(t)
	h, min, s := time.clock(t)
	return fmt.aprintf("%04d-%02d-%02dT%02d:%02d:%02dZ", y, int(m), d, h, min, s)
}

id_seq: u64

new_id :: proc() -> string {
	id_seq += 1
	n := u64(time.to_unix_nanoseconds(time.now())) ~ (id_seq * 0x9E3779B97F4A7C15)
	b: [16]byte
	for i in 0 ..< 16 {
		b[i] = u8(n >> uint((i % 8) * 8))
		n = n * 0x100000001B3 + u64(i) + id_seq
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.aprintf(
		"%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
		b[0],
		b[1],
		b[2],
		b[3],
		b[4],
		b[5],
		b[6],
		b[7],
		b[8],
		b[9],
		b[10],
		b[11],
		b[12],
		b[13],
		b[14],
		b[15],
	)
}

tokenize_terms :: proc(text: string) -> []string {
	out := make([dynamic]string)
	buf := make([dynamic]rune)
	flush :: proc(buf: ^[dynamic]rune, out: ^[dynamic]string) {
		if len(buf) < 2 {
			clear(buf)
			return
		}
		append(out, strings.to_lower(utf8.runes_to_string(buf[:])))
		clear(buf)
	}
	for r in text {
		if unicode.is_letter(r) || unicode.is_number(r) {
			append(&buf, r)
		} else {
			flush(&buf, &out)
		}
	}
	flush(&buf, &out)
	return out[:]
}

Bm25_Doc :: struct {
	id, text: string,
}

Bm25_Index :: struct {
	n:       int,
	avg_dl:  f64,
	df:      map[string]int,
	tf:      map[string]map[string]int,
	doc_len: map[string]int,
}

bm25_build :: proc(docs: []Bm25_Doc) -> Bm25_Index {
	idx := Bm25_Index {
		n       = len(docs),
		df      = make(map[string]int),
		tf      = make(map[string]map[string]int),
		doc_len = make(map[string]int),
	}
	total := 0
	for doc in docs {
		terms := tokenize_terms(doc.text)
		idx.doc_len[doc.id] = len(terms)
		total += len(terms)
		counts := make(map[string]int)
		for t in terms {
			counts[t] += 1
		}
		for term, count in counts {
			idx.df[term] += 1
			// Map headers are values. Write the inner map back after insert,
			// or the parent keeps the empty header from before growth.
			posting := idx.tf[term]
			if posting == nil do posting = make(map[string]int)
			posting[doc.id] = count
			idx.tf[term] = posting
		}
	}
	if len(docs) > 0 do idx.avg_dl = f64(total) / f64(len(docs))
	return idx
}

bm25_score :: proc(idx: Bm25_Index, query: string) -> map[string]f64 {
	out := make(map[string]f64)
	seen := make(map[string]bool)
	terms: [dynamic]string
	for t in tokenize_terms(query) {
		if seen[t] do continue
		seen[t] = true
		append(&terms, t)
	}
	if len(terms) == 0 || idx.n == 0 do return out
	candidates := make(map[string]bool)
	for t in terms {
		posting := idx.tf[t]
		if posting == nil do continue
		for id in posting {
			candidates[id] = true
		}
	}
	for id in candidates {
		out[id] = bm25_doc(idx, id, terms[:])
	}
	return out
}

bm25_normalize :: proc(scores: map[string]f64) -> map[string]f64 {
	out := make(map[string]f64)
	max_score: f64
	for _, v in scores {
		if v > max_score do max_score = v
	}
	for k, v in scores {
		if max_score <= 1e-12 {
			out[k] = 0
		} else {
			out[k] = v / max_score
		}
	}
	return out
}

bm25_doc :: proc(idx: Bm25_Index, doc_id: string, terms: []string) -> f64 {
	dl := idx.doc_len[doc_id]
	if dl == 0 do return 0
	k1: f64 = 1.2
	b: f64 = 0.75
	avg := idx.avg_dl
	if avg <= 0 do avg = 1
	score: f64
	for t in terms {
		doc_freq := idx.df[t]
		if doc_freq == 0 do continue
		posting := idx.tf[t]
		freq := 0
		if posting != nil do freq = posting[doc_id]
		if freq == 0 do continue
		idf := math_log(1 + (f64(idx.n - doc_freq) + 0.5) / (f64(doc_freq) + 0.5))
		denom := f64(freq) + k1 * (1 - b + b * (f64(dl) / avg))
		score += idf * ((f64(freq) * (k1 + 1)) / denom)
	}
	return score
}

Scored_Sentence :: struct {
	score: int,
	text:  string,
	cite:  string,
}

math_log :: proc(x: f64) -> f64 {
	return math.ln(x)
}

to_f32 :: proc(values: []f64) -> []f32 {
	out := make([]f32, len(values))
	for value, i in values {
		out[i] = f32(value)
	}
	return out
}

cosine :: proc(a, b: []f32) -> f64 {
	n := min(len(a), len(b))
	if n == 0 do return 0
	dot, na, nb: f64
	for i in 0 ..< n {
		x := f64(a[i])
		y := f64(b[i])
		dot += x * y
		na += x * x
		nb += y * y
	}
	if na <= 0 || nb <= 0 do return 0
	return dot / (math.sqrt(na) * math.sqrt(nb))
}
