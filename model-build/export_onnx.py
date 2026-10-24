"""Export a KataGo PyTorch checkpoint to a slim ONNX model for the web app.

Outputs only what the app needs:
  ownership [N, H, W]  tanh'd, +1 = owned by the player to move
  value     [N, 3]     softmax over {win, loss, noresult} for the player to move
  lead      [N]        predicted score lead for the player to move

Usage (from model-build/, with the venv):
  .venv/Scripts/python export_onnx.py dl/<net>/model.ckpt ../public/models/katago.onnx [--fp16]
"""
import argparse
import os
import sys

import torch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "katago-src", "python"))
from katago.train.load_model import load_model  # noqa: E402


class Slim(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, bin_input, global_input):
        outputs = self.model(bin_input, global_input)
        (policy, value, td_value, td_score, ownership_pretanh, scoring, futurepos, seki,
         scoremean, scorestdev, lead, *_rest) = self.model.postprocess_output(outputs)[0]
        return (
            torch.tanh(ownership_pretanh[:, 0]),
            torch.softmax(value, dim=1),
            lead,
        )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("checkpoint")
    ap.add_argument("out")
    ap.add_argument("--fp16", action="store_true", help="also write <out>.fp16.onnx with fp16 weights")
    args = ap.parse_args()

    model, swa_model, _ = load_model(args.checkpoint, use_swa=True, device="cpu", pos_len=19)
    net = Slim(swa_model if swa_model is not None else model).eval()

    num_bin = model.conv_spatial.in_channels
    num_global = model.linear_global.in_features
    print(f"bin features {num_bin}, global features {num_global}")
    dummy = (torch.zeros(1, num_bin, 9, 9), torch.zeros(1, num_global))
    dummy[0][:, 0] = 1.0

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    torch.onnx.export(
        net, dummy, args.out,
        input_names=["bin_input", "global_input"],
        output_names=["ownership", "value", "lead"],
        dynamic_axes={
            "bin_input": {0: "batch", 2: "height", 3: "width"},
            "global_input": {0: "batch"},
            "ownership": {0: "batch", 1: "height", 2: "width"},
            "value": {0: "batch"},
            "lead": {0: "batch"},
        },
        opset_version=17,
        dynamo=False,
    )
    print("wrote", args.out)

    if args.fp16:
        import onnx
        from onnxconverter_common import float16
        m = float16.convert_float_to_float16(onnx.load(args.out), keep_io_types=True)
        fp16_out = args.out.replace(".onnx", ".fp16.onnx")
        onnx.save(m, fp16_out)
        print("wrote", fp16_out)


if __name__ == "__main__":
    main()
