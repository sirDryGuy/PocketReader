// Natural voices (Piper), downloaded once from Hugging Face and kept on the phone.
const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';

function v(key, label, size) {
  const [lang, name, quality] = key.split('-');
  const path = encodeURI(`${lang.split('_')[0]}/${lang}/${name}/${quality}/${key}.onnx`);
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  return { id: key, label, size, lang: lang.split('_')[0], modelUrl: HF + path, configUrl: HF + path + '.json', sampleUrl: HF + dir + 'samples/speaker_0.mp3' };
}

export const LANGUAGES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch',
};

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
  v('es_ES-davefx-medium', 'Dave (Spain, male)', 63),
  v('es_MX-ald-medium', 'Ald (Mexico, male)', 63),
  v('es_AR-daniela-high', 'Daniela (Argentina, female, bigger)', 114),
  v('fr_FR-siwis-medium', 'Siwis (France, female)', 63),
  v('fr_FR-tom-medium', 'Tom (France, male)', 64),
  v('de_DE-thorsten-medium', 'Thorsten (Germany, male)', 63),
  v('de_DE-kerstin-medium', 'Kerstin (Germany, female)', 63),
  v('it_IT-paola-medium', 'Paola (Italy, female)', 63),
  v('it_IT-riccardo-x_low', 'Riccardo (Italy, male, smaller)', 28),
  v('pt_BR-faber-medium', 'Faber (Brazil, male)', 63),
  v('pt_PT-tugão-medium', 'Tugão (Portugal, male)', 63),
  v('nl_NL-ronnie-medium', 'Ronnie (Netherlands, male)', 63),
  v('nl_BE-nathalie-medium', 'Nathalie (Belgium, female)', 63),
];

/**
 * One voice with 904 speakers in it (LibriTTS-R), for giving each character their own voice. It's
 * one download and one engine, however many characters there are.
 */
export const CAST_VOICE = { ...v('en_US-libritts_r-medium', 'Character voices (US, many speakers)', 79), speakers: 904 };

/** Voices in a language ('en', 'fr', …). */
export const voicesIn = (lang) => BUILT_IN_VOICES.filter((x) => x.lang === (lang || 'en'));
export const sameLanguage = (a, b) => (a?.lang || 'en') === (b?.lang || 'en');

export const DEFAULT_VOICE = 'en_US-lessac-medium';
export const SYSTEM_VOICE = 'system';

export function voiceById(id) {
  return BUILT_IN_VOICES.find((x) => x.id === id) || (id === CAST_VOICE.id ? CAST_VOICE : null);
}

/** Voices already downloaded (in the voice cache). */
export async function downloadedVoiceIds() {
  try {
    const cache = await caches.open('pocketreader-voices-v1');
    const keys = (await cache.keys()).map((r) => r.url);
    return [...BUILT_IN_VOICES, CAST_VOICE].filter((x) => keys.includes(x.modelUrl)).map((x) => x.id);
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
