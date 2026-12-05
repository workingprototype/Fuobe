# ComfyUI-KandinskyImageSR-Loader

One ComfyUI node that loads Kandinsky ImageSR 2.0 from ComfyUI's `diffusion_models` folder, for the **Upscale with
Kandinsky ImageSR 2.0** node of Kandinsky Lab's pack
([kandinskylab/kandinsky-image-sr](https://github.com/kandinskylab/kandinsky-image-sr)).

- **Load Kandinsky ImageSR 2.0 (model folder)** (`KandinskyImageSRModelLoader`): pick the transformer weights from a
  list of the files in `diffusion_models/Kandinsky-ImageSR-2.0`, the BF16 safetensors or a GGUF file. It reads local
  files only (no download), uses PyTorch's own attention and compiles nothing. Its output, `KANDINSKY_IMAGESR_MODEL`,
  goes into the pack's upscale node (scale x1, x2 or x4; creativity 0 to 8).

Requirements: the kandinsky-imagesr pack (its whole repository in `custom_nodes`, so its runtime loads), Diffusers
0.41.0 or later, and a CUDA GPU with native bfloat16 (Ampere or newer). GGUF files also need the `gguf` package.

## Model files

Put the files of
[kandinskylab/Kandinsky-ImageSR-2.0](https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0) in
`ComfyUI/models/diffusion_models/Kandinsky-ImageSR-2.0/`, as the repository lays them out:

```
Kandinsky-ImageSR-2.0/model_index.json
Kandinsky-ImageSR-2.0/transformer/config.json
Kandinsky-ImageSR-2.0/transformer/diffusion_pytorch_model.safetensors
Kandinsky-ImageSR-2.0/vae/config.json
Kandinsky-ImageSR-2.0/vae/diffusion_pytorch_model.safetensors
```

For a GGUF transformer, add `Kandinsky-ImageSR-2.0-x1-Q8_0.gguf` from
[kandinskylab/Kandinsky-ImageSR-2.0-GGUF](https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0-GGUF) to the same
folder. It still reads the configs and the VAE above; the BF16 transformer file is then optional.

## Install

Copy this folder into `ComfyUI/custom_nodes/ComfyUI-KandinskyImageSR-Loader` and restart ComfyUI.

## Licence

MIT (see `LICENSE`).
