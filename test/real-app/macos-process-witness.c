// Sample only owned app children and their CDP-reported browser children.
#include <errno.h>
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

static bool executable_matches(pid_t pid, const char *expected) {
    char executable[PATH_MAX];
    return canonical_executable(pid, executable) && strcmp(executable, expected) == 0;
}

static bool is_child_of(pid_t parent, pid_t child) {
    pid_t children[256];
    int count = child_pids(parent, children);
    for (int i = 0; i < count; i++) {
        if (children[i] == child) return true;
    }
    return false;
}

static bool launchd_owns(pid_t host, pid_t proxy, pid_t guardian, pid_t browser, const char *expected) {
    // Read the exact guardian's ppid without enumerating launchd's other jobs.
    struct proc_bsdinfo info;
    if (proc_pidinfo(guardian, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info) ||
        info.pbi_pid != (uint32_t)guardian || info.pbi_ppid != 1 || info.pbi_pgid != (uint32_t)guardian ||
        info.pbi_uid != (uint32_t)geteuid()) return false;
    return executable_matches(host, expected) && is_child_of(host, proxy) &&
        executable_matches(proxy, expected) && executable_matches(guardian, expected) &&
        is_child_of(guardian, browser) && getpgid(browser) == guardian;
}

static int launchd_witness(int argc, char **argv) {
    if (argc < 7 || argc > 135) return 2;
    char expected[PATH_MAX];
    if (!realpath(argv[2], expected)) return 2;
    pid_t host = parse_pid(argv[3]);
    pid_t proxy = parse_pid(argv[4]);
    pid_t guardian = parse_pid(argv[5]);
    pid_t browser = parse_pid(argv[6]);
    if (!host || !proxy || !guardian || !browser || guardian == browser || host == proxy ||
        host == guardian || proxy == guardian) return 2;
    if (!launchd_owns(host, proxy, guardian, browser, expected)) return 3;
    char executable[PATH_MAX];
    if (!canonical_executable(browser, executable)) return 4;
    for (int i = 7; i < argc; i++) {
        pid_t member = parse_pid(argv[i]);
        if (!member || getpgid(member) != guardian) return 3;
    }
    if (!launchd_owns(host, proxy, guardian, browser, expected)) return 3;
    printf("%d%c%s%c", browser, 0, executable, 0);
    return 0;
}

int main(int argc, char **argv) {
    if (argc >= 2 && strcmp(argv[1], "--launchd") == 0) return launchd_witness(argc, argv);
    if (argc == 4 && strcmp(argv[1], "--host") == 0) {
        pid_t host = parse_pid(argv[2]);
        char expected[PATH_MAX];
        struct proc_bsdinfo info;
        if (!host || !realpath(argv[3], expected)) return 2;
        if (proc_pidinfo(host, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info) ||
            info.pbi_pid != (uint32_t)host || info.pbi_uid != (uint32_t)geteuid() ||
            !executable_matches(host, expected)) return 3;
        printf("%llu.%06llu\n", (unsigned long long)info.pbi_start_tvsec, (unsigned long long)info.pbi_start_tvusec);
        return 0;
    }
    if (argc == 3 && strcmp(argv[1], "--group-empty") == 0) {
        pid_t group = parse_pid(argv[2]);
        pid_t member;
        if (!group) return 2;
        errno = 0;
        int count = proc_listpgrppids(group, &member, sizeof(member));
        if (errno != 0 || count < 0) return 4;
        return count == 0 ? 0 : 3;
    }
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
