import { readFileSync } from 'node:fs';
import { VIDEO_REVIEW } from '../data/insales';

export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

const seconds = (stamp: string) => stamp.split(':').reduce((s, x) => s * 60 + Number(x), 0);

// Текст отзыва берётся из файла субтитров — правится в одном месте. Абзацы — по темам ролика.
export function reviewTranscript() {
  const cues = readFileSync(`public/${VIDEO_REVIEW.captions}`, 'utf8')
    .split(/\r?\n\r?\n/)
    .flatMap((block) => {
      const lines = block.split(/\r?\n/).filter(Boolean);
      const at = lines.findIndex((l) => l.includes('-->'));
      return at < 0 ? [] : [{ from: seconds(lines[at].split(' ')[0]), text: lines.slice(at + 1).join(' ') }];
    });
  return VIDEO_REVIEW.chapters.map((c, i, all) => {
    const next = all[i + 1]?.t ?? Infinity;
    const text = cues.filter((q) => q.from >= c.t - 0.2 && q.from < next - 0.2).map((q) => q.text).join(' ');
    return { label: c.label, text: text.charAt(0).toUpperCase() + text.slice(1) };
  });
}
