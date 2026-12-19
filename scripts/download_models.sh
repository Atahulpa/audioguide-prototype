#!/bin/sh
# Copie locale des modèles d'IA dans app/models/ : l'app les charge depuis là (hors ligne, plus rapide).
# Sans cette copie, l'app les télécharge depuis Hugging Face au premier usage.
set -e
cd "$(dirname "$0")/.."
get() { # get <dépôt> <fichier>
  mkdir -p "models/$1/$(dirname "$2")"
  for n in 1 2 3 4 5 6; do
    curl -sL -C - --retry 5 --speed-time 30 --speed-limit 10000 -o "models/$1/$2" "https://huggingface.co/$1/resolve/main/$2" && break
  done
  echo "ok  $1/$2"
}
Q=onnx-community/Qwen2.5-0.5B-Instruct
for f in config.json generation_config.json tokenizer.json tokenizer_config.json onnx/model_q4.onnx; do get $Q $f; done
C=Xenova/clip-vit-base-patch32
for f in config.json preprocessor_config.json onnx/vision_model_quantized.onnx; do get $C $f; done
