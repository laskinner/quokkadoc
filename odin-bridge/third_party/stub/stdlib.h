#pragma once
typedef unsigned long size_t;
#define NULL ((void *)0)
void *malloc(size_t n);
void *calloc(size_t n, size_t size);
void *realloc(void *p, size_t n);
void free(void *p);
int atoi(const char *s);
long atol(const char *s);
long long atoll(const char *s);
long strtol(const char *s, char **end, int base);
unsigned long strtoul(const char *s, char **end, int base);
void qsort(void *base, size_t n, size_t size,
           int (*cmp)(const void *, const void *));
void abort(void);
_Noreturn void exit(int code);
#define RAND_MAX 2147483647
int rand(void);
void srand(unsigned seed);
