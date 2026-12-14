'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { YAP_BIN } = require('./tools');
const { download, HUGGINGFACE, GITHUB } = require('./download');
const { extract } = require('./unzip');
const whisper = require('./whisper');

/**
 * First-run setup.
 *
 * Yapanese is a front end for whisper.cpp, and whisper.cpp is a binary and a
 * pair of model files that the installer has no business carrying: together
 * they are an order of magnitude larger than the app, and which build is the
 * right one depends on the machine. So they are fetched here instead, once,
 * with the user watching.
 *
 * Everything is pinned. A release tag, a byte count and a SHA-256 for each
 * artifact means this either installs exactly what was reviewed or installs
 * nothing — see download.js for why that matters for files whisper-cli is
 * about to parse.
 */

// Pinned deliberately. Following "latest" would mean a build nobody checked
// arriving on a user's machine, and the digests below would be unverifiable.
// Bumping this is a code change: new tag, new sizes, new digests.
const WHISPER_RELEASE = 'b4938';

const releaseUrl = (file) =>
  `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE}/${file}`;

/**
 * The two builds worth offering.
 *
 * cuBLAS is 80x the download because it ships CUDA's own libraries, and it is
 * worth it — the same clip that takes 2.0s on this CPU takes 0.8s on the GPU.
 * The 12.4 build covers every NVIDIA card new enough to be faster than the
 * processor next to it; anything older is better served by the CPU build than
 * by an install that fails at runtime.
 */
const ENGINES = {
  cpu: {
    id: 'cpu',
    label: 'CPU',
    note: 'Runs the transcription on your processor. Works on any machine, small download.',
    file: 'whisper-bin-x64.zip',
    bytes: 8361840,
    sha256: 'c2a4b60edb11f7e11a9191ffb50929535527d4d91c9903dbe3e554583bbbc63d',
  },
  cuda: {
    id: 'cuda',
    label: 'NVIDIA GPU',
    note: 'Runs it on your graphics card instead — roughly three times faster. Large, because it includes NVIDIA’s CUDA libraries.',
    file: 'whisper-cublas-12.4.0-bin-x64.zip',
    bytes: 671045732,
    sha256: 'c1b17166e1e31a91cc8e9c1f910d3785e3ce757bb2958bf9dce13fdb4880005f',
  },
};

const MODELS = {
  speech: {
    id: 'speech',
    label: 'Speech model',
    note: 'The trained model whisper.cpp reads — this is the part that knows what words sound like. large-v3-turbo, quantised.',
    file: whisper.DEFAULT_MODEL,
    bytes: 574041195,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    required: true,
  },
  vad: {
    id: 'vad',
    label: 'Voice detection model',
    note: 'Silero. Discards room noise so it never becomes invented text.',
    file: whisper.VAD_MODEL,
    bytes: 885098,
    sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf',
    required: true,
    repo: 'ggml-org/whisper-vad',
  },
  speakers: {
    id: 'speakers',
    label: 'Speaker voices model',
    note: 'TitaNet-small. Tells the other people on a call apart in meeting mode. Downloaded by itself the first time it is needed.',
    file: 'nemo_en_titanet_small.onnx',
    bytes: 40257283,
    sha256: 'ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e',
    required: false,
    repo: 'csukuangfj/speaker-embedding-models',
  },
  fast: {
    id: 'fast',
    label: 'Fast model',
    note: 'tiny.en. Only used by the Fast quality setting — skip it unless you want that.',
    file: whisper.FAST_MODEL,
    bytes: 77704715,
    sha256: '921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f',
    required: false,
  },
};

// Engines for language modes. Each is a folder of files rather than one file,
// so they sit apart from MODELS' single-file entries above. Sizes and digests
// are from the Hugging Face tree API (lfs.oid is the sha256); tokens.txt is not
// an LFS file, so its digest was computed from the downloaded bytes.
MODELS.parakeet = {
  id: 'parakeet',
  label: 'Parakeet English model',
  note: 'NVIDIA Parakeet TDT 0.6B v2, int8. A faster, more accurate English engine than Whisper. Downloaded in the background.',
  dir: 'parakeet-tdt-0.6b-v2-int8',
  repo: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8',
  files: [
    { name: 'encoder.int8.onnx', bytes: 652282309, sha256: '92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b' },
    { name: 'decoder.int8.onnx', bytes: 7257753, sha256: '4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41' },
    { name: 'joiner.int8.onnx', bytes: 1739080, sha256: '77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428' },
    { name: 'tokens.txt', bytes: 9384, sha256: 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d' },
  ],
  required: false,
};
MODELS.parakeet.bytes = MODELS.parakeet.files.reduce((n, f) => n + f.bytes, 0);

MODELS.qwen = {
  id: 'qwen',
  label: 'Qwen3-ASR Thai model',
  note: 'Qwen3-ASR 1.7B, Q8_0, run through llama.cpp. Used for Thai and mixed Thai/English. Large, so only fetched when Thai mode is turned on.',
  dir: 'qwen3-asr-1.7b',
  repo: 'ggml-org/Qwen3-ASR-1.7B-GGUF',
  files: [
    { name: 'Qwen3-ASR-1.7B-Q8_0.gguf', bytes: 2165035232, sha256: 'cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d' },
    { name: 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf', bytes: 355709376, sha256: '24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883' },
  ],
  required: false,
};
MODELS.qwen.bytes = MODELS.qwen.files.reduce((n, f) => n + f.bytes, 0);

/**
 * OpenThai2.1 (iApp's Thai Whisper fine-tune), ggml q5_0, served by
 * whisper-server.exe. Installed by hand on this PC only: there is no download
 * source yet, so it has no `url`/`repo`, is flagged `local`, and install()
 * skips it. installed().openthai needs the model here AND whisper-server.exe
 * in the whisper bin folder.
 */
MODELS.openthai = {
  id: 'openthai',
  label: 'OpenThai Thai model',
  note: 'OpenThai2.1 (q5_0), run through whisper-server. Thai and mixed Thai/English. Placed by hand; no download yet.',
  dir: 'openthai21',
  local: true,
  files: [
    { name: 'openthai21-q5_0.bin', bytes: 574041195, sha256: 'a57070776024fcb44f0c74dada367f78ca52fa23b1b7f3ba7e53efef867226b7' },
  ],
  required: false,
};
MODELS.openthai.bytes = MODELS.openthai.files.reduce((n, f) => n + f.bytes, 0);

/** llama.cpp, for Qwen. Pinned like everything else; digests are the GitHub
 *  release API's per-asset `digest`. CUDA needs the cudart zip too, unpacked
 *  into the same folder. */
const LLAMA_RELEASE = 'b12560';
const RUNTIMES = {
  llama: {
    tag: LLAMA_RELEASE,
    cuda: [
      { file: 'llama-b12560-bin-win-cuda-12.4-x64.zip', bytes: 357806334, sha256: '0ecba962fab4759a181ac3c0eea1435f60aaafe4beeb66b88b0ba0f982731043' },
      { file: 'cudart-llama-bin-win-cuda-12.4-x64.zip', bytes: 391443627, sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6' },
    ],
    cpu: [
      { file: 'llama-b12560-bin-win-cpu-x64.zip', bytes: 24876303, sha256: 'f07cda17978b8e8a1e5014f877ef44b895297820509782c41fd3e46fd12f87d0' },
    ],
  },
};

const llamaUrl = (file) =>
  `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}/${file}`;

/** The zips to fetch for this machine: CUDA build on NVIDIA, CPU otherwise. */
async function runtimeAssets(gpu) {
  const g = gpu || await detectGpu();
  return g.nvidia ? RUNTIMES.llama.cuda : RUNTIMES.llama.cpu;
}

const yapDir = () => path.join(whisper.modelsDir(), '..');
const llamaDir = () => path.join(yapDir(), 'llama');
const whisperBinDir = () => path.join(yapDir(), 'bin');
const llamaServer = () => path.join(llamaDir(), 'llama-server.exe');

const modelUrl = (model, file = model.file) =>
  `https://huggingface.co/${model.repo || 'ggerganov/whisper.cpp'}/resolve/main/${file}`;

/** Where the engines look. Pure path math: nothing is created or checked. */
function paths() {
  const models = whisper.modelsDir();
  return {
    parakeetDir: path.join(models, MODELS.parakeet.dir),
    qwenModel: path.join(models, MODELS.qwen.dir, MODELS.qwen.files[0].name),
    qwenMmproj: path.join(models, MODELS.qwen.dir, MODELS.qwen.files[1].name),
    llamaDir: llamaDir(),
    openthaiModel: path.join(models, MODELS.openthai.dir, MODELS.openthai.files[0].name),
    whisperBinDir: whisperBinDir(),
    vadModel: path.join(models, whisper.VAD_MODEL),
  };
}

/** Size check only — cheap enough to call on every settings change. Hashes
 *  were verified when the files were put in place. */
function folderInstalled(model) {
  const dir = path.join(whisper.modelsDir(), model.dir);
  return model.files.every((f) => isInstalled(f, path.join(dir, f.name)));
}

function installed() {
  return {
    parakeet: folderInstalled(MODELS.parakeet),
    qwen: folderInstalled(MODELS.qwen) && fs.existsSync(llamaServer()),
    openthai: folderInstalled(MODELS.openthai) && fs.existsSync(path.join(whisperBinDir(), 'whisper-server.exe')),
  };
}

/** Written beside the binaries so a later install knows what the last one put
 *  there. Switching CPU <-> CUDA has to remove the old DLLs: whisper-cli
 *  loads whatever backend it finds next to it, and a mix of two builds is a
 *  crash rather than a fallback. */
const MANIFEST = path.join(YAP_BIN, 'installed-by-yapanese.json');

function readManifest() {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')); }
  catch { return null; }
}

function modelPath(model) {
  return path.join(whisper.modelsDir(), model.file || model.dir);
}

function isInstalled(entry, file) {
  try { return fs.statSync(file).size === entry.bytes; }
  catch { return false; }
}

/**
 * Is there an NVIDIA card in this machine?
 *
 * Electron knows, because it already enumerated the display adapters to
 * decide how to composite. Outside Electron — the test scripts in tools/ —
 * fall back to the driver's own runtime library, which is only present when
 * an NVIDIA driver is.
 */
async function detectGpu() {
  try {
    const { app } = require('electron');
    const info = await app.getGPUInfo('basic');
    const devices = info?.gpuDevice || [];
    const nvidia = devices.find((d) => d.vendorId === 0x10de);
    if (nvidia) return { nvidia: true, deviceId: nvidia.deviceId };
    if (devices.length) return { nvidia: false };
  } catch { /* not running under Electron, or GPU info unavailable */ }

  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvcuda.dll');
  return { nvidia: fs.existsSync(system32) };
}

/**
 * What is present, what is missing, and which build the machine wants.
 *
 * `ready` is the question the rest of the app actually asks: can a recording
 * be transcribed right now?
 */
async function inspect() {
  const manifest = readManifest();
  const exe = path.join(YAP_BIN, 'whisper-cli.exe');
  const own = fs.existsSync(exe);
  // A whisper-cli that arrived some other way — dropped into the bin folder
  // by hand, or already on PATH — counts. Setup exists to remove work, not to
  // insist on owning the files. Without a manifest it is somebody else's
  // install either way, and this must not offer to remove files it did not
  // put there.
  const elsewhere = own ? null : await require('./tools').locate('whisper-cli');
  const engineInstalled = own || !!elsewhere;

  const gpu = await detectGpu();
  const recommended = gpu.nvidia ? 'cuda' : 'cpu';

  // Folder models (Parakeet, Qwen) are not first-run choices: Parakeet arrives
  // by itself and Qwen only when Thai mode is turned on. See installed().
  const models = Object.values(MODELS).filter((m) => !m.files).map((m) => ({
    id: m.id,
    label: m.label,
    note: m.note,
    bytes: m.bytes,
    required: m.required,
    installed: isInstalled(m, modelPath(m)),
  }));

  return {
    ready: engineInstalled && models.every((m) => !m.required || m.installed),
    engine: {
      installed: engineInstalled,
      kind: engineInstalled ? (manifest?.engine || 'external') : null,
      path: elsewhere || (own ? exe : null),
      release: manifest?.release || null,
    },
    gpu,
    recommended,
    engines: Object.values(ENGINES).map((e) => ({
      id: e.id, label: e.label, note: e.note, bytes: e.bytes,
    })),
    models,
    binDir: YAP_BIN,
    modelsDir: whisper.modelsDir(),
  };
}

/** Take out what a previous install of the other build left behind. Only
 *  files this app wrote, named one by one — the bin directory is a place a
 *  user may also have put yap.exe or ffmpeg.exe by hand. */
function removePreviousEngine(onLog) {
  const manifest = readManifest();
  if (!manifest?.files?.length) return;
  for (const name of manifest.files) {
    try { fs.rmSync(path.join(YAP_BIN, path.basename(name)), { force: true }); }
    catch (err) { onLog?.(`could not remove ${name}: ${err.message}`); }
  }
  fs.rmSync(MANIFEST, { force: true });
}

async function installEngine(engine, { onProgress, signal, onLog }) {
  const zip = path.join(os.tmpdir(), `yapanese-${engine.file}`);

  const got = await download({
    url: releaseUrl(engine.file),
    dest: zip,
    bytes: engine.bytes,
    sha256: engine.sha256,
    allow: GITHUB,
    signal,
    onProgress: ({ received, total }) =>
      onProgress({ phase: 'download', received, total }),
  });
  if (!got.ok) return got;

  onProgress({ phase: 'install', received: 0, total: engine.bytes });
  removePreviousEngine(onLog);

  try {
    const files = await extract({
      zipPath: zip,
      destDir: YAP_BIN,
      // The release carries a couple of dozen executables — servers, benchmarks,
      // a chess demo. Yapanese calls exactly one of them.
      pick: (name) => {
        const base = path.basename(name);
        return base === 'whisper-cli.exe' || base.toLowerCase().endsWith('.dll') ? base : null;
      },
      onFile: (name) => onLog?.(`unpacked ${name}`),
    });

    fs.writeFileSync(MANIFEST, JSON.stringify({
      engine: engine.id,
      release: WHISPER_RELEASE,
      files,
      installedAt: new Date().toISOString(),
    }, null, 2));

    return { ok: true, files: files.length };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    // Well over half a gigabyte of temp file, and it has done its job.
    fs.rm(zip, { force: true }, () => {});
  }
}

let downloadFile = download;

async function installFolder(model, { onProgress, signal }) {
  const dir = path.join(whisper.modelsDir(), model.dir);
  let done = 0;
  for (const f of model.files) {
    const dest = path.join(dir, f.name);
    const base = done;
    // download() fetches to a .partial and renames only after size and sha256
    // pass, so a file is either complete or absent.
    const res = await downloadFile({
      url: modelUrl(model, f.name),
      dest,
      bytes: f.bytes,
      sha256: f.sha256,
      allow: HUGGINGFACE,
      signal,
      onProgress: ({ received }) =>
        onProgress({ phase: 'download', received: base + received, total: model.bytes }),
    });
    if (!res.ok) return res;
    done += f.bytes;
  }
  return { ok: true };
}

/**
 * Unpack the llama.cpp zips into a staging folder and swap it in only when
 * every one has been verified and extracted, so a half-finished install never
 * leaves a llama-server.exe without its DLLs.
 */
async function installLlama({ onProgress, signal, onLog, gpu }) {
  const assets = await runtimeAssets(gpu);
  const total = assets.reduce((n, a) => n + a.bytes, 0);
  const staging = `${llamaDir()}.staging`;
  const zips = [];
  fs.rmSync(staging, { recursive: true, force: true });

  try {
    let done = 0;
    for (const a of assets) {
      const zip = path.join(os.tmpdir(), `yapanese-${a.file}`);
      zips.push(zip);
      const base = done;
      const got = await downloadFile({
        url: llamaUrl(a.file),
        dest: zip,
        bytes: a.bytes,
        sha256: a.sha256,
        allow: GITHUB,
        signal,
        onProgress: ({ received }) =>
          onProgress({ phase: 'download', received: base + received, total }),
      });
      if (!got.ok) return got;
      done += a.bytes;
    }

    onProgress({ phase: 'install', received: 0, total });
    for (const zip of zips) {
      await extract({
        zipPath: zip,
        destDir: staging,
        pick: (name) => path.basename(name),
        onFile: (name) => onLog?.(`unpacked ${name}`),
      });
    }
    if (!fs.existsSync(path.join(staging, 'llama-server.exe'))) {
      return { ok: false, error: 'the llama.cpp download did not contain llama-server.exe' };
    }
    // Old install aside first, so a failure (a locked file on Windows) leaves
    // it recoverable instead of half-deleted.
    const old = `${llamaDir()}.old`;
    fs.rmSync(old, { recursive: true, force: true });
    const hadOld = fs.existsSync(llamaDir());
    if (hadOld) fs.renameSync(llamaDir(), old);
    try {
      fs.renameSync(staging, llamaDir());
    } catch (err) {
      if (hadOld) fs.renameSync(old, llamaDir());
      throw err;
    }
    fs.rmSync(old, { recursive: true, force: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    for (const zip of zips) fs.rm(zip, { force: true }, () => {});
  }
}

function installModel(model, { onProgress, signal }) {
  if (model.files) return installFolder(model, { onProgress, signal });
  return download({
    url: modelUrl(model),
    dest: modelPath(model),
    bytes: model.bytes,
    sha256: model.sha256,
    allow: HUGGINGFACE,
    signal,
    onProgress: ({ received, total }) => onProgress({ phase: 'download', received, total }),
  });
}

/**
 * Run the install.
 *
 * `onProgress` is called with the component being worked on and how far along
 * it is. Steps run in order and stop at the first failure, so a machine that
 * loses its connection halfway ends up with fewer components rather than
 * broken ones — every artifact is verified before it is put in place, and
 * `inspect()` will report exactly what is still missing.
 */
async function install({ engine = null, extras = [] } = {}, { onProgress, signal, onLog } = {}) {
  const steps = [];

  if (engine && ENGINES[engine]) {
    steps.push({
      id: 'engine',
      label: `whisper.cpp (${ENGINES[engine].label})`,
      run: (hooks) => installEngine(ENGINES[engine], hooks),
    });
  }
  for (const model of Object.values(MODELS)) {
    if (model.local) continue;   // placed by hand, nothing to fetch
    if (!model.required && !extras.includes(model.id)) continue;
    if (model.files ? folderInstalled(model) : isInstalled(model, modelPath(model))) continue;
    steps.push({
      id: model.id,
      label: model.label,
      run: (hooks) => installModel(model, hooks),
    });
  }

  // Qwen is the model plus the runtime that serves it; either may be missing.
  if (extras.includes('qwen') && !fs.existsSync(llamaServer())) {
    steps.push({
      id: 'llama',
      label: 'llama.cpp runtime',
      run: (hooks) => installLlama(hooks),
    });
  }

  const report = (step, index, extra) => onProgress?.({
    id: step.id,
    label: step.label,
    step: index + 1,
    steps: steps.length,
    ...extra,
  });

  for (const [index, step] of steps.entries()) {
    report(step, index, { phase: 'start', received: 0, total: 0 });
    onLog?.(`setup: ${step.label}`);

    const res = await step.run({
      signal,
      onLog,
      onProgress: (p) => report(step, index, p),
    });

    if (!res.ok) {
      onLog?.(`setup: ${step.label} failed — ${res.error}`);
      report(step, index, { phase: 'failed', error: res.error });
      return { ok: false, error: res.error, failed: step.id, cancelled: res.error === 'cancelled' };
    }
    report(step, index, { phase: 'done' });
  }

  onLog?.('setup: complete');
  return { ok: true, installed: steps.map((s) => s.id) };
}

module.exports = {
  inspect, install, installed, paths, runtimeAssets, detectGpu,
  // Test seams: download is injectable, and the installers are callable directly.
  __setDownload: (fn) => { downloadFile = fn || download; },
  __installFolder: installFolder, __installLlama: installLlama,
  ENGINES, MODELS, RUNTIMES, WHISPER_RELEASE, MANIFEST,
};
