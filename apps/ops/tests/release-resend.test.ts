// "Send the ones that didn't go" (lib/release-resend.ts): admins only, the current cycle only, released decisions only,
// and the sender's real counts passed back.
import { describe, expect, it, vi } from 'vitest';
import type { BatchResult } from '@/lib/email/send';
import { resendDecisionEmailsWith, type ResendDeps } from '@/lib/release-resend';

const NOW = new Date('2026-11-25T01:00:00Z');
const done: BatchResult = { ok: true, kind: 'decisions', sent: 2, skipped: 19, failed: 0, notConfigured: false, at: NOW.toISOString(), failedIds: [], unsure: 0, inProgress: 0 };

// Stand-ins: an admin, the current cycle c1 released an hour ago, a sender that sent the 2 left.
function deps(over: Partial<ResendDeps> = {}) {
  const send = vi.fn(async (_id: string) => done);
  return {
    send,
    d: {
      role: async () => 'admin',
      currentCycle: async () => ({ id: 'c1', decisions_released_at: '2026-11-25T00:00:00Z' }),
      send,
      ...over,
    } as ResendDeps,
  };
}

describe('resendDecisionEmailsWith', () => {
  it('sends for the current released cycle and passes back the real counts', async () => {
    const { d, send } = deps();
    expect(await resendDecisionEmailsWith(d, 'c1', NOW)).toEqual({ ok: true, emails: { state: 'sent', sent: 2, skipped: 19, failed: 0, failedIds: [], unsure: 0, inProgress: 0 } });
    expect(send).toHaveBeenCalledWith('c1');
  });

  it('refuses anyone but an admin, and sends nothing', async () => {
    for (const role of ['board', null]) {
      const { d, send } = deps({ role: async () => role });
      expect(await resendDecisionEmailsWith(d, 'c1', NOW)).toEqual({ ok: false, message: 'Only a board member with admin rights can send decisions.' });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('refuses any cycle but the current one, and when there is none', async () => {
    const a = deps();
    expect(await resendDecisionEmailsWith(a.d, 'old-cycle', NOW)).toEqual({ ok: false, message: 'Emails can only be sent for the current cycle.' });
    expect(a.send).not.toHaveBeenCalled();
    const b = deps({ currentCycle: async () => null });
    expect((await resendDecisionEmailsWith(b.d, 'c1', NOW)).ok).toBe(false);
    expect(b.send).not.toHaveBeenCalled();
    expect((await resendDecisionEmailsWith(deps().d, '', NOW)).ok).toBe(false);
  });

  it('refuses decisions that are not released (unset, or set in the future)', async () => {
    for (const at of [null, '2026-11-26T00:00:00Z', 'not a date']) {
      const { d, send } = deps({ currentCycle: async () => ({ id: 'c1', decisions_released_at: at }) });
      expect(await resendDecisionEmailsWith(d, 'c1', NOW)).toEqual({ ok: false, message: "Decisions aren't released, so no emails went out." });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("turns the sender's own refusals into plain words", async () => {
    const a = deps({ send: async () => ({ ok: false, reason: 'not-admin' }) });
    expect(await resendDecisionEmailsWith(a.d, 'c1', NOW)).toEqual({ ok: false, message: 'Only a board member with admin rights can send decisions.' });
    const b = deps({ send: async () => ({ ok: false, reason: 'no-service-key' }) });
    expect(await resendDecisionEmailsWith(b.d, 'c1', NOW)).toEqual({ ok: true, emails: { state: 'not-configured' } });
  });
});
