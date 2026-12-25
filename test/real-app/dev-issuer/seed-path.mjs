import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function isRegularFile(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

export function resolveDevIssuerSeedPath({ env = process.env, home = homedir() } = {}) {
  if (env.AGILELYNX_DEV_ISSUER_SEED_FILE !== undefined) {
    return env.AGILELYNX_DEV_ISSUER_SEED_FILE;
  }
  if (env.POLYCHROME_TICKET_KEY_FILE !== undefined) {
    return env.POLYCHROME_TICKET_KEY_FILE;
  }
  if (!home) return undefined;
  const primary = join(home, '.agilelogin', 'dev-ticket.key');
  if (isRegularFile(primary)) return primary;
  const legacy = join(home, '.polychrome', 'ticket_key');
  if (isRegularFile(legacy)) return legacy;
  return undefined;
}
