/**
 * Sounds and the night sky: turns the downloads in assets-src/media/ into small,
 * web-ready files in public/assets/media/, listed in media.json with credits.
 *
 *   npm run media
 *
 * Needs ffmpeg on the PATH, or its path in FFMPEG. Download pages are in SOURCES;
 * save each file under the name used in SOUNDS.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'assets-src', 'media');
const OUT = join(ROOT, 'public', 'assets', 'media');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';

const oga = (title, author, page, usedFor) => ({ title, author, source: 'OpenGameArt', url: `https://opengameart.org/content/${page}`, licence: 'CC0', usedFor });
const SOURCES = {
  waves: oga('Beach Ocean Waves', 'jasinski', 'beach-ocean-waves', 'Surf'),
  crickets: oga('Crickets Ambient Noise', 'Wolfgang_', 'crickets-ambient-noise-loopable', 'Crickets at night'),
  birds: oga('Ambient Bird Sounds', 'isaiah658', 'ambient-bird-sounds', 'Birdsong by day'),
  wind: oga('Windy Ambient Noise', 'Some Weirdo', 'windy-ambient-noise', 'Wind'),
  fire: oga('Fire Crackling', 'AntumDeluge', 'fire-crackling', 'Campfire'),
  gulls: oga('Solo Seagull Sound Effects', 'Rango Mango', 'solo-seagull-sound-effects', 'Seagulls'),
  splashes: oga('Water Splash and Sand Footsteps', 'Peludo', 'water-splash-and-sand-footsteps', 'Wading and swimming'),
  steps: oga("Fantozzi's Footsteps", 'Fantozzi', 'fantozzis-footsteps-grasssand-stone', 'Footsteps on sand, grass and rock'),
  woodSteps: { ...oga('Different Steps', 'TinyWorlds', '', 'Footsteps on wood'), url: 'https://opengameart.org/node/5701' },
  rain: oga('AMB Rain Loop 1', 'Kresiek The Furry', 'amb-rain-loop-1', 'Rain'),
  thunder: oga('Rain + Long Thunder', 'WuxiaScrub', 'rain-long-thunder', 'Thunder'),
  chop: oga('Tree Chop Fall Thud', 'kheetor', 'tree-chop-fall-thud', 'Felling a tree'),
  stars: {
    title: 'Deep Star Maps 2020',
    author: 'NASA/Goddard Space Flight Center Scientific Visualization Studio. Gaia DR2: ESA/Gaia/DPAC',
    source: 'NASA SVS',
    url: 'https://svs.gsfc.nasa.gov/4851',
    licence: 'NASA media guidelines',
    usedFor: 'The stars',
  },
};

/** Overlap (s) that blends a loop's end into its start, and spare sound around it to hide the codec's padding. */
const BLEND = 0.6;
const PAD = 0.12;

/**
 * name: { from, files, loop? (seconds to keep, true for all), start?, filter?, level (mean dB) }
 * `files` with several entries are variations; the game picks one at random.
 */
const sand = ['L1', 'L2', 'L3', 'R1', 'R2', 'R3'];
const SOUNDS = {
  wave: { from: 'waves', files: ['wave_1.flac', 'wave_2.flac', 'wave_3.flac', 'wave_4.flac'], level: -22 },
  crickets: { from: 'crickets', files: ['crickets.mp3'], loop: true, level: -26 },
  birds: { from: 'birds', files: ['birds.ogg'], loop: true, filter: 'highpass=f=700', level: -26 },
  // The recording has faint electronic tones high up.
  wind: { from: 'wind', files: ['wind.ogg'], loop: 40, start: 10, filter: 'lowpass=f=5000,highpass=f=60', level: -22 },
  fire: { from: 'fire', files: ['fire.ogg'], loop: true, level: -25 },
  gull: { from: 'gulls', files: ['gull_1.wav', 'gull_3.wav', 'gull_4.wav', 'gull_5.wav'], filter: 'highpass=f=500', level: -24 },
  splash: { from: 'splashes', files: ['splash1.wav', 'splash2.wav'], filter: 'silenceremove=start_periods=1:start_threshold=-45dB', level: -24 },
  stepSand: { from: 'steps', files: sand.map((s) => `Fantozzi-Sand${s}.flac`), level: -26 },
  stepStone: { from: 'steps', files: sand.map((s) => `Fantozzi-Stone${s}.flac`), level: -26 },
  stepWood: { from: 'woodSteps', files: ['wood01.ogg', 'wood02.ogg', 'wood03.ogg'], level: -24 },
  rain: { from: 'rain', files: ['rain.ogg'], loop: 20, start: 20, filter: 'highpass=f=90', level: -23 },
  // Only the thunder: cut out of the rain around it, whose hiss is filtered away.
  thunder: { from: 'thunder', files: ['thunder.ogg'], filter: 'atrim=21.4:41,asetpts=PTS-STARTPTS,lowpass=f=2600,afade=t=out:st=12:d=7.4', level: -18 },
  treeFall: { from: 'chop', files: ['chop.ogg'], level: -20 },
};

const ffmpeg = (args) => execFileSync(FFMPEG, ['-hide_banner', ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });

/** Decode to mono float samples at 44.1 kHz. */
function decode(file, filter) {
  const raw = ffmpeg(['-v', 'error', '-i', file, ...(filter ? ['-af', filter] : []), '-ac', '1', '-ar', '44100', '-f', 'f32le', '-']);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}

/** Bring the average loudness to `level` dB, without letting any peak clip. */
function normalise(samples, level) {
  let sum = 0;
  let peak = 0;
  for (const v of samples) {
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  const gain = Math.min(10 ** (level / 20) / Math.sqrt(sum / samples.length), 0.89 / peak);
  return samples.map((v) => v * gain);
}

/** Cross-fades the end over the start, then repeats a little at both ends. The loop runs from PAD to PAD + length. */
function makeLoop(s) {
  const blend = Math.round(BLEND * 44100);
  const pad = Math.round(PAD * 44100);
  const length = s.length - blend;
  const loop = s.slice(0, length);
  for (let i = 0; i < blend; i++) {
    const t = i / blend;
    loop[i] = s[i] * Math.sqrt(t) + s[length + i] * Math.sqrt(1 - t);
  }
  const out = new Float32Array(length + pad * 2);
  for (let i = 0; i < out.length; i++) out[i] = loop[(i - pad + length) % length];
  return { samples: out, seconds: length / 44100 };
}

function encode(samples, file, kbps) {
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', '-', '-b:a', `${kbps}k`, '-map_metadata', '-1', file], { input: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength) });
}

mkdirSync(OUT, { recursive: true });
const media = { sounds: {}, stars: null, credits: [] };
let total = 0;
for (const [name, def] of Object.entries(SOUNDS)) {
  const urls = [];
  let loop;
  def.files.forEach((f, i) => {
    let s = decode(join(SRC, f), def.filter);
    if (typeof def.loop === 'number') s = s.slice((def.start ?? 0) * 44100, ((def.start ?? 0) + def.loop + BLEND) * 44100);
    s = normalise(s, def.level);
    if (def.loop) {
      const made = makeLoop(s);
      s = made.samples;
      loop = { start: PAD, end: PAD + made.seconds };
    }
    const file = def.files.length > 1 ? `${name}_${i + 1}.mp3` : `${name}.mp3`;
    encode(s, join(OUT, file), def.loop ? 80 : 96);
    total += statSync(join(OUT, file)).size;
    urls.push(`media/${file}`);
  });
  media.sounds[name] = { urls, ...(loop && { loop }) };
}

const exr = join(SRC, 'stars.exr');
if (existsSync(exr)) {
  const bytes = readFileSync(exr);
  const { data, width, height } = new EXRLoader().setDataType(FloatType).parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const channels = data.length / (width * height);
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // EXRLoader returns the bottom row first.
      const i = ((height - 1 - y) * width + x) * channels;
      // Square root: keeps faint stars in 8 bits. The sky shader squares it again.
      for (let c = 0; c < 3; c++) out[(y * width + x) * 3 + c] = Math.min(255, 255 * Math.sqrt(Math.max(0, data[i + Math.min(c, channels - 1)])));
    }
  }
  await sharp(out, { raw: { width, height, channels: 3 } }).webp({ quality: 82 }).toFile(join(OUT, 'stars.webp'));
  media.stars = 'media/stars.webp';
  console.log(`stars  ${width}×${height}  ${(statSync(join(OUT, 'stars.webp')).size / 1024).toFixed(0)} kB`);
}

const used = new Set(Object.values(SOUNDS).map((d) => d.from));
if (media.stars) used.add('stars');
media.credits = [...used].map((k) => SOURCES[k]);
writeFileSync(join(OUT, 'media.json'), `${JSON.stringify(media, null, 1)}\n`);
console.log(`sounds ${Object.keys(SOUNDS).length}  ${(total / 1024).toFixed(0)} kB`);
