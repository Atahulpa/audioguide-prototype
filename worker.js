// IA locale : tout tourne dans le navigateur du téléphone (WebGPU, sinon WebAssembly).
// Aucun texte ni aucune photo n'est envoyé à un serveur ; seuls les modèles sont téléchargés une fois.
import {
  pipeline, TextStreamer, AutoProcessor, CLIPVisionModelWithProjection, RawImage, env,
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

// Modèles fournis avec l'app (dossier models/, mode hors ligne) d'abord, sinon téléchargés depuis Hugging Face.
env.allowLocalModels = true;
env.localModelPath = new URL('models/', self.location.href).href;

const MODELS = {
  qwen: { id: 'onnx-community/Qwen2.5-0.5B-Instruct', label: 'Léger (Qwen2.5 0,5B, ~0,8 Go)' },
  gemma: { id: 'onnx-community/gemma-3-1b-it-ONNX-GQA', label: 'Standard (Gemma 3 1B, ~0,9 Go)' },
};
const CLIP_ID = 'Xenova/clip-vit-base-patch32';

let device = null;
let llm = null, llmKey = null;
let clip = null, clipProc = null;

async function pickDevice() {
  if (device) return device;
  try {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    device = a ? 'webgpu' : 'wasm';
  } catch { device = 'wasm'; }
  return device;
}

function progress(task) {
  const files = {};
  return (p) => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      let l = 0, t = 0;
      for (const [a, b] of Object.values(files)) { l += a; t += b; }
      postMessage({ type: 'progress', task, loaded: l, total: t });
    }
  };
}

async function loadLLM(key) {
  if (llm && llmKey === key) return llm;
  const dev = await pickDevice();
  const m = MODELS[key] || MODELS.qwen;
  postMessage({ type: 'status', task: 'llm', text: `Chargement du modèle de récit (${dev === 'webgpu' ? 'GPU' : 'processeur'})…` });
  llm = await pipeline('text-generation', m.id, {
    device: dev, dtype: 'q4', progress_callback: progress('llm'),
  });
  llmKey = key;
  postMessage({ type: 'ready', task: 'llm', device: dev, model: m.label });
  return llm;
}

async function loadClip() {
  if (clip) return;
  postMessage({ type: 'status', task: 'clip', text: 'Chargement de la reconnaissance d\'images…' });
  const cb = progress('clip');
  clipProc = await AutoProcessor.from_pretrained(CLIP_ID, { progress_callback: cb });
  clip = await CLIPVisionModelWithProjection.from_pretrained(CLIP_ID, { dtype: 'q8', device: 'wasm', progress_callback: cb });
  postMessage({ type: 'ready', task: 'clip' });
}

async function embed(src) {
  const img = typeof src === 'string' ? await RawImage.fromURL(src) : await RawImage.fromBlob(src);
  const inputs = await clipProc(img);
  const { image_embeds } = await clip(inputs);
  const v = Array.from(image_embeds.data);
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

onmessage = async ({ data: msg }) => {
  try {
    if (msg.type === 'narrate') {
      const gen = await loadLLM(msg.model);
      let out = '';
      const streamer = new TextStreamer(gen.tokenizer, {
        skip_prompt: true, skip_special_tokens: true,
        callback_function: (t) => { out += t; postMessage({ type: 'token', id: msg.id, text: t }); },
      });
      await gen(msg.messages, { max_new_tokens: 280, do_sample: false, repetition_penalty: 1.1, streamer });
      postMessage({ type: 'done', id: msg.id, text: out });
    } else if (msg.type === 'embedPack') {
      await loadClip();
      const out = {};
      for (let i = 0; i < msg.items.length; i++) {
        const it = msg.items[i];
        out[it.id] = await embed(it.url);
        postMessage({ type: 'status', task: 'clip', text: `Préparation des images du pack ${i + 1}/${msg.items.length}…` });
      }
      postMessage({ type: 'packEmbeds', embeds: out });
    } else if (msg.type === 'embedPhoto') {
      await loadClip();
      postMessage({ type: 'photoEmbed', vec: await embed(msg.blob) });
    } else if (msg.type === 'device') {
      postMessage({ type: 'device', device: await pickDevice() });
    }
  } catch (e) {
    postMessage({ type: 'error', id: msg.id, task: msg.type, text: String(e && e.message || e) });
  }
};
