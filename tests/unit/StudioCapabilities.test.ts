import { describe, expect, it } from 'vitest';
import { studioMode } from '../../src/renderer/desktop';
import { createWebApi } from '../../src/renderer/webApi';
import { DESKTOP_CAPABILITIES } from '../../src/shared/ipc';

describe('studio navigation', () => {
  it('keeps every desktop feature', () => {
    expect(studioMode(DESKTOP_CAPABILITIES)?.icon).toBe('mcp');
    expect(DESKTOP_CAPABILITIES).toMatchObject({
      mcpAvailable: true,
      agentAvailable: true,
      risuAvailable: true,
      dockerAvailable: true,
    });
  });
  it('hides the studio on old web servers', () => {
    expect(studioMode(createWebApi({ authMode: 'password' }).capabilities())).toBeUndefined();
  });
  it.each([
    [false, true, 'card'],
    [true, false, 'agent'],
    [true, true, 'card'],
  ] as const)(
    'negotiates agent=%s and cards=%s independently',
    (agentAvailable, risuAvailable, icon) => {
      const caps = createWebApi({
        authMode: 'tailscale',
        agentAvailable,
        risuAvailable,
      }).capabilities();
      expect(caps).toMatchObject({
        agentAvailable,
        risuAvailable,
        mcpAvailable: false,
        dockerAvailable: false,
      });
      expect(studioMode(caps)?.icon).toBe(icon);
    },
  );
});
