// Guessing a book's language from its words: the most common short words of each language.

const COMMON = {
  en: 'the and of to a in that is was he it for with as his on be at by had not but from they you this which or her she were are an have all their one we there been',
  es: 'de la que el en y a los se del las un por con no una su para es al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos',
  fr: 'de la le et les des en un du une que est pour qui dans par plus pas au sur ne se ce il sont elle avec son sa mais nous vous je était été ses aux cette',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum war',
  it: 'di e il la che in a per un è non una del le si da con i al della lo sono come ma più anche nel gli se ha alla questo ci era aveva',
  pt: 'de a o que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito há nos já está eu também',
  nl: 'de en van het een in is dat op te zijn met voor niet aan er die als bij ook maar om dan door hij zo naar uit nog wel wat haar was heeft werd we',
};
const SETS = Object.fromEntries(Object.entries(COMMON).map(([k, v]) => [k, new Set(v.split(' '))]));

/** 'en', 'es', 'fr', 'de', 'it', 'pt' or 'nl' — or null when there's too little text to tell. */
export function detectLanguage(text) {
  const words = (text || '').toLowerCase().match(/\p{L}+/gu) || [];
  if (words.length < 30) return null;
  const sample = words.slice(0, 3000);
  const score = {};
  for (const [lang, set] of Object.entries(SETS)) {
    let n = 0;
    for (const w of sample) if (set.has(w)) n++;
    score[lang] = n / sample.length;
  }
  const best = Object.entries(score).sort((a, b) => b[1] - a[1]);
  // Clearly ahead of the next, and common words make up a fair share of the text.
  if (best[0][1] < 0.12 || best[0][1] < best[1][1] * 1.3) return null;
  return best[0][0];
}
