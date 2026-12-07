---

## status: accepted

# Run Cohere Transcribe 2 in ONNX Runtime

Use the existing CPU ONNX Runtime with the pinned Whisperian exports so both
Cohere Transcribe 2 variants work offline without adding another inference
runtime or deploying the original checkpoint framework. The full export uses
8-bit encoder and cache-initializer weights and an FP32 decoder. Nano uses
4-bit weights across all three stages to fit a smaller download budget.

The exports use a new graph and prompt contract, so they have a separate model
family from the original Cohere Transcribe. ONNX Runtime's `MatMulNBits` operator
is required. The installer verifies the packed weights, restores and verifies
the external data in staging, and probes the three graphs before atomic
activation. This trades additional space during installation for smaller
downloads and keeps the installed model usable directly by ONNX Runtime.

The exported graphs produce text. Speech Kit uses its existing utterance
timing for dictation and media transcription. The bundled catalog and native
adapter ship together through the sidecar-bearing release workflow.

[Full export](https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx/tree/cfdd2bb45b4ca7f9aa0485b3b9866b07c7d1b9a8) ·
[Nano export](https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/tree/d3beeb71aba1920e59e2e3b83ecae8a5501c42bf)
