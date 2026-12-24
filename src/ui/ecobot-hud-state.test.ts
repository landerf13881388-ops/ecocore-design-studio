import test from 'node:test';
import assert from 'node:assert/strict';
import type { EcoBotMessage } from '../engine/agent/types';
import {
  buildAssistantPreviewSignature,
  compactPreviewText,
  computePeekingPreviewBanner,
  resolveDraftChangeHudMode,
  resolvePeekingClickTransition,
  resolveTopBarEcoBotTransition,
} from './ecobot-hud-state';

function makeMsg(overrides: Partial<EcoBotMessage>): EcoBotMessage {
  return {
    id: 'msg-1',
    turnId: 'turn-1',
    role: 'assistant',
    text: 'Timer UI created and wired.',
    createdAt: 1000,
    streaming: false,
    ...overrides,
  };
}

test('HUD mode transitions: typing in composer auto-expands frosted glass panel', () => {
  assert.equal(resolveDraftChangeHudMode('composer', '   '), 'composer');
  assert.equal(resolveDraftChangeHudMode('composer', 'Build a timer'), 'expanded');
  assert.equal(resolveDraftChangeHudMode('expanded', ''), 'expanded');
  assert.equal(resolveDraftChangeHudMode('peeking', 'Hi'), 'peeking');
});

test('TopBar and Peeking click transitions behave predictably', () => {
  assert.equal(resolveTopBarEcoBotTransition('expanded', true), 'peeking');
  assert.equal(resolveTopBarEcoBotTransition('composer', false), 'expanded');
  assert.equal(resolveTopBarEcoBotTransition('peeking', false), 'composer');
  assert.equal(resolveTopBarEcoBotTransition('peeking', true), 'expanded');

  assert.equal(resolvePeekingClickTransition(false), 'composer');
  assert.equal(resolvePeekingClickTransition(true), 'expanded');
});

test('Peeking reply preview banner appears for unread replies and hides when seen or dismissed', () => {
  const reply = makeMsg({ id: 'a1', text: 'ساعت و تایمر هوشمند با طراحی مدرن آماده شد!' });
  const sig = buildAssistantPreviewSignature(reply);

  // Visible when peeking and unseen
  const visible = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: false,
    statusText: 'Ready',
    messages: [reply],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(visible.visible, true);
  assert.equal(visible.isRunning, false);
  assert.equal(visible.text, 'ساعت و تایمر هوشمند با طراحی مدرن آماده شد!');

  // Hidden when expanded
  const hiddenExpanded = computePeekingPreviewBanner({
    hudMode: 'expanded',
    isRunning: false,
    statusText: 'Ready',
    messages: [reply],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(hiddenExpanded.visible, false);

  // Hidden once seen
  const hiddenSeen = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: false,
    statusText: 'Ready',
    messages: [reply],
    lastSeenSignature: sig,
    dismissedSignature: '',
  });
  assert.equal(hiddenSeen.visible, false);

  // Hidden once dismissed
  const hiddenDismissed = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: false,
    statusText: 'Ready',
    messages: [reply],
    lastSeenSignature: '',
    dismissedSignature: sig,
  });
  assert.equal(hiddenDismissed.visible, false);
});

test('Peeking preview banner shows live status while EcoBot is running in the background', () => {
  const streamingMsg = makeMsg({ id: 'a2', text: '', streaming: true });
  const live = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: true,
    statusText: 'Creating Auto Layout cards…',
    messages: [streamingMsg],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(live.visible, true);
  assert.equal(live.isRunning, true);
  assert.equal(live.text, 'Creating Auto Layout cards…');

  const withActiveTool = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: true,
    statusText: 'Connecting to LM Studio…',
    messages: [streamingMsg],
    activeTurnId: 'turn-1',
    activities: [
      { turnId: 'turn-1', label: 'Inspecting layer tree…', status: 'success' },
      { turnId: 'turn-1', label: 'Wiring EcoFlow timer nodes…', status: 'running' },
    ],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(withActiveTool.visible, true);
  assert.equal(withActiveTool.text, 'Wiring EcoFlow timer nodes…');

  // While planning/connecting between steps, stale earlier assistant text must NOT override live statusText
  const planningWithPriorText = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: true,
    statusText: 'Updated canvas (3 edits) · planning next…',
    messages: [makeMsg({ id: 'a3', text: 'Let me inspect the canvas first.', streaming: true })],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(planningWithPriorText.visible, true);
  assert.equal(planningWithPriorText.text, 'Updated canvas (3 edits) · planning next…');

  // Once actively writing reply, show the streamed assistant reply preview
  const writingReply = computePeekingPreviewBanner({
    hudMode: 'peeking',
    isRunning: true,
    statusText: 'Writing reply…',
    messages: [makeMsg({ id: 'a3', text: 'Hero section and navbar are ready!', streaming: true })],
    lastSeenSignature: '',
    dismissedSignature: '',
  });
  assert.equal(writingReply.visible, true);
  assert.equal(writingReply.text, 'Hero section and navbar are ready!');
});

test('compactPreviewText collapses multiline text cleanly, strips Markdown, and truncates with ellipsis', () => {
  assert.equal(compactPreviewText('Line one\n\n  Line two\tthree'), 'Line one Line two three');
  assert.equal(
    compactPreviewText('لندینگ پیج شما اکنون کاملاً **تعاملی و پویا** شد! به *"Redirecting..."* تغییر کرد.'),
    'لندینگ پیج شما اکنون کاملاً تعاملی و پویا شد! به "Redirecting..." تغییر کرد.',
  );
  const longText = 'a'.repeat(160);
  const compacted = compactPreviewText(longText, 20);
  assert.equal(compacted.length, 20);
  assert.ok(compacted.endsWith('…'));
});

test('EcoBotMarkdown parser handles mixed Persian/English bold, italic quotes, ordered lists, code, and blocks unsafe links', async () => {
  const { parseMarkdownBlocks, parseMarkdownInline } = await import('./EcoBotMarkdown');

  const sample = [
    'لندینگ پیج شما اکنون کاملاً **تعاملی و پویا** شد! 🚀',
    '',
    'در تب **EcoFlow** منطق تعاملی زیر پیاده‌سازی و تست شد:',
    '1. **کلیک روی دکمه Start Free Trial**: بلافاصله متن دکمه به *"Redirecting..."* تغییر می‌کند.',
    '2. **کلیک روی دکمه Watch Demo**: متن دکمه دمو به *"Loading Demo..."* تغییر می‌کند.',
    '',
    'شما می‌توانید با باز کردن حالت **Present** این پویایی را مشاهده کنید!',
  ].join('\n');

  const blocks = parseMarkdownBlocks(sample);
  assert.equal(blocks[0]?.type, 'paragraph');
  assert.equal(blocks[1]?.type, 'paragraph');
  assert.equal(blocks[2]?.type, 'ol');
  if (blocks[2]?.type === 'ol') {
    assert.equal(blocks[2].items.length, 2);
    assert.equal(blocks[2].items[0]?.index, '1');
    const inline = parseMarkdownInline(blocks[2].items[0]?.text ?? '');
    assert.ok(inline.some((t) => t.type === 'bold'));
    assert.ok(inline.some((t) => t.type === 'italic'));
  }
  assert.equal(blocks[3]?.type, 'paragraph');

  // Unsafe javascript: links must NOT become clickable link tokens
  const xssTokens = parseMarkdownInline('[click](javascript:alert(1)) and `safeCode`');
  assert.ok(!xssTokens.some((t) => t.type === 'link'));
  assert.ok(xssTokens.some((t) => t.type === 'code' && t.value === 'safeCode'));
});
