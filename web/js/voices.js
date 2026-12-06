// Natural voices (Piper), downloaded once from Hugging Face and kept on the phone.
const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';

function v(key, label, size) {
  const [lang, name, quality] = key.split('-');
  const path = `${lang.split('_')[0]}/${lang}/${name}/${quality}/${key}.onnx`;
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  return { id: key, label, size, modelUrl: HF + path, configUrl: HF + path + '.json', sampleUrl: HF + dir + 'samples/speaker_0.mp3' };
}

// Sizes are approximate (MB) and only shown to help choose.
export const BUILT_IN_VOICES = [
  v('en_US-lessac-medium', 'Lessac (US, female)', 63),
  v('en_US-hfc_female-medium', 'Heather (US, female)', 63),
  v('en_US-amy-medium', 'Amy (US, female)', 63),
  v('en_US-ryan-medium', 'Ryan (US, male)', 63),
  v('en_US-hfc_male-medium', 'Hank (US, male)', 63),
  v('en_US-joe-medium', 'Joe (US, male)', 63),
  v('en_GB-alba-medium', 'Alba (UK, female)', 63),
  v('en_GB-jenny_dioco-medium', 'Jenny (UK, female)', 63),
  v('en_GB-northern_english_male-medium', 'Northern English (UK, male)', 63),
  v('en_US-lessac-high', 'Lessac HQ (US, female, bigger)', 109),
  v('en_US-ryan-high', 'Ryan HQ (US, male, bigger)', 116),
];

export const DEFAULT_VOICE = 'en_US-lessac-medium';
export const SYSTEM_VOICE = 'system';

export function voiceById(id) {
  return BUILT_IN_VOICES.find((x) => x.id === id) || null;
}

/** Voices already downloaded (in the voice cache). */
export async function downloadedVoiceIds() {
  try {
    const cache = await caches.open('pocketreader-voices-v1');
    const keys = (await cache.keys()).map((r) => r.url);
    return BUILT_IN_VOICES.filter((x) => keys.includes(x.modelUrl)).map((x) => x.id);
  } catch {
    return [];
  }
}

export async function removeVoice(id) {
  const voice = voiceById(id);
  if (!voice) return;
  try {
    const cache = await caches.open('pocketreader-voices-v1');
    await cache.delete(voice.modelUrl);
    await cache.delete(voice.configUrl);
  } catch {}
}
