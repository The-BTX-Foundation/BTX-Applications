import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in for @supabase/ssr: records the options the shared browser client is made with. Nothing talks to Supabase.
const createBrowserClient = vi.fn((..._args: unknown[]) => ({ auth: {} }));
vi.mock('@supabase/ssr', () => ({ createBrowserClient: (...args: unknown[]) => createBrowserClient(...args) }));

beforeEach(() => {
  vi.resetModules();
  createBrowserClient.mockClear();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('NEXT_PUBLIC_BTX_FORCE_MOCK', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the shared browser client (B2)', () => {
  it('never reads a sign-in from the address, so a stray ?code= cannot wipe the stored verifier', async () => {
    const { getBrowserClient } = await import('@btx/data');
    getBrowserClient();
    expect(createBrowserClient).toHaveBeenCalledTimes(1);
    const options = createBrowserClient.mock.calls[0][2] as { auth?: { detectSessionInUrl?: boolean } } | undefined;
    expect(options?.auth?.detectSessionInUrl).toBe(false);
  });

  it('is made once and shared', async () => {
    const { getBrowserClient } = await import('@btx/data');
    expect(getBrowserClient()).toBe(getBrowserClient());
    expect(createBrowserClient).toHaveBeenCalledTimes(1);
  });
});
