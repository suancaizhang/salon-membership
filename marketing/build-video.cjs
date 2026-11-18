// Assemble final video: per-scene zoompan clips -> xfade chain -> concat narration aligned to scene starts.
// Usage: node build-video.cjs
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MK = __dirname;
const FFMPEG = process.env.FFMPEG;
if (!FFMPEG) { console.error('set FFMPEG env'); process.exit(1); }
const FRAMES = path.join(MK, 'frames');
const AUDIO = path.join(MK, 'audio');
const TMP = path.join(MK, 'tmp');
fs.mkdirSync(TMP, { recursive: true });

const meta = JSON.parse(fs.readFileSync(path.join(MK, 'narration.json'), 'utf8'));
const ids = Object.keys(meta);
const FPS = 30, W = 1920, H = 1080, XF = 0.6, TAIL = 1.6, HEAD = 0.4;

// scene duration: narration + breathing, min 4s
const durs = ids.map(id => Math.max(4.0, meta[id].dur + 1.3));
// xfade offsets: cumulative visible time; offset_i = sum(durs[0..i]) - i*XF  (start of transition i)
const offsets = [];
let acc = 0;
for (let i = 0; i < ids.length; i++) {
  if (i > 0) acc -= XF;
  offsets.push(acc);
  acc += durs[i];
}
const totalV = acc; // after chain: sum(durs) - (n-1)*XF
const total = totalV + TAIL;

// narration start times: scene i becomes fully visible at offsets[i] + XF (except first at HEAD)
// audio timeline: build with adelay
const delays = ids.map((id, i) => Math.round((i === 0 ? HEAD : offsets[i] + XF) * 1000));

// ---- 1. per-scene clip with zoompan (slow ken burns alternating) ----
const clips = [];
for (let i = 0; i < ids.length; i++) {
  const id = ids[i];
  const d = durs[i];
  const frames = Math.round(d * FPS) + 1;
  const zoomDir = i % 2 === 0 ? 'in' : 'out';
  const z = zoomDir === 'in'
    ? 'min(1+0.00055*on\\,1.15)'      // absolute slow zoom-in, capped
    : 'max(1.10-0.00055*on\\,1.001)'; // absolute slow zoom-out, floored
  const vf = [
    `scale=2400:-2`,
    `zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS}`,
    `format=yuv420p`
  ].join(',');
  const clip = path.join(TMP, `clip_${id}.mp4`);
  execFileSync(FFMPEG, ['-y', '-loop', '1', '-framerate', String(FPS), '-t', String(d + 0.5),
    '-i', path.join(FRAMES, `${id}.png`),
    '-vf', vf, '-frames:v', String(frames),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-r', String(FPS), clip],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  console.log('clip', id, d.toFixed(2) + 's');
  clips.push({ id, clip, d });
}

// ---- 2. xfade chain ----
let inputs = clips.map(c => ['-i', c.clip]).flat();
let filter = '';
let prev = '[0:v]';
for (let i = 1; i < clips.length; i++) {
  const out = i === clips.length - 1 ? '[vfinal]' : `[v${i}]`;
  filter += `${prev}[${i}:v]xfade=transition=fade:duration=${XF}:offset=${offsets[i].toFixed(3)}${out};`;
  prev = out;
}
const silentVideo = path.join(TMP, 'video_silent.mp4');
execFileSync(FFMPEG, ['-y', ...inputs, '-filter_complex', filter, '-map', '[vfinal]',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-r', String(FPS), silentVideo],
  { stdio: ['ignore', 'ignore', 'pipe'] });
console.log('video chain done', totalV.toFixed(2) + 's');

// ---- 3. narration track ----
const aInputs = ids.map(id => ['-i', path.join(AUDIO, `${id}.wav`)]).flat();
const af = ids.map((id, i) => `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,adelay=${delays[i]}|${delays[i]}[a${i}]`).join(';');
const amixIn = ids.map((_, i) => `[a${i}]`).join('');
const audioTrack = path.join(TMP, 'narration.m4a');
execFileSync(FFMPEG, ['-y', ...aInputs, '-filter_complex',
  `${af};${amixIn}amix=inputs=${ids.length}:normalize=0:dropout_transition=0[aout]`,
  '-map', '[aout]', '-c:a', 'aac', '-b:a', '160k', '-t', String(total), audioTrack],
  { stdio: ['ignore', 'ignore', 'pipe'] });
console.log('narration track done');

// ---- 4. mux + gentle fade in/out ----
const final = path.join(MK, 'qinghe-intro.mp4');
const totalFrames = Math.round(total * FPS);
execFileSync(FFMPEG, ['-y', '-i', silentVideo, '-i', audioTrack,
  '-filter_complex',
  `[0:v]tpad=stop_mode=clone:stop_duration=${TAIL.toFixed(2)},fade=t=in:st=0:d=0.5,fade=t=out:st=${(total - 0.8).toFixed(2)}:d=0.8[vout]`,
  '-map', '[vout]', '-map', '1:a', '-frames:v', String(totalFrames),
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '19',
  '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-shortest', final],
  { stdio: ['ignore', 'ignore', 'pipe'] });
console.log('FINAL', final);
