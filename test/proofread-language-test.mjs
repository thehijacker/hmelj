// Spell checking: a message in a language with no dictionary here (French,
// German…) must not be checked against the wrong one (server/proofread.js,
// SUPPORTED_MIN_RATIO). Before, the better of two wrong dictionaries won and
// nearly every word of a French mail came back underlined as an English typo.
//
//   node test/proofread-language-test.mjs
//
// Uses the real dictionaries (dictionary-en / dictionary-sl, both local).
import { check } from '../server/proofread.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };
const words = (t) => t.match(/\p{L}[\p{L}\p{M}'’-]*/gu);

const TEXTS = {
  french: "Bonjour Monsieur, je vous remercie pour votre message. Vous trouverez ci-joint le devis pour la réparation de votre ordinateur portable. N'hésitez pas à me contacter si vous avez des questions. Cordialement",
  frenchShortTech: 'Le NAS Synology est en panne, il faut remplacer le disque et vérifier la configuration du client avant lundi.',
  german: 'Hallo Herr Müller, vielen Dank für Ihre Nachricht. Anbei finden Sie das Angebot für die Reparatur Ihres Laptops.',
  english: 'Hello John, thanks for your message. Please find attached the quote for repairing your laptop. Let me know if you have any questions.',
  englishTypos: 'Helo Jonh, thnaks for your mesage about the Synology NAS and the UniFi gateway at MediaPc. Regards Thierry',
  englishNames: 'Hi Paolo, Marco and Giulia will join the Zoom call with Kestouf and MediaPc on Tuesday about the migration.',
  slovenian: 'Pozdravljeni, hvala za vaše sporočilo. V priponki vam pošiljam ponudbo za popravilo prenosnika. Če imate vprašanja, me pokličite.',
};

console.log('a language with no dictionary here is reported, not checked');
for (const k of ['french', 'frenchShortTech', 'german']) {
  const r = await check(words(TEXTS[k]), 'auto');
  ok(r.unsupported === true && r.language === null && Object.keys(r.bad).length === 0, `${k}: unsupported, nothing underlined`);
}

console.log('\nEnglish and Slovenian are still checked — names and typos included');
{
  const en = await check(words(TEXTS.english), 'auto');
  ok(!en.unsupported && en.language === 'en', 'english → en');
  const typos = await check(words(TEXTS.englishTypos), 'auto');
  ok(!typos.unsupported && typos.language === 'en', 'english with a typo in every third word → en');
  ok(['Helo', 'thnaks', 'mesage'].every((w) => w in typos.bad), '…and its typos are underlined');
  const names = await check(words(TEXTS.englishNames), 'auto');
  ok(!names.unsupported && names.language === 'en', 'english full of names → en');
  const sl = await check(words(TEXTS.slovenian), 'auto');
  ok(!sl.unsupported && sl.language === 'sl', 'slovenian → sl');
}

console.log('\na short sample is not enough to call a language unsupported');
{
  const r = await check(words('Merci, à demain'), 'auto');
  ok(!r.unsupported, 'three French words are not yet a verdict');
}

console.log('\nan unsupported verdict is only final on enough text');
{
  const OPENING = 'Živjo Thierry, Giulia, Paolo, Matteo, Kestouf, Yannick, jutri';
  const early = await check(words(OPENING), 'auto');
  ok(early.unsupported && !early.confident, 'an opening full of names looks foreign, but is not final');
  const later = await check(words(OPENING + ' imamo sestanek ob desetih, prosim potrdite udeležbo in pošljite dokumente.'), 'auto');
  ok(!later.unsupported && later.language === 'sl', '…and the rest of the message settles it as Slovenian');
  const long = await check(words(TEXTS.french), 'auto');
  ok(long.unsupported && long.confident, 'a whole French message is final');
}

console.log('\na language picked by hand is always checked');
{
  const r = await check(words(TEXTS.french), 'en');
  ok(!r.unsupported && r.language === 'en', 'french pinned to English is checked as English');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
