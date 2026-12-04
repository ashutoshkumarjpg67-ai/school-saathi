// tests/phase8/v201-cloud-voice.test.mjs — Universal Cloud Mic fallback (v201)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v201: ai-transcribe Edge Function enforces auth, size cap, and Gemini audio inlineData', () => {
  const fnPath = path.join(ROOT, 'supabase', 'functions', 'ai-transcribe', 'index.ts');
  assert.ok(fs.existsSync(fnPath), 'supabase/functions/ai-transcribe/index.ts must exist');
  const fnSrc = fs.readFileSync(fnPath, 'utf8');

  assert.ok(fnSrc.includes('resolveAuthContext(req)'), 'ai-transcribe must authenticate callers via resolveAuthContext');
  assert.ok(fnSrc.includes('MAX_AUDIO_B64_LEN'), 'ai-transcribe must enforce an audio payload size cap');
  assert.ok(fnSrc.includes('inlineData: { mimeType, data: audioBase64 }'), 'ai-transcribe must pass audio inlineData to Gemini');
  assert.ok(fnSrc.includes("Deno.env.get('GEMINI_API_KEY')"), 'ai-transcribe must read GEMINI_API_KEY server-side only');
});

test('v201: ai-center.js has universal Cloud Mic fallback on Web Speech network error with 0 inline styles', () => {
  const uiPath = path.join(ROOT, 'js', 'modules', 'ai-center.js');
  const uiSrc = fs.readFileSync(uiPath, 'utf8');

  assert.ok(uiSrc.includes('function aiStartCloudVoice('), 'ai-center.js must define aiStartCloudVoice');
  assert.ok(uiSrc.includes('function aiCancelVoice('), 'ai-center.js must define aiCancelVoice');
  assert.ok(uiSrc.includes('/functions/v1/ai-transcribe'), 'ai-center.js must POST recorded audio to ai-transcribe');
  assert.ok(uiSrc.includes("code === 'network' || code === 'service-not-allowed'"), 'ai-center.js must auto-fallback on Web Speech network error');
  assert.ok(uiSrc.includes('aiState.useCloudVoice = true'), 'ai-center.js must remember Cloud Mic preference for the session');
  assert.equal((uiSrc.match(/style="/g) || []).length, 0, 'ai-center.js must maintain 0 inline style attributes');
});
