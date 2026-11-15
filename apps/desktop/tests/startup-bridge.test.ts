import { expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('../src/lib/diagnostics', () => ({ diagnostic: vi.fn() }));
import { call } from '../src/lib/bridge';
it('decodes binary native startup state without losing history or unicode', async () => {
  const snapshot = { version: 1, sessions: [{ id: '中文-👩‍💻', messages: [{ text: '历史正文'.repeat(10000), extra: null }] }], plugins: [], hostEventCursor: 42 };
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  mocks.invoke.mockResolvedValueOnce(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  expect(await call('load_state')).toEqual(snapshot);
  expect(mocks.invoke).toHaveBeenCalledWith('load_state_fast', undefined);
});
it('propagates storage failures rather than replacing a failed state with defaults', async () => {
  mocks.invoke.mockRejectedValueOnce(Error('snapshot unavailable'));
  await expect(call('load_state')).rejects.toThrow('snapshot unavailable');
});
