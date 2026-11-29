// Sample only owned app children and their CDP-reported browser children.
#include <libproc.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

static pid_t parse_pid(const char *value) {
    char *end;
    long parsed = strtol(value, &end, 10);
    return *value && !*end && parsed > 0 && parsed <= INT_MAX ? (pid_t)parsed : 0;
}

static int child_pids(pid_t parent, pid_t children[256]) {
    int count = proc_listchildpids(parent, children, 256 * sizeof(pid_t));
    return count > 0 && count < 256 ? count : 0;
}

static bool canonical_executable(pid_t pid, char executable[PATH_MAX]) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    return proc_pidpath(pid, path, sizeof(path)) > 0 && realpath(path, executable) != NULL;
}

static bool snapshot_parents(pid_t host, const char *supervisor_executable,
                             const pid_t browsers[2], int browser_count, pid_t parents[2]) {
    pid_t host_children[256];
    int count = child_pids(host, host_children);
    for (int i = 0; i < count; i++) {
        pid_t child = host_children[i];
        if (supervisor_executable == NULL) {
            for (int j = 0; j < browser_count; j++) {
                if (child == browsers[j]) parents[j] = host;
            }
            continue;
        }
        // The macOS fixture runs an exact app binary in its own session and starts
        // one browser as the leader of a separate process group in that session.
        char actual[PATH_MAX];
        if (getsid(child) != child || !canonical_executable(child, actual) ||
            strcmp(actual, supervisor_executable) != 0) continue;
        pid_t children[256];
        int owned = child_pids(child, children);
        for (int k = 0; k < owned; k++) {
            for (int j = 0; j < browser_count; j++) {
                if (children[k] == browsers[j] && getpgid(browsers[j]) == browsers[j] &&
                    getsid(browsers[j]) == child) parents[j] = child;
            }
        }
    }
    return parents[0] && (browser_count == 1 ||
        (parents[1] && (supervisor_executable == NULL || parents[0] != parents[1])));
}

int main(int argc, char **argv) {
    int first_pid = 1;
    const char *supervisor_executable = NULL;
    char expected[PATH_MAX];
    if (argc >= 3 && strcmp(argv[1], "--supervisor") == 0) {
        if (!realpath(argv[2], expected)) return 2;
        supervisor_executable = expected;
        first_pid = 3;
    }
    int browser_count = argc - first_pid - 1;
    if (browser_count != 1 && browser_count != 2) return 2;
    pid_t host = parse_pid(argv[first_pid]);
    pid_t browsers[2] = {parse_pid(argv[first_pid + 1]), browser_count == 2 ? parse_pid(argv[first_pid + 2]) : 0};
    if (!host || !browsers[0] || (browser_count == 2 && (!browsers[1] || browsers[0] == browsers[1]))) return 2;
    if (supervisor_executable != NULL) {
        char owner[PATH_MAX];
        if (!canonical_executable(host, owner) || strcmp(owner, supervisor_executable) != 0) return 3;
    }
    pid_t parents[2] = {0, 0};
    if (!snapshot_parents(host, supervisor_executable, browsers, browser_count, parents)) return 3;

    char executable[2][PATH_MAX];
    for (int i = 0; i < browser_count; i++) {
        if (!canonical_executable(browsers[i], executable[i])) return 4;
    }
    pid_t confirmed[2] = {0, 0};
    if (!snapshot_parents(host, supervisor_executable, browsers, browser_count, confirmed) ||
        confirmed[0] != parents[0] || confirmed[1] != parents[1]) return 3;
    for (int i = 0; i < browser_count; i++) {
        printf("%d%c%s%c", browsers[i], 0, executable[i], 0);
    }
    return 0;
}
