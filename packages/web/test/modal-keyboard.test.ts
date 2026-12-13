import { afterEach, expect, it, vi } from 'vitest';
import { hasActiveModal, lockPanelBackground, panelOwnsKey, restorePanelFocus } from '../src/lib/focus-trap';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const panel = { getClientRects: () => [{}], closest: () => null } as unknown as HTMLElement;
  const hidden = { getClientRects: () => [], closest: () => null };
  const root = { inert: false, contains: () => false };
  const doc = {
    body: { style: { overflow: 'auto' } },
    getElementById: () => root,
    querySelector: vi.fn<() => Element | null>(() => null),
    querySelectorAll: () => [panel, hidden],
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
  return { panel, root, doc };
}
const key = (extra: Partial<KeyboardEvent> = {}) => ({ key: 'Escape', ...extra }) as KeyboardEvent;

it('reserves Escape and Tab for the visible modal, without treating a cached hidden panel as active', () => {
  const { panel, doc } = fixture();
  expect(hasActiveModal()).toBe(true);
  expect(panelOwnsKey(key(), panel)).toBe(true);
  expect(panelOwnsKey(key({ key: 'Tab' }), panel)).toBe(true);
  doc.querySelector.mockReturnValueOnce({} as Element);
  expect(panelOwnsKey(key(), panel)).toBe(false);
  panel.closest = () => panel;
  expect(hasActiveModal()).toBe(false);
});

it('does not swallow composition keys, consumed Escape or a repeated Escape after closing the directory', () => {
  const { panel } = fixture();
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { repeat: true }]) {
    expect(panelOwnsKey(key(extra), panel)).toBe(false);
  }
  expect(panelOwnsKey(key({ key: 'Tab', isComposing: true }), panel)).toBe(false);
  expect(panelOwnsKey(key({ key: 'Tab', repeat: true }), panel)).toBe(true);
});

it('restores a live opener without scrolling and never focuses through a newer modal', () => {
  const { panel, doc } = fixture();
  const trigger = { isConnected: true, closest: () => null, focus: vi.fn() };
  const restore = () => restorePanelFocus(trigger as unknown as HTMLElement, panel);
  doc.querySelector.mockReturnValueOnce({ contains: () => false } as unknown as Element);
  restore();
  expect(trigger.focus).not.toHaveBeenCalled();
  restore();
  expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
  trigger.isConnected = false;
  restore();
  expect(trigger.focus).toHaveBeenCalledTimes(1);
});

it('locks the background until the last portal closes and preserves pre-existing state', () => {
  const { panel, root, doc } = fixture();
  const first = lockPanelBackground(panel);
  const second = lockPanelBackground(panel);
  expect(doc.body.style.overflow).toBe('hidden');
  first();
  expect(root.inert).toBe(true);
  second();
  expect(root.inert).toBe(false);
  expect(doc.body.style.overflow).toBe('auto');
  root.inert = true;
  lockPanelBackground(panel)();
  expect(root.inert).toBe(true);
});
