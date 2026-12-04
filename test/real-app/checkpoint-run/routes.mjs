export function appRoute(path, workspace) {
  const scope = '/api/v1/workspaces/' + workspace;
  const canonical = path.startsWith(scope + '/');
  const resource = path.replace(/^\/api\/v1(?:\/workspaces\/[^/]+(?:\/groups\/[^/]+)?)?\//, '/');
  const observed = /^\/(?:profiles\/[^/]+\/(?:start|stop)|runs(?:\/[^/]+(?:\/(?:checkpoint-protection|signals))?)?|run-checkpoint-protection)$/.test(resource);
  return { path: canonical ? path.slice(scope.length) : path,
    unexpected: observed && (!canonical || path.slice(scope.length) !== resource), resource };
}
