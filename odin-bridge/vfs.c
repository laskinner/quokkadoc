#include "sqlite3.h"

void *memcpy(void *, const void *, unsigned long);
void *memset(void *, int, unsigned long);

typedef struct MemFile MemFile;
struct MemFile {
	sqlite3_file base;
	unsigned char *buf;
	sqlite3_int64 size;
	sqlite3_int64 cap;
};

static int mem_close(sqlite3_file *f) {
	MemFile *m = (MemFile *)f;
	sqlite3_free(m->buf);
	m->buf = 0;
	m->base.pMethods = 0;
	return SQLITE_OK;
}

static int mem_grow(MemFile *m, sqlite3_int64 need) {
	if (need <= m->cap) return SQLITE_OK;
	sqlite3_int64 cap = m->cap > 0 ? m->cap : 4096;
	while (cap < need) {
		if (cap > (sqlite3_int64)1 << 30) return SQLITE_NOMEM;
		cap *= 2;
	}
	unsigned char *next = sqlite3_realloc(m->buf, (int)cap);
	if (next == 0) return SQLITE_NOMEM;
	if (cap > m->cap) memset(next + m->cap, 0, (unsigned long)(cap - m->cap));
	m->buf = next;
	m->cap = cap;
	return SQLITE_OK;
}

static int mem_read(sqlite3_file *f, void *dst, int amt, sqlite3_int64 offset) {
	MemFile *m = (MemFile *)f;
	if (offset < 0 || amt < 0) return SQLITE_IOERR_READ;
	if (offset >= m->size) {
		memset(dst, 0, (unsigned long)amt);
		return SQLITE_IOERR_SHORT_READ;
	}
	sqlite3_int64 avail = m->size - offset;
	if ((sqlite3_int64)amt > avail) {
		memcpy(dst, m->buf + offset, (unsigned long)avail);
		memset((unsigned char *)dst + avail, 0, (unsigned long)(amt - (int)avail));
		return SQLITE_IOERR_SHORT_READ;
	}
	memcpy(dst, m->buf + offset, (unsigned long)amt);
	return SQLITE_OK;
}

static int mem_write(sqlite3_file *f, const void *src, int amt, sqlite3_int64 offset) {
	MemFile *m = (MemFile *)f;
	if (offset < 0 || amt < 0) return SQLITE_IOERR_WRITE;
	sqlite3_int64 end = offset + amt;
	int rc = mem_grow(m, end);
	if (rc != SQLITE_OK) return rc;
	memcpy(m->buf + offset, src, (unsigned long)amt);
	if (end > m->size) m->size = end;
	return SQLITE_OK;
}

static int mem_truncate(sqlite3_file *f, sqlite3_int64 size) {
	MemFile *m = (MemFile *)f;
	if (size < 0) return SQLITE_IOERR_TRUNCATE;
	if (size > m->cap) {
		int rc = mem_grow(m, size);
		if (rc != SQLITE_OK) return rc;
	}
	m->size = size;
	return SQLITE_OK;
}

static int mem_sync(sqlite3_file *f, int flags) {
	(void)f;
	(void)flags;
	return SQLITE_OK;
}

static int mem_file_size(sqlite3_file *f, sqlite3_int64 *out) {
	*out = ((MemFile *)f)->size;
	return SQLITE_OK;
}

static int mem_lock(sqlite3_file *f, int level) {
	(void)f;
	(void)level;
	return SQLITE_OK;
}

static int mem_unlock(sqlite3_file *f, int level) {
	(void)f;
	(void)level;
	return SQLITE_OK;
}

static int mem_check_reserved(sqlite3_file *f, int *out) {
	(void)f;
	*out = 0;
	return SQLITE_OK;
}

static int mem_file_control(sqlite3_file *f, int op, void *arg) {
	(void)f;
	(void)op;
	(void)arg;
	return SQLITE_NOTFOUND;
}

static int mem_sector_size(sqlite3_file *f) {
	(void)f;
	return 512;
}

static int mem_device_characteristics(sqlite3_file *f) {
	(void)f;
	return SQLITE_IOCAP_ATOMIC512 | SQLITE_IOCAP_SAFE_APPEND | SQLITE_IOCAP_SEQUENTIAL;
}

static const sqlite3_io_methods mem_io = {
	1,
	mem_close,
	mem_read,
	mem_write,
	mem_truncate,
	mem_sync,
	mem_file_size,
	mem_lock,
	mem_unlock,
	mem_check_reserved,
	mem_file_control,
	mem_sector_size,
	mem_device_characteristics,
};

static int mem_open(sqlite3_vfs *vfs, const char *name, sqlite3_file *file, int flags, int *out_flags) {
	(void)vfs;
	(void)name;
	MemFile *m = (MemFile *)file;
	memset(m, 0, sizeof(*m));
	m->base.pMethods = &mem_io;
	if (out_flags) *out_flags = flags;
	return SQLITE_OK;
}

static int mem_delete(sqlite3_vfs *vfs, const char *name, int sync_dir) {
	(void)vfs;
	(void)name;
	(void)sync_dir;
	return SQLITE_OK;
}

static int mem_access(sqlite3_vfs *vfs, const char *name, int flags, int *out) {
	(void)vfs;
	(void)name;
	(void)flags;
	*out = 0;
	return SQLITE_OK;
}

static int mem_full_path(sqlite3_vfs *vfs, const char *name, int n_out, char *out) {
	(void)vfs;
	if (name == 0) name = "";
	int i = 0;
	for (; name[i] && i < n_out - 1; i++) out[i] = name[i];
	out[i] = 0;
	return SQLITE_OK;
}

static int mem_randomness(sqlite3_vfs *vfs, int n, char *out) {
	(void)vfs;
	static unsigned int state = 0xC0FFEEU;
	for (int i = 0; i < n; i++) {
		state = state * 1664525u + 1013904223u;
		out[i] = (char)(state >> 16);
	}
	return n;
}

static int mem_sleep(sqlite3_vfs *vfs, int microseconds) {
	(void)vfs;
	return microseconds;
}

static int mem_current_time(sqlite3_vfs *vfs, double *out) {
	(void)vfs;
	*out = 2460672.5;
	return SQLITE_OK;
}

static int mem_get_last_error(sqlite3_vfs *vfs, int n, char *buf) {
	(void)vfs;
	if (n > 0 && buf) buf[0] = 0;
	return 0;
}

static sqlite3_vfs mem_vfs = {
	1,
	sizeof(MemFile),
	512,
	0,
	"mem",
	0,
	mem_open,
	mem_delete,
	mem_access,
	mem_full_path,
	0,
	0,
	0,
	0,
	mem_randomness,
	mem_sleep,
	mem_current_time,
	mem_get_last_error,
};

int sqlite3_os_init(void) {
	return sqlite3_vfs_register(&mem_vfs, 1);
}

int sqlite3_os_end(void) {
	return SQLITE_OK;
}

int qd_sqlite_boot(void *heap, int nbytes) {
	int rc = sqlite3_config(SQLITE_CONFIG_MEMSTATUS, 0);
	if (rc != SQLITE_OK) return rc;
	rc = sqlite3_config(SQLITE_CONFIG_HEAP, heap, nbytes, 8);
	if (rc != SQLITE_OK) return rc;
	return sqlite3_initialize();
}

int qd_open_memory(sqlite3 **db) {
	return sqlite3_open_v2(
		":memory:",
		db,
		SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_MEMORY,
		"mem");
}

int qd_snapshot(sqlite3 *db, unsigned char **out, long long *n) {
	sqlite3_int64 size = 0;
	unsigned char *data = sqlite3_serialize(db, "main", &size, 0);
	if (data == 0) return SQLITE_NOMEM;
	*out = data;
	*n = (long long)size;
	return SQLITE_OK;
}

int qd_load_snapshot(sqlite3 *db, const void *data, int n) {
	unsigned char *copy = sqlite3_malloc(n > 0 ? n : 1);
	if (copy == 0) return SQLITE_NOMEM;
	if (n > 0) memcpy(copy, data, (unsigned long)n);
	return sqlite3_deserialize(
		db,
		"main",
		copy,
		n,
		n > 0 ? n : 1,
		SQLITE_DESERIALIZE_FREEONCLOSE | SQLITE_DESERIALIZE_RESIZEABLE);
}
