#include <dlfcn.h>

void load_plugin(void) {
    dlopen("libfoo.so", 1);
}
