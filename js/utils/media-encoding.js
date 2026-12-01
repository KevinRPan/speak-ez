/**
 * Media Data-URL & MIME helpers for Gemini multimodal review requests.
 *
 * Browser MediaRecorder MIME strings for video+audio contain commas inside the
 * codec parameter list (e.g. `data:video/webm;codecs=vp9,opus;base64,GkXf...` or
 * `data:video/mp4; codecs="avc1.42E01E, mp4a.40.2";base64,AAAA...`).
 * Splitting on `,` truncates the payload to `"opus;base64"` and breaks decoding.
 */

export function extractBase64FromDataUrl(dataUrl) {
  const raw = String(dataUrl ?? '');
  const marker = ';base64,';
  const markerIdx = raw.indexOf(marker);
  if (markerIdx !== -1) {
    return raw.slice(markerIdx + marker.length);
  }
  const commaIdx = raw.indexOf(',');
  return commaIdx !== -1 ? raw.slice(commaIdx + 1) : raw;
}

export function normalizeMediaMimeType(mimeType, fallback = 'video/webm') {
  const base = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  return base || fallback;
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(extractBase64FromDataUrl(reader.result));
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
