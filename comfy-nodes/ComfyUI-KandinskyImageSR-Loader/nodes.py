"""Load Kandinsky ImageSR 2.0 from ComfyUI's diffusion_models folder.

The model bundle sits in diffusion_models/Kandinsky-ImageSR-2.0 as the model repository lays it out:

    Kandinsky-ImageSR-2.0/model_index.json
    Kandinsky-ImageSR-2.0/transformer/config.json
    Kandinsky-ImageSR-2.0/transformer/diffusion_pytorch_model.safetensors   (BF16 weights)
    Kandinsky-ImageSR-2.0/vae/config.json
    Kandinsky-ImageSR-2.0/vae/diffusion_pytorch_model.safetensors
    Kandinsky-ImageSR-2.0/Kandinsky-ImageSR-2.0-<quant>.gguf                (optional GGUF transformer)

The node takes one of those weight files from a list and loads only local files: no download, no compile, PyTorch
attention. Its output feeds the "Upscale with Kandinsky ImageSR 2.0" node of the kandinsky-imagesr pack, which must be
installed too (this node uses its runtime).
"""

from __future__ import annotations

import os
from dataclasses import dataclass

import torch

import comfy.model_management
import comfy.model_patcher
import folder_paths
from comfy_api.latest import io

BUNDLE = "Kandinsky-ImageSR-2.0"
BF16_WEIGHTS = f"{BUNDLE}/transformer/diffusion_pytorch_model.safetensors"
GGUF_PREFIX = f"{BUNDLE}-"
# The bundle files every load reads besides the weights.
BUNDLE_FILES = ("model_index.json", "transformer/config.json", "vae/config.json", "vae/diffusion_pytorch_model.safetensors")
MIN_DIFFUSERS = "0.41.0"
# model_index.json of Kandinsky-ImageSR-2.0, written here so the BF16 pipeline is built from its two parts.
PIPELINE_CONFIG = {
    "upscale_factors": [1, 2, 4],
    "one_step_t_by_factor": {"2": 0.15, "4": 0.244, "1": 0.05},
    "tile_size": 1024,
    "overlap": 0.25,
    "text_sequence_length": 4,
    "scale_factor": [1.0, 1.0, 1.0],
}

ImageSRModel = io.Custom("KANDINSKY_IMAGESR_MODEL")


@dataclass(frozen=True)
class LoadedImageSR:
    """What the pack's upscale node reads: the pipeline and its ComfyUI model patcher."""

    pipeline: object
    patcher: comfy.model_patcher.ModelPatcher


def weight_files() -> list[str]:
    """The ImageSR weight files in the diffusion_models folders, as folder/file names with forward slashes."""
    found = set()
    for base in folder_paths.get_folder_paths("diffusion_models"):
        bundle = os.path.join(base, BUNDLE)
        if not os.path.isdir(bundle):
            continue
        if os.path.isfile(os.path.join(base, *BF16_WEIGHTS.split("/"))):
            found.add(BF16_WEIGHTS)
        for name in os.listdir(bundle):
            if name.startswith(GGUF_PREFIX) and name.lower().endswith(".gguf") and os.path.isfile(os.path.join(bundle, name)):
                found.add(f"{BUNDLE}/{name}")
    return sorted(found)


def bundle_of(weights: str) -> tuple[str, str]:
    """The weight file's full path and its bundle folder. Raises for any name the list doesn't hold."""
    name = weights.replace("\\", "/")
    if name not in weight_files():
        raise ValueError(f"{weights} is not a Kandinsky ImageSR 2.0 weight file in diffusion_models/{BUNDLE}")
    full = os.path.realpath(folder_paths.get_full_path_or_raise("diffusion_models", name))
    bundle = os.path.dirname(os.path.dirname(full)) if name == BF16_WEIGHTS else os.path.dirname(full)
    if os.path.basename(bundle) != BUNDLE:
        raise ValueError(f"{weights} is not inside a {BUNDLE} folder")
    missing = [f for f in BUNDLE_FILES if not os.path.isfile(os.path.join(bundle, *f.split("/")))]
    if missing:
        raise FileNotFoundError(f"The {BUNDLE} folder lacks {', '.join(missing)}")
    return full, bundle


class KandinskyImageSRModelLoader(io.ComfyNode):
    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="KandinskyImageSRModelLoader",
            display_name="Load Kandinsky ImageSR 2.0 (model folder)",
            category="Kandinsky/ImageSR",
            inputs=[
                io.Combo.Input(
                    "weights",
                    options=weight_files(),
                    tooltip=f"The transformer weights in diffusion_models/{BUNDLE}: the BF16 safetensors or a GGUF file",
                )
            ],
            outputs=[ImageSRModel.Output(display_name="imagesr_model")],
        )

    @classmethod
    @torch.inference_mode(False)
    @torch.no_grad()
    def execute(cls, weights: str) -> io.NodeOutput:
        from diffusers import AutoencoderKL
        from diffusers import __version__ as diffusers_version
        from diffusers.models.attention_dispatch import attention_backend
        from packaging.version import Version

        try:
            from kandinsky_image_sr import KandinskyImageSRBakedTransformer3DModel, KandinskyImageSRPipeline
            from kandinsky_image_sr.attention import AttentionBackend, configure_attention
        except ImportError as e:
            raise RuntimeError("Install the kandinsky-imagesr node pack: this loader runs its Upscale node's model.") from e

        if Version(diffusers_version) < Version(MIN_DIFFUSERS):
            raise RuntimeError(f"Kandinsky ImageSR 2.0 needs Diffusers {MIN_DIFFUSERS} or newer (this ComfyUI has {diffusers_version}).")
        device = comfy.model_management.get_torch_device()
        if device.type != "cuda":
            raise ValueError("Kandinsky ImageSR 2.0 needs a CUDA GPU.")
        if not torch.cuda.is_bf16_supported(including_emulation=False):
            raise ValueError(f"Kandinsky ImageSR 2.0 needs native bfloat16, which {torch.cuda.get_device_name(device)} lacks.")

        full, bundle = bundle_of(weights)
        local = {"local_files_only": True, "use_safetensors": True}
        if full.lower().endswith(".gguf"):
            from kandinsky_image_sr.quantization import load_quantized_pipeline

            pipe = load_quantized_pipeline(bundle, full, "cpu")
        else:
            transformer = KandinskyImageSRBakedTransformer3DModel.from_pretrained(bundle, subfolder="transformer", dtype=torch.bfloat16, **local)
            vae = AutoencoderKL.from_pretrained(bundle, subfolder="vae", dtype=torch.bfloat16, **local)
            pipe = KandinskyImageSRPipeline(transformer=transformer, vae=vae, **PIPELINE_CONFIG)
        # PyTorch's own attention. attention_backend() puts Diffusers' process-wide default back for other models.
        with attention_backend():
            configure_attention(pipe.transformer, AttentionBackend.NATIVE, device)
        module = torch.nn.ModuleDict({"transformer": pipe.transformer, "vae": pipe.vae})
        patcher = comfy.model_patcher.ModelPatcher(module, load_device=device, offload_device=comfy.model_management.unet_offload_device())
        return io.NodeOutput(LoadedImageSR(pipe, patcher))


NODES = [KandinskyImageSRModelLoader]
