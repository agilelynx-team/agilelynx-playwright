// Read only the CDP-reported direct children of our dedicated app host.
#include <libproc.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/types.h>

static pid_t parse_pid(const char *value) {
    char *end;
    long parsed = strtol(value, &end, 10);
    return *value && !*end && parsed > 0 && parsed <= INT_MAX ? (pid_t)parsed : 0;
}

static bool all_children(pid_t host, const pid_t browsers[2], int browser_count) {
    pid_t children[256];
    int count = proc_listchildpids(host, children, sizeof(children));
    if (count <= 0 || count > (int)(sizeof(children) / sizeof(children[0]))) return false;
    bool found[2] = {false, false};
    for (int i = 0; i < count; i++) {
        if (children[i] == browsers[0]) found[0] = true;
        if (children[i] == browsers[1]) found[1] = true;
    }
    return found[0] && (browser_count == 1 || found[1]);
}

int main(int argc, char **argv) {
    if (argc != 3 && argc != 4) return 2;
    int browser_count = argc - 2;
    pid_t host = parse_pid(argv[1]);
    pid_t browsers[2] = {parse_pid(argv[2]), browser_count == 2 ? parse_pid(argv[3]) : 0};
    if (!host || !browsers[0] || (browser_count == 2 && (!browsers[1] || browsers[0] == browsers[1]))) return 2;
    if (!all_children(host, browsers, browser_count)) return 3;

    char executable[2][PATH_MAX];
    for (int i = 0; i < browser_count; i++) {
        char path[PROC_PIDPATHINFO_MAXSIZE];
        if (proc_pidpath(browsers[i], path, sizeof(path)) <= 0 || !realpath(path, executable[i])) return 4;
    }
    if (!all_children(host, browsers, browser_count)) return 3;
    for (int i = 0; i < browser_count; i++) {
        printf("%d%c%s%c", browsers[i], 0, executable[i], 0);
    }
    return 0;
}
