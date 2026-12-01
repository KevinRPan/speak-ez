import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBase64FromDataUrl,
  normalizeMediaMimeType,
} from '../js/utils/media-encoding.js';
import { geminiInlineData } from '../functions/api/_gemini.js';

test('extractBase64FromDataUrl preserves real base64 payload when Chrome or Safari codecs contain commas', () => {
  const chromeDataUrl = 'data:video/webm;codecs=vp9,opus;base64,GkXfo59ChoEBQveBAULygQRC';
  assert.equal(extractBase64FromDataUrl(chromeDataUrl), 'GkXfo59ChoEBQveBAULygQRC');

  const safariDataUrl = 'data:video/mp4; codecs="avc1.42E01E, mp4a.40.2";base64,AAAAIGZ0eXBpc29t';
  assert.equal(extractBase64FromDataUrl(safariDataUrl), 'AAAAIGZ0eXBpc29t');

  const plainAudioUrl = 'data:audio/webm;base64,UklGRiQAAABXQVZF';
  assert.equal(extractBase64FromDataUrl(plainAudioUrl), 'UklGRiQAAABXQVZF');
});

test('normalizeMediaMimeType and geminiInlineData strip codec parameters cleanly', () => {
  assert.equal(normalizeMediaMimeType('video/webm;codecs=vp9,opus'), 'video/webm');
  assert.equal(normalizeMediaMimeType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'), 'video/mp4');
  assert.equal(normalizeMediaMimeType('audio/ogg;codecs=opus', 'audio/webm'), 'audio/ogg');
  assert.equal(normalizeMediaMimeType('', 'video/webm'), 'video/webm');

  assert.deepEqual(
    geminiInlineData(
      'video/webm;codecs=vp9,opus',
      'data:video/webm;codecs=vp9,opus;base64,GkXfo59ChoEB'
    ),
    { mime_type: 'video/webm', data: 'GkXfo59ChoEB' }
  );
});
