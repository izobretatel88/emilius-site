// Сборка видеоотзыва из записи созвона: кадрирование окна собеседника, чистка плашек
// Телемоста, сокращение пауз, звук, карточки с вопросом, субтитры и обложка.
//
//   node scripts/review-video.mjs "<путь к записи.mp4>" [why work better] [--draft]
//
// why    — ролик на лендинге InSales, пишется в public/video/review-wizzu.*
// work, better — дополнительные фрагменты, пишутся в work/video-review/ (не в git):
//          публиковать только после согласия клиента и решения владельца.
// Нужны ffmpeg и Google Chrome. Саму запись созвона в репозиторий не кладём.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const draft = args.includes('--draft');
const [source, ...picked] = args.filter((a) => a !== '--draft');
if (!source) { console.error('Укажите путь к записи созвона'); process.exit(1); }

const FPS = 30;
const OUT_W = 1280, OUT_H = 720;
// Окно собеседника в записи 768×480 и кадр 16:9 внутри него (без плашки с именем внизу)
const PANEL = 'crop=426:240:171:141';
const FRAME = 'crop=394:222:16:2';
// Картинка: убрать зерно сжатия, увеличить в два шага с мягкой резкостью, снять красноту
const LOOK = [
  'nlmeans=s=1.4:p=5:r=9',
  `scale=${OUT_W * 8 / 13 & ~1}:${OUT_H * 8 / 13 & ~1}:flags=lanczos`,
  'unsharp=5:5:0.55:5:5:0',
  `scale=${OUT_W}:${OUT_H}:flags=lanczos`,
  'cas=0.45',
  'eq=contrast=1.05:brightness=0.022:saturation=0.93:gamma=1.07',
  'colorbalance=rm=-0.05:bm=0.025:rh=-0.02:bh=0.015',
  'setsar=1',
].join(',');
// Звук: гул и щелчки перегруза убрать, шум чуть приглушить, голос выровнять
const VOICE = 'pan=mono|c0=0.5*c0+0.5*c1,highpass=f=80,adeclip,afftdn=nr=8:nf=-50,acompressor=threshold=-20dB:ratio=2.5:attack=8:release=180:makeup=1.5';
const LOUD = { I: -16, TP: -1.5, LRA: 9 };
// Шумоподавление afftdn задерживает звук на 25 мс — сдвигаем обратно, чтобы не расходился с губами
const VOICE_DELAY = 0.025;

// Все времена — секунды в записи созвона.
const CLIPS = {
  why: {
    out: 'public/video/review-wizzu',
    from: 286.50, to: 357.62,
    // Вырезанная середина длинных пауз (границы тишины проверены silencedetect)
    cuts: [[289.95, 290.28], [296.50, 297.75], [299.00, 299.56], [304.02, 304.55], [312.22, 312.66],
      [319.15, 319.68], [327.30, 327.82], [330.35, 330.85], [334.02, 334.46], [337.56, 338.00],
      [342.20, 342.90], [346.70, 347.15], [349.55, 349.85], [352.95, 353.33]],
    // Плашки Телемоста поверх картинки: чем закрыть (кадр без плашки) и когда
    patches: [
      { x: 142, y: 0, w: 142, h: 44, clean: 304.4, on: [304.9, 309.6] },
    ],
    // Окно звонка дёрнулось: эти кадры заменяются предыдущим
    drop: [[321.28, 321.38], [321.45, 321.55]],
    question: 'Как вы узнали о нас и почему выбрали?',
    endCard: true,
    poster: 356.3,
    cues: [
      [286.60, 292.00, 'Я узнал о вас в самом inSales,'],
      [292.05, 296.35, 'на странице партнёров, или как это называется, раздел.'],
      [297.90, 303.90, 'Как я выбрал вас — честно говоря, конкретно причины не помню.'],
      [304.70, 312.15, 'Но по моим ощущениям это была не только цена,'],
      [312.80, 315.15, 'это была именно отзывчивость.'],
      [315.75, 321.30, 'То, как вы откликнулись на мой запрос с предложением,'],
      [321.35, 326.30, 'контрпредложением, каким-то решением моей задачи.'],
      [326.50, 330.35, 'Это был самый важный фактор для меня.'],
      [331.00, 335.45, 'Были те, которые предлагали более низкую цену,'],
      [335.60, 342.05, 'но возникло понимание, что это будет сделано для галочки.'],
      [343.10, 346.70, 'Было согласие со всеми хотелками, которые я хочу,'],
      [347.15, 349.55, 'не было никаких там контрпредложений.'],
      [350.00, 352.75, 'Какой-то такой баланс нашёл —'],
      [353.45, 357.55, 'и начали работать.'],
    ],
  },
  work: {
    out: 'work/video-review/review-wizzu-work',
    from: 396.15, to: 436.75,
    cuts: [[398.08, 398.48], [401.48, 401.72], [405.80, 406.05], [414.30, 414.54], [422.00, 422.36],
      [427.62, 427.98], [428.84, 429.50], [432.32, 432.68]],
    patches: [], drop: [],
    question: 'Что больше всего понравилось в работе?',
    endCard: true,
    poster: 436.3,
    cues: [
      [396.20, 398.05, 'Если возникает какой-то вопрос,'],
      [398.55, 401.35, 'с вашей стороны было стремление как-то его решить.'],
      [401.80, 405.65, 'Даже несмотря на то, что порой с моей стороны'],
      [406.20, 408.90, 'может, были, а может, и не были фантастические вещи'],
      [408.95, 411.25, 'или какие-то неординарные запросы.'],
      [411.35, 418.40, 'Не было никогда такого, что «нет, это невозможно»,'],
      [418.45, 420.30, '«нет, мы это не будем брать в работу».'],
      [420.35, 424.60, 'Это принималось, как-то адаптировалось,'],
      [424.65, 427.50, 'если невозможно ровно в том ключе, в котором я хочу.'],
      [428.10, 435.40, 'Или же с таким воодушевлением принималась задача —'],
      [435.50, 436.70, 'и это реализовывалось.'],
    ],
  },
  better: {
    out: 'work/video-review/review-wizzu-better',
    from: 457.58, to: 496.25,
    cuts: [[462.74, 463.25], [469.00, 469.35], [474.98, 475.20], [486.84, 487.40], [490.74, 491.45]],
    patches: [], drop: [],
    question: 'Что мы могли бы сделать лучше?',
    endCard: true,
    poster: 495.9,
    cues: [
      [457.70, 462.65, 'Честно, я, конечно, могу пытаться высосать что-то из пальца.'],
      [463.40, 468.85, 'Может быть, мне ещё повезло, что я работал с Артёмом и с Романом.'],
      [469.50, 474.07, 'Они были непосредственно два участника всего этого процесса.'],
      [474.12, 480.05, 'Не знаю, кто у вас другие ребята в команде, — может, было бы сложнее.'],
      [480.55, 482.45, 'Мы с ними быстро нашли общий язык.'],
      [483.25, 486.70, 'Они, как профессионалы своего дела, ответственные ребята,'],
      [487.55, 492.30, 'не создали для меня никаких особых причин,'],
      [492.34, 496.20, 'чтобы были претензии или я мог что-то порекомендовать.'],
    ],
  },
};

const tmp = mkdtempSync(join(tmpdir(), 'review-video-'));
const snap = (t) => Math.round(t * FPS) / FPS;
const f3 = (t) => t.toFixed(3);

function ff(list, label) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...list], { encoding: 'utf8', maxBuffer: 1 << 27 });
  if (r.status !== 0) { console.error(r.stderr.slice(-3000)); throw new Error(`ffmpeg: ${label}`); }
  return r.stderr;
}

// Карточки рисуются в браузере тем же шрифтом и цветами, что и сайт. Кегль крупный: на телефоне
// кадр шириной около 300 px, мелкий текст там не читается.
const font = (w) => `@font-face{font-family:Glober;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(join(root, `src/styles/fonts/glober-${w}.woff2`)).toString('base64')}) format('woff2')}`;
const token = (name) => {
  const m = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8').match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`нет токена --${name}`);
  return m[1].trim();
};
function cardHtml(eyebrow, text, small) {
  return `<!doctype html><meta charset="utf-8"><style>${font(600)}${font(700)}${font(800)}
  html,body{margin:0;width:${OUT_W}px;height:${OUT_H}px;background:transparent;font-family:Glober}
  .c{position:absolute;top:32px;right:32px;width:${small ? 'auto' : '490px'};padding:24px 30px 26px;border-radius:${token('radius-card')};background:${token('card')};box-shadow:${token('shadow-pop')}}
  .e{font-weight:800;font-size:24px;letter-spacing:.08em;text-transform:uppercase;color:${token('teal-text')};margin-bottom:10px}
  .t{font-weight:700;font-size:${small ? '48px' : '44px'};line-height:1.2;color:${token('ink')};text-wrap:balance}
  </style><div class="c"><div class="e">${eyebrow}</div><div class="t">${text}</div></div>`;
}

const browser = await chromium.launch({ channel: 'chrome' });
async function card(name, html) {
  const page = await browser.newPage({ viewport: { width: OUT_W, height: OUT_H } });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  const path = join(tmp, `${name}.png`);
  await page.screenshot({ path, omitBackground: true });
  await page.close();
  return path;
}

function timeline(clip) {
  const segs = [];
  let at = clip.from;
  for (const [a, b] of clip.cuts) { segs.push([snap(at), snap(a)]); at = b; }
  segs.push([snap(at), snap(clip.to)]);
  const total = segs.reduce((s, [a, b]) => s + b - a, 0);
  // время записи → время готового ролика; точка внутри выреза прижимается к стыку
  const map = (t) => {
    let acc = 0;
    for (const [a, b] of segs) {
      if (t < a) return acc;
      if (t <= b) return acc + t - a;
      acc += b - a;
    }
    return acc;
  };
  return { segs, total, map };
}

const stamp = (t) => `00:${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(3).padStart(6, '0')}`;

for (const name of picked.length ? picked : ['why']) {
  const clip = CLIPS[name];
  if (!clip) throw new Error(`нет фрагмента ${name}`);
  const out = join(root, clip.out);
  mkdirSync(dirname(out), { recursive: true });
  const { segs, total, map } = timeline(clip);
  const base = clip.from - 0.5;
  const rel = (t) => f3(t - base);

  // 1. Заплатки с мягким краем из кадров без плашек
  const patches = clip.patches.map((p, i) => {
    const path = join(tmp, `${name}-patch${i}.png`);
    const feather = 4;
    const ramp = [`min(1,(${p.w}-1-X)/${feather})`, `min(1,(${p.h}-1-Y)/${feather})`];
    if (p.x > 0) ramp.push(`min(1,X/${feather})`);
    ff(['-ss', String(p.clean), '-i', source, '-frames:v', '1', '-vf',
      `${PANEL},crop=${p.w}:${p.h}:${p.x}:${p.y},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*${ramp.join('*')}'`, path], 'patch');
    return { ...p, path };
  });

  // 2. Карточки
  const qCard = await card(`${name}-q`, cardHtml('Вопрос клиенту', clip.question, false));
  const eCard = clip.endCard ? await card(`${name}-e`, cardHtml('Ислам, Wizzu', 'wizzu.ru', true)) : null;

  // 3. Монтаж
  const TAIL = 1.4;
  const dur = total + TAIL;
  const Q_LEN = 4.6;
  const inputs = ['-ss', f3(base), '-t', f3(clip.to - base + 0.5), '-i', source];
  patches.forEach((p) => inputs.push('-i', p.path));
  const qi = 1 + patches.length;
  inputs.push('-loop', '1', '-framerate', String(FPS), '-t', f3(Q_LEN), '-i', qCard);
  if (eCard) inputs.push('-loop', '1', '-framerate', String(FPS), '-t', f3(dur), '-i', eCard);

  const g = [];
  let v = 'p0';
  g.push(`[0:v]${PANEL}[${v}]`);
  patches.forEach((p, i) => {
    g.push(`[${v}][${i + 1}:v]overlay=${p.x}:${p.y}:enable='between(t,${rel(p.on[0])},${rel(p.on[1])})'[p${i + 1}]`);
    v = `p${i + 1}`;
  });
  const drop = clip.drop.map(([a, b]) => `between(t,${rel(a)},${rel(b)})`).join('+');
  const n = segs.length;
  g.push(`[${v}]${drop ? `select='not(${drop})',` : ''}fps=${FPS},${FRAME},${LOOK},format=yuv420p,split=${n}${segs.map((_, i) => `[vs${i}]`).join('')}`);
  g.push(`[0:a]${VOICE},atrim=start=${VOICE_DELAY},asetpts=PTS-STARTPTS,asplit=${n}${segs.map((_, i) => `[as${i}]`).join('')}`);
  segs.forEach(([a, b], i) => {
    g.push(`[vs${i}]trim=${rel(a)}:${rel(b)},setpts=PTS-STARTPTS[v${i}]`);
    g.push(`[as${i}]atrim=${rel(a)}:${rel(b)},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st=${f3(b - a - 0.025)}:d=0.025[a${i}]`);
  });
  g.push(`${segs.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[vc][ac]`);
  // после concat частота кадров неизвестна, и без fps tpad не добавляет стоп-кадр
  g.push(`[vc]fps=${FPS},tpad=stop_mode=clone:stop_duration=${TAIL}[vt]`);
  g.push(`[ac]apad=pad_dur=${TAIL},atrim=0:${f3(dur)}[aout]`);
  g.push(`[${qi}:v]format=rgba,fade=t=out:st=${f3(Q_LEN - 0.3)}:d=0.3:alpha=1[q]`);
  g.push(`[vt][q]overlay=0:0:eof_action=pass:format=auto[o1]`);
  let last = 'o1';
  if (eCard) {
    const from = map(clip.to) - 1.2;
    g.push(`[${qi + 1}:v]format=rgba,fade=t=in:st=${f3(from)}:d=0.25:alpha=1[e]`);
    g.push(`[o1][e]overlay=0:0:enable='gte(t,${f3(from)})':eof_action=pass:format=auto[o2]`);
    last = 'o2';
  }
  g.push(`[${last}]format=yuv420p[vout]`);

  const inter = join(tmp, `${name}.mkv`);
  ff([...inputs, '-filter_complex', g.join(';'), '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-c:a', 'pcm_s16le', '-ar', '48000', inter], 'монтаж');

  // 4. Громкость в два прохода и итоговое кодирование
  const target = `loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}`;
  const log = ff(['-i', inter, '-vn', '-af', `${target}:print_format=json`, '-f', 'null', '-'], 'замер громкости');
  const m = JSON.parse(log.slice(log.lastIndexOf('{'), log.lastIndexOf('}') + 1));
  const norm = `${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}`;
  ff(['-i', inter, '-c:v', 'libx264', '-preset', draft ? 'veryfast' : 'veryslow', '-crf', '27', '-tune', 'film',
    '-profile:v', 'high', '-level', '4.0', '-g', String(FPS * 4),
    '-af', `${norm},aresample=48000,alimiter=limit=0.72:level=false:latency=true`, '-c:a', 'aac', '-b:a', '96k', '-ac', '1',
    '-movflags', '+faststart', '-map_metadata', '-1', `${out}.mp4`], 'кодирование');

  // 5. Обложка — кадр без карточек
  ff(['-ss', String(clip.poster), '-i', source, '-frames:v', '1', '-vf', `${PANEL},${FRAME},${LOOK},scale=960:540:flags=lanczos`, '-q:v', '5', `${out}.jpg`], 'обложка');

  // 6. Субтитры
  const vtt = ['WEBVTT', ''];
  clip.cues.forEach(([a, b, text], i) => {
    vtt.push(String(i + 1), `${stamp(map(a))} --> ${stamp(map(b))}`, text, '');
  });
  writeFileSync(`${out}.vtt`, vtt.join('\n'));
  console.log(`${name}: ${dur.toFixed(1)} с, ${segs.length} склеек, ${(statSync(`${out}.mp4`).size / 1048576).toFixed(2)} МБ → ${clip.out}.mp4`);
}
await browser.close();
// Промежуточный монтаж весит сотни мегабайт — убираем за собой только свою временную папку
rmSync(tmp, { recursive: true, force: true });
