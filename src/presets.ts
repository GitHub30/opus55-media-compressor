/**
 * Upload limits per service (checked 2026-11-29 against official help pages; see `source`).
 * Undocumented "MB" is treated as 10^6 bytes (the safer interpretation).
 */
export const MB = 1_000_000;
export const MiB = 1_048_576;

export type ImgFmt = 'jpeg' | 'png' | 'gif' | 'webp' | 'avif' | 'bmp' | 'tiff' | 'heic' | 'svg';

export interface Preset {
  id: string;
  name: string;
  /** bytes */
  image: number;
  /** bytes */
  gif: number;
  /** bytes, 0 = video upload not supported */
  video: number;
  /** image formats the service accepts ('*' = anything) */
  formats: ImgFmt[] | '*';
  /** i18n key of an extra note */
  note?: string;
  recommended?: { width: number; height: number };
  source: string[];
  /** limit not officially documented */
  unverified?: boolean;
}

export const PRESETS: Preset[] = [
  {
    id: 'github', name: 'GitHub', image: 10 * MB, gif: 10 * MB, video: 10 * MB,
    formats: ['png', 'gif', 'jpeg', 'svg'], note: 'preset.note.githubFree',
    source: ['https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files'],
  },
  {
    id: 'github-paid', name: 'GitHub (paid plan)', image: 10 * MB, gif: 10 * MB, video: 100 * MB,
    formats: ['png', 'gif', 'jpeg', 'svg'], note: 'preset.note.githubPaid',
    source: ['https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files'],
  },
  {
    id: 'github-social', name: 'GitHub Social preview', image: 1 * MB - 1, gif: 1 * MB - 1, video: 0,
    formats: ['png', 'jpeg', 'gif'], note: 'preset.note.githubSocial', recommended: { width: 1280, height: 640 },
    source: ['https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview'],
  },
  {
    id: 'gitlab', name: 'GitLab', image: 100 * MiB, gif: 100 * MiB, video: 100 * MiB, formats: '*',
    source: ['https://docs.gitlab.com/user/gitlab_com/'],
  },
  {
    id: 'bitbucket', name: 'Bitbucket', image: 10 * MB, gif: 10 * MB, video: 10 * MB, formats: '*',
    unverified: true, note: 'preset.note.unverified',
    source: ['https://www.atlassian.com/blog/bitbucket/pr-attachments'],
  },
  {
    id: 'redmine', name: 'Redmine', image: 5120 * 1024, gif: 5120 * 1024, video: 5120 * 1024, formats: '*',
    note: 'preset.note.redmine',
    source: ['https://www.redmine.org/projects/redmine/wiki/RedmineSettings'],
  },
  {
    id: 'qiita', name: 'Qiita', image: 10 * MB, gif: 10 * MB, video: 0,
    formats: ['avif', 'bmp', 'gif', 'jpeg', 'png', 'tiff', 'webp'], note: 'preset.note.qiita',
    source: ['https://help.qiita.com/ja/articles/qiita-image-upload'],
  },
  {
    id: 'zenn', name: 'Zenn', image: 3 * MB, gif: 3 * MB, video: 0, formats: ['png', 'jpeg', 'gif', 'webp'], note: 'preset.note.zenn',
    source: ['https://zenn.dev/zenn/articles/deploy-github-images'],
  },
  {
    id: 'note', name: 'note', image: 20 * MB, gif: 20 * MB, video: 0, formats: ['jpeg', 'png', 'gif', 'heic'],
    note: 'preset.note.note',
    source: ['https://www.help-note.com/hc/ja/articles/360010421653'],
  },
  {
    id: 'hatena', name: 'はてなブログ', image: 10 * MB, gif: 10 * MB, video: 0,
    formats: ['jpeg', 'gif', 'png', 'bmp', 'webp', 'avif'],
    source: ['https://hatena.zendesk.com/hc/ja/articles/18070745415961'],
  },
  {
    id: 'ameba', name: 'アメーバブログ', image: 3 * MB, gif: 3 * MB, video: 0, formats: ['gif', 'jpeg', 'png'],
    note: 'preset.note.ameba',
    source: ['https://helps.ameba.jp/faq/blog/neweditor/post_115.html'],
  },
  {
    id: 'livedoor', name: 'ライブドアブログ', image: 5 * MB, gif: 5 * MB, video: 0, formats: ['jpeg', 'gif', 'png'],
    source: ['https://help.blogpark.jp/archives/52377059.html'],
  },
  {
    id: 'custom', name: 'Custom', image: 10 * MB, gif: 10 * MB, video: 100 * MB, formats: '*',
    source: [],
  },
];

export const presetById = (id: string) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

/** Picks an output image format the service accepts, preferring the source format. */
export function pickImageFormat(preset: Preset, src: string | null, alpha: boolean | null): 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' {
  const ok = (f: ImgFmt) => preset.formats === '*' || preset.formats.includes(f);
  const encodable = ['jpeg', 'png', 'webp', 'avif', 'gif'] as const;
  const s = (src ?? '') as ImgFmt;
  if ((encodable as readonly string[]).includes(s) && ok(s)) return s as (typeof encodable)[number];
  // source not accepted (e.g. WebP → GitHub) or not encodable (BMP/TIFF/HEIC/SVG):
  if (s === 'heic' || s === 'jpeg') return ok('jpeg') ? 'jpeg' : 'png';
  if (alpha === false && (s === 'webp' || s === 'avif') && ok('png')) return 'png';
  return ok('png') ? 'png' : 'jpeg';
}
