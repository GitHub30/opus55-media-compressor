import type jaDict from './ja';

export type Dict = typeof jaDict;
export type Key = keyof Dict;

export interface LangInfo {
  code: Lang;
  /** BCP 47 tag used in <html lang> / hreflang */
  tag: string;
  /** og:locale */
  locale: string;
  /** native name for the language menu */
  native: string;
  /** URL path segment ('' = root) */
  path: string;
}

export type Lang = 'ja' | 'en' | 'zh' | 'ko' | 'vi';

export const LANGS: LangInfo[] = [
  { code: 'ja', tag: 'ja', locale: 'ja_JP', native: '日本語', path: '' },
  { code: 'en', tag: 'en', locale: 'en_US', native: 'English', path: 'en/' },
  { code: 'zh', tag: 'zh-Hans', locale: 'zh_CN', native: '简体中文', path: 'zh/' },
  { code: 'ko', tag: 'ko', locale: 'ko_KR', native: '한국어', path: 'ko/' },
  { code: 'vi', tag: 'vi', locale: 'vi_VN', native: 'Tiếng Việt', path: 'vi/' },
];

export const DEFAULT_LANG: Lang = 'ja';

export const langInfo = (l: Lang) => LANGS.find((x) => x.code === l)!;

export function format(s: string, params?: Record<string, string | number>): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (params[k] !== undefined ? String(params[k]) : `{${k}}`));
}

export function matchLang(tags: readonly string[]): Lang | null {
  for (const raw of tags) {
    const t = raw.toLowerCase();
    if (t.startsWith('zh')) return 'zh';
    const base = t.split('-')[0] as Lang;
    if (LANGS.some((l) => l.code === base)) return base;
  }
  return null;
}
