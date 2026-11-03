export const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
export const fmtDate = (t?: number) => (t ? new Date(t).toLocaleString() : '');

export const LANGUAGES: [string, string][] = [
  ['auto', 'Auto-detect'], ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'],
  ['pt', 'Portuguese'], ['it', 'Italian'], ['nl', 'Dutch'], ['sv', 'Swedish'], ['no', 'Norwegian'], ['da', 'Danish'],
  ['fi', 'Finnish'], ['pl', 'Polish'], ['cs', 'Czech'], ['sk', 'Slovak'], ['sl', 'Slovenian'], ['hr', 'Croatian'],
  ['sr', 'Serbian'], ['bs', 'Bosnian'], ['bg', 'Bulgarian'], ['ro', 'Romanian'], ['hu', 'Hungarian'], ['el', 'Greek'],
  ['tr', 'Turkish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['be', 'Belarusian'], ['lt', 'Lithuanian'], ['lv', 'Latvian'],
  ['et', 'Estonian'], ['ar', 'Arabic'], ['he', 'Hebrew'], ['fa', 'Persian'], ['ur', 'Urdu'], ['bn', 'Bengali'],
  ['ta', 'Tamil'], ['te', 'Telugu'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['kn', 'Kannada'], ['ml', 'Malayalam'],
  ['pa', 'Punjabi'], ['ne', 'Nepali'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'],
  ['th', 'Thai'], ['id', 'Indonesian'], ['ms', 'Malay'], ['tl', 'Tagalog'], ['sw', 'Swahili'], ['af', 'Afrikaans'],
  ['ca', 'Catalan'], ['gl', 'Galician'], ['is', 'Icelandic'], ['mk', 'Macedonian'], ['cy', 'Welsh'],
];
export const langName = (code: string) => LANGUAGES.find(([c]) => c === code)?.[1] ?? code;
