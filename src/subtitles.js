// Subtitle helpers: plugins return SRT (PPnix) or WebVTT tracks; the
// browser <track> element only accepts WebVTT, so SRT is converted.
export function srtToVtt(text){
  const body=String(text).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g,'$1.$2');
  return 'WEBVTT\n\n'+body.trim()+'\n';
}
export function isVtt(text){return /^\uFEFF?WEBVTT/.test(String(text));}
// Prefer Simplified Chinese, then Traditional, then the first track.
export function defaultSubtitleIndex(subtitles){
  if(!subtitles?.length)return -1;
  const byLanguage=language=>subtitles.findIndex(s=>s.language===language);
  for(const language of ['zh-Hans','zh-CN','zh','zh-Hant','zh-TW']){
    const index=byLanguage(language);
    if(index>=0)return index;
  }
  return 0;
}
