import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  clearSession,
  loadSession,
  saveSession,
  setActiveTeam,
} from '@/utils/config';

let home: string;
let savedHome: string | undefined;

const currentFile = () =>
  path.join(home, '.config', 'couchbase-traces', 'cli', 'session.json');

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-cli-config-'));
  savedHome = process.env.HOME;
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('CLI session config', () => {
  it('saves under ~/.config/couchbase-traces/cli with mode 0600', () => {
    saveSession({ appUrl: 'https://traces.example.com', cookies: ['a=b'] });
    expect(fs.existsSync(currentFile())).toBe(true);
    expect(fs.statSync(currentFile()).mode & 0o777).toBe(0o600);
    expect(loadSession()).toEqual({
      appUrl: 'https://traces.example.com',
      cookies: ['a=b'],
    });
  });

  it('updates activeTeamId without altering appUrl or cookies', () => {
    saveSession({ appUrl: 'https://traces.example.com', cookies: ['a=b'] });
    setActiveTeam('team-123');
    expect(loadSession()).toEqual({
      appUrl: 'https://traces.example.com',
      cookies: ['a=b'],
      activeTeamId: 'team-123',
    });
  });

  it('returns null when no session exists', () => {
    expect(loadSession()).toBeNull();
  });

  it('clearSession deletes the saved session file', () => {
    saveSession({ appUrl: 'https://traces.example.com', cookies: [] });
    clearSession();
    expect(fs.existsSync(currentFile())).toBe(false);
  });
});
