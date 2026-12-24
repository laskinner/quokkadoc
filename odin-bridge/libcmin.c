typedef unsigned long size_t;

void *memcpy(void *dst, const void *src, size_t n) {
  unsigned char *d = dst;
  const unsigned char *s = src;
  for (size_t i = 0; i < n; i++)
    d[i] = s[i];
  return dst;
}

int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = a;
  const unsigned char *y = b;
  for (size_t i = 0; i < n; i++) {
    if (x[i] != y[i])
      return (int)x[i] - (int)y[i];
  }
  return 0;
}

void *memchr(const void *s, int c, size_t n) {
  const unsigned char *p = s;
  for (size_t i = 0; i < n; i++) {
    if (p[i] == (unsigned char)c)
      return (void *)(p + i);
  }
  return 0;
}

size_t strlen(const char *s) {
  size_t n = 0;
  while (s[n])
    n++;
  return n;
}

int strcmp(const char *a, const char *b) {
  while (*a && *a == *b) {
    a++;
    b++;
  }
  return (unsigned char)*a - (unsigned char)*b;
}

int strncmp(const char *a, const char *b, size_t n) {
  for (size_t i = 0; i < n; i++) {
    if (a[i] != b[i] || a[i] == 0)
      return (unsigned char)a[i] - (unsigned char)b[i];
  }
  return 0;
}

char *strchr(const char *s, int c) {
  for (;;) {
    if (*s == (char)c)
      return (char *)s;
    if (*s == 0)
      return 0;
    s++;
  }
}

char *strrchr(const char *s, int c) {
  const char *found = 0;
  for (;;) {
    if (*s == (char)c)
      found = s;
    if (*s == 0)
      return (char *)found;
    s++;
  }
}

void abort(void) { __builtin_trap(); }

unsigned long __stack_chk_guard = 0x00A5A5A5;

void __stack_chk_fail(void) { __builtin_trap(); }

char *strstr(const char *hay, const char *needle) {
  if (needle[0] == 0)
    return (char *)hay;
  for (; *hay; hay++) {
    size_t i = 0;
    while (needle[i] && hay[i] == needle[i])
      i++;
    if (needle[i] == 0)
      return (char *)hay;
  }
  return 0;
}

size_t strspn(const char *s, const char *accept) {
  size_t n = 0;
  for (; s[n]; n++) {
    int ok = 0;
    for (size_t i = 0; accept[i]; i++)
      if (s[n] == accept[i])
        ok = 1;
    if (!ok)
      break;
  }
  return n;
}

size_t strcspn(const char *s, const char *reject) {
  size_t n = 0;
  for (; s[n]; n++) {
    for (size_t i = 0; reject[i]; i++)
      if (s[n] == reject[i])
        return n;
  }
  return n;
}

typedef struct tm_min {
  int tm_sec, tm_min, tm_hour, tm_mday, tm_mon, tm_year, tm_wday, tm_yday,
      tm_isdst;
} tm_min;

static tm_min g_tm;

tm_min *gmtime(const long *t) {
  (void)t;
  g_tm.tm_mday = 1;
  g_tm.tm_year = 126;
  return &g_tm;
}

size_t strftime(char *s, size_t max, const char *fmt, const tm_min *tm) {
  (void)fmt;
  (void)tm;
  if (max == 0)
    return 0;
  s[0] = 0;
  return 0;
}

double fabs(double x) { return x < 0 ? -x : x; }

static double sqrt_newton(double x) {
  if (x <= 0)
    return 0;
  double g = x;
  for (int i = 0; i < 24; i++)
    g = 0.5 * (g + x / g);
  return g;
}

double sqrt(double x) { return sqrt_newton(x); }
double log(double x) {
  (void)x;
  return 0;
}
double log10(double x) {
  (void)x;
  return 0;
}
double sin(double x) {
  (void)x;
  return 0;
}
double cos(double x) {
  (void)x;
  return 1;
}
double floor(double x) { return (double)(long long)x; }
double ceil(double x) { return floor(x) + (x > floor(x) ? 1 : 0); }
double pow(double x, double y) {
  (void)x;
  (void)y;
  return 0;
}
double fmod(double x, double y) {
  (void)y;
  return x;
}
double exp(double x) {
  (void)x;
  return 0;
}
double atan(double x) {
  (void)x;
  return 0;
}
double atan2(double y, double x) {
  (void)y;
  (void)x;
  return 0;
}

typedef struct Block {
  size_t size;
  int free;
  struct Block *next;
} Block;

static unsigned char raw_heap[8 * 1024 * 1024];
static Block *free_head;

static void heap_init(void) {
  if (free_head)
    return;
  free_head = (Block *)raw_heap;
  free_head->size = sizeof(raw_heap) - sizeof(Block);
  free_head->free = 1;
  free_head->next = 0;
}

int __fe_getround(void) { return 0; }
int __fe_raise_inexact(void) { return 0; }

void *malloc(size_t n) {
  heap_init();
  n = (n + 15) & ~(size_t)15;
  if (n == 0)
    n = 16;
  for (Block *b = free_head; b; b = b->next) {
    if (!b->free || b->size < n)
      continue;
    if (b->size >= n + sizeof(Block) + 32) {
      Block *rest = (Block *)((unsigned char *)(b + 1) + n);
      rest->size = b->size - n - sizeof(Block);
      rest->free = 1;
      rest->next = b->next;
      b->size = n;
      b->next = rest;
    }
    b->free = 0;
    return b + 1;
  }
  return 0;
}

void free(void *p) {
  if (!p)
    return;
  Block *b = ((Block *)p) - 1;
  b->free = 1;
  for (Block *cur = free_head; cur && cur->next; cur = cur->next) {
    unsigned char *end = (unsigned char *)(cur + 1) + cur->size;
    if (cur->free && (Block *)end == cur->next && cur->next->free) {
      cur->size += sizeof(Block) + cur->next->size;
      cur->next = cur->next->next;
    }
  }
}

void *realloc(void *p, size_t n) {
  if (!p)
    return malloc(n);
  if (n == 0) {
    free(p);
    return 0;
  }
  Block *b = ((Block *)p) - 1;
  if (b->size >= n)
    return p;
  void *next = malloc(n);
  if (!next)
    return 0;
  memcpy(next, p, b->size);
  free(p);
  return next;
}
