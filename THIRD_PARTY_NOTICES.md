# Third-Party Notices

Speech Kit embeds or downloads the following model artifacts so speech
processing works offline. Downloaded catalog artifacts are verified against
pinned sizes and SHA-256 hashes before activation.

## OpenAI Whisper models and whisper.cpp

- Work: OpenAI Whisper speech-recognition models, including quantized multilingual Small and Large V3 Turbo exports.
- Original model source and license: https://github.com/openai/whisper and https://github.com/openai/whisper/blob/main/LICENSE
- GGML conversion and runtime: https://github.com/ggml-org/whisper.cpp
- Official converted artifact snapshot: https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1
- License: MIT. Retain the upstream copyright and permission notices when redistributing models or runtime binaries.

The managed catalog pins each downloaded artifact's exact SHA-256 and size.
Quantized model choices use distinct model IDs; existing selections are preserved.

## FFmpeg media decoder (separate helper build)

- Work: FFmpeg 9.0.2 command-line executables, `ffmpeg` and `ffprobe`
- Source: https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz
- Source SHA-256: `8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`
- License guidance: https://ffmpeg.org/legal.html
- Build recipe: `scripts/build-media-ffmpeg.sh`

The helper build disables GPL and nonfree components and automatic external
library detection. Each platform artifact must include the exact source archive,
build configuration, LGPL license files, and SHA-256 manifest produced by the
recipe. The plugin invokes the executables as separate processes for local
media decoding; it does not link FFmpeg libraries. Publish the source alongside
any distributed binaries and retain its license notices.

## yt-dlp helper (optional download)

- Work: yt-dlp standalone release helper, version `2026.08.19`
- Source and release assets: https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19
- Upstream license details: https://github.com/yt-dlp/yt-dlp#licensing
- Hashes: SHA-256 values are pinned in `src/media/youtube-helper-installer.ts`.

The user may install the platform-specific executable from the official upstream
release in Settings. The app verifies the downloaded bytes against the pinned
SHA-256 before writing the helper. yt-dlp's upstream licensing notice says its
standalone PyInstaller executables include GPLv3-or-later components; see the
upstream notice for the bundled components and their terms. The helper is a
separate process and is not linked into the plugin.

## Microsoft Visual C++ runtime (Windows ARM64 sidecar)

- Work: Visual C++ Redistributable runtime DLLs (`vcruntime140.dll`, `msvcp140*.dll`, and companions) for ARM64
- License: Microsoft Visual Studio license terms, Distributable Code
- Guidance: https://learn.microsoft.com/cpp/windows/redistributing-visual-cpp-files

The Windows ARM64 sidecar archive ships these DLLs unmodified next to the
executables (app-local deployment), copied from the Visual Studio redistributable
folder at build time.

## Silero voice-activity-detection model

- Work: Silero VAD
- Version: 6.2.1
- Copyright (c) 2020-present Silero Team
- Source: https://github.com/snakers4/silero-vad
- Packaged artifact: https://pypi.org/project/silero-vad/6.2.1/
- License: MIT

The `silero_vad.onnx` model from the official Silero VAD Python package is
embedded in the sidecar executable.

MIT License

Copyright (c) 2020-present Silero Team

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Tencent HY-MT 2 and llama.cpp

Translation uses a packaged helper built from llama.cpp through the
version-pinned `llama-cpp-2` Rust binding. llama.cpp and llama-cpp-2 are
licensed under the MIT license (llama-cpp-2 also offers Apache-2.0).

The optional Tencent HY-MT 2 models are not distributed in plugin or sidecar
archives. When the user chooses Install, a selected Q4_K_M model is downloaded
directly from the pinned upstream Tencent repository. The models are licensed
under Apache-2.0; retain Tencent's upstream attribution and notices:
https://raw.githubusercontent.com/Tencent-Hunyuan/Hy-MT2/71928c82b61fc04e0289ad7eab1faf5ebef721b2/LICENSE.txt

No endorsement by Tencent, llama.cpp, or llama-cpp-2 contributors is implied.

## Cohere Transcribe 2 and Transcribe 2 Nano

Cohere Labs publishes the original models under the Apache License 2.0.
Whisperian independently converted them to ONNX, quantized MatMul weights, and
packed external weights losslessly for download. The exports omit the model's
timestamp and alignment heads. Speech Kit downloads the pinned exports directly
when requested and restores their weights locally. Each installed model includes
the export's Apache license and notice.

- Cohere Transcribe 2 source revision `c35c5b1691ad18ca00ffca6b172a5c9056cb6091`
  and Whisperian export revision `cfdd2bb45b4ca7f9aa0485b3b9866b07c7d1b9a8`.
  [Source](https://huggingface.co/CohereLabs/cohere-transcribe-2.0/tree/c35c5b1691ad18ca00ffca6b172a5c9056cb6091) ·
  [License](https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx/blob/cfdd2bb45b4ca7f9aa0485b3b9866b07c7d1b9a8/LICENSE) ·
  [Notice](https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx/blob/cfdd2bb45b4ca7f9aa0485b3b9866b07c7d1b9a8/NOTICE.md)
- Cohere Transcribe 2 Nano source revision `1ea4724e9732ff393f54a14063c70fe1641fd6a6`
  and Whisperian export revision `d3beeb71aba1920e59e2e3b83ecae8a5501c42bf`.
  [Source](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/tree/1ea4724e9732ff393f54a14063c70fe1641fd6a6) ·
  [License](https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/blob/d3beeb71aba1920e59e2e3b83ecae8a5501c42bf/LICENSE) ·
  [Notice](https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/blob/d3beeb71aba1920e59e2e3b83ecae8a5501c42bf/NOTICE.md)

## NVIDIA Nemotron Speech English streaming model

- Work: `nvidia/nemotron-speech-streaming-en-0.6b`
- Related NVIDIA model documentation revision:
  `ebe59e5a817142986528bbbee5dba8db7b38ed50`
- The exact NVIDIA checkpoint used by the published conversion is not recorded.
- Derived 560 ms int8 ONNX export revision:
  `52056fdc070914a48dcd68b31b44d6a6f5b85902`
- Export implementation: sherpa-onnx
  (`4fa889824497c22a874fb3cbf5fbd58425da89bb`)
- License: NVIDIA Open Model License Agreement
- Canonical agreement:
  https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/
- Attribution: Licensed by NVIDIA Corporation under the NVIDIA Open Model License

The catalog downloads this derived ONNX model directly from the pinned export
repository. Model weights are not bundled with the plugin or sidecar. They use
the NVIDIA agreement, including its use and redistribution conditions. The
installer links to those terms before the download.

## NVIDIA Nemotron 3.5 ASR streaming model

- Work: `nvidia/nemotron-3.5-asr-streaming-0.6b`
- NVIDIA checkpoint revision: `f3d333391852ba876df169dcc9ba902d25b6ab0b`
- Derived 560 ms int8 ONNX export revision:
  `ab43d895f5985b1bbab8b6eac8607fcdc05343f3`
- Derived 160 ms int8 ONNX export revision:
  `b3a4dbde84fba1a13cb4270e6730b525ac6a2db6`
- Export implementation: sherpa-onnx
  (`f71d85ff2f07422014f55fa89cb083fa52cce71f`, merged as
  `6a204636c4b8d97b45e8c4ab4a22e0067162b637`)
- License: OpenMDW License Agreement, version 1.1 (OpenMDW-1.1)
- Canonical agreement: https://openmdw.ai/license/1-1/

The catalog downloads the derived ONNX encoder, decoder, joiner, and tokenizer
directly from the pinned export repository. The model and derived weights are
not MIT-licensed. The ONNX conversion and int8 quantization modify the original
NVIDIA checkpoint's packaging and numerical representation.

### OpenMDW License Agreement, version 1.1 (OpenMDW-1.1)

By exercising rights granted to you under this agreement, you accept and agree
to its terms.

As used in this agreement, "Model Materials" means the materials provided to
you under this agreement, consisting of: (1) one or more machine learning
models (including architecture and parameters); and (2) all related artifacts
(including associated data, documentation and software) that are provided to
you hereunder.

Subject to your compliance with this agreement, permission is hereby granted,
free of charge, to deal in the Model Materials without restriction, including
under all copyright, patent, database, and trade secret rights included or
embodied therein.

If you distribute any portion of the Model Materials, you shall retain in your
distribution (1) a copy of this agreement, and (2) all copyright notices and
other notices of origin included in the Model Materials that are applicable to
your distribution.

If you file, maintain, or voluntarily participate in a lawsuit against any
person or entity asserting that the Model Materials directly or indirectly
infringe any patent or copyright, then all rights and grants made to you
hereunder are terminated, unless that lawsuit was in response to a
corresponding lawsuit first brought against you.

This agreement does not impose any restrictions or obligations with respect to
any use, modification, or sharing of any outputs generated by using the Model
Materials.

THE MODEL MATERIALS ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NONINFRINGEMENT,
ACCURACY, OR THE ABSENCE OF LATENT OR OTHER DEFECTS OR ERRORS, WHETHER OR NOT
DISCOVERABLE, ALL TO THE GREATEST EXTENT PERMISSIBLE UNDER APPLICABLE LAW.

YOU ARE SOLELY RESPONSIBLE FOR (1) CLEARING RIGHTS OF OTHER PERSONS THAT MAY
APPLY TO THE MODEL MATERIALS OR ANY USE THEREOF, INCLUDING WITHOUT LIMITATION
ANY PERSON'S COPYRIGHTS OR OTHER RIGHTS INCLUDED OR EMBODIED IN THE MODEL
MATERIALS; (2) OBTAINING ANY NECESSARY CONSENTS, PERMISSIONS OR OTHER RIGHTS
REQUIRED FOR ANY USE OF THE MODEL MATERIALS; OR (3) PERFORMING ANY DUE
DILIGENCE OR UNDERTAKING ANY OTHER INVESTIGATIONS INTO THE MODEL MATERIALS OR
ANYTHING INCORPORATED OR EMBODIED THEREIN.

IN NO EVENT SHALL THE PROVIDERS OF THE MODEL MATERIALS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE MODEL MATERIALS, THE
USE THEREOF OR OTHER DEALINGS THEREIN.

### Nemotron export and runtime reference implementations

- Work: sherpa-onnx
- Copyright (c) 2023-2026 Xiaomi Corporation and sherpa-onnx contributors
- Source:
  https://github.com/k2-fsa/sherpa-onnx/tree/f71d85ff2f07422014f55fa89cb083fa52cce71f
- Work: NeMo
- Copyright (c) 2018-2026 NVIDIA Corporation
- Source:
  https://github.com/NVIDIA/NeMo/tree/06312c963ce69c308d67ec7f129800ba594d9565
- Work: kaldi-native-fbank v1.22.3
- Copyright (c) 2022 Xiaomi Corporation and kaldi-native-fbank contributors
- Source: https://github.com/csukuangfj/kaldi-native-fbank/tree/v1.22.3
- License: Apache License 2.0
  https://www.apache.org/licenses/LICENSE-2.0

The Nemotron adapter's native Rust graph orchestration and feature frontend
follow these reference implementations' published behavior. No NeMo,
sherpa-onnx, or kaldi-native-fbank binary is linked or bundled.

## Pocket TTS read-aloud models

- Work: Pocket TTS
- Creator: Kyutai
- Model and voice-state source:
  https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/tree/e041936c75475d350b405bc870bcf7c22da4e9e6
- Derived INT8 ONNX export:
  https://huggingface.co/KevinAHM/pocket-tts-onnx/tree/58a6d00cf13d239b6748cb0769f35c580a8f606c
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
  https://creativecommons.org/licenses/by/4.0/

The model catalog downloads selected Pocket TTS graphs and voice embeddings on
demand for English, French, German, Spanish, Portuguese, and Italian read
aloud. The derived artifacts convert and quantize the original weights to INT8
ONNX, changing their packaging and numerical representation. They are not
covered by this project's MIT license. No endorsement by Kyutai or the ONNX
export author is implied.

## Supertonic 3 read-aloud model

- Work: Supertonic 3
- Creator: Supertone
- Model, ONNX graph, and voice-style source:
  https://huggingface.co/Supertone/supertonic-3/tree/3cadd1ee6394adea1bd021217a0e650ede09a323
- License: OpenRAIL-M
  https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE

The model catalog downloads the pinned Supertonic graphs and selected voice
styles on demand for local read aloud. These artifacts are not covered by this
project's MIT license; the catalog shows the model license before installation.
No endorsement by Supertone is implied.

## Firefox Translations models and Bergamot WebAssembly runtime

- Work: Firefox Translations release models and Bergamot translator
- Creators: Mozilla, the Bergamot project, and contributors
- Model source: https://mozilla.github.io/translations/firefox-models/
- Runtime source:
  https://github.com/mozilla-firefox/firefox/tree/0e9cfbb4fca901314b1b18f871ae23d5adb16c0f/toolkit/components/translations/bergamot-translator
- License: Mozilla Public License 2.0 (MPL-2.0)
  https://www.mozilla.org/MPL/2.0/

The model catalog downloads SHA-256-pinned translation models, vocabularies,
lexicons, JavaScript glue, and the WebAssembly Bergamot runtime on demand.
Translation then runs locally in an isolated worker. These files are not
covered by this project's MIT license. The plugin does not modify the
downloaded source-form JavaScript glue.

## FLEURS multilingual speech fixtures

- Work: FLEURS: Few-shot Learning Evaluation of Universal Representations of
  Speech
- Authors: Alexis Conneau, Min Ma, Simran Khanuja, Yu Zhang, Vera Axelrod,
  Siddharth Dalmia, Jason Riesa, Clara Rivera, and Ankur Bapna
- Source: https://huggingface.co/datasets/google/fleurs
- Paper: https://arxiv.org/abs/2205.12446
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
  https://creativecommons.org/licenses/by/4.0/

This project redistributes FLEURS validation recordings for multilingual ASR
integration testing. The parallel clips read sentence 1577 in Spanish, German,
French, Portuguese, Italian, Dutch, Japanese, Croatian, and Serbian. Additional
German readings of sentences 1617 and 1618 and an English reading of sentence
1527 cover natural longer utterances.
The fixtures use 16 kHz mono signed 16-bit PCM WAV; speech content was not
intentionally modified. Exact dataset configuration, row, recording ID,
conversion, and derived-file SHA-256 are recorded in
`native/tests/fixtures/multilingual.json` and `native/tests/fixtures/long-german.json`.
No endorsement by Google, the FLEURS authors, or dataset contributors is implied.

## WeSpeaker speaker-embedding model

- Work: `wespeaker_en_voxceleb_resnet34_LM`
- Project: WeSpeaker
- Source:
  https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx
- Upstream model information:
  https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
  https://creativecommons.org/licenses/by/4.0/

The model was trained on the VoxCeleb2 Dev dataset and follows that dataset's
CC BY 4.0 license, as documented by WeSpeaker. This project redistributes the
model in ONNX form, embeds it in the sidecar executable, and supplies a
compatible Rust filterbank frontend. The learned weights were not intentionally
modified. No endorsement by WeSpeaker, the VoxCeleb authors, or dataset
contributors is implied. The model is provided without warranties.

## pyannote speaker-segmentation model

- Work: `pyannote/segmentation-3.0`
- Copyright (c) 2023 CNRS
- Source: https://huggingface.co/pyannote/segmentation-3.0
- ONNX export:
  https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models
- License: MIT

The model was exported to ONNX by the sherpa-onnx project and is embedded in the
sidecar executable.

MIT License

Copyright (c) 2023 CNRS

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Qwen3-ASR and the native ASR helper

Qwen3-ASR 0.6B and 1.7B are developed by the Alibaba Qwen team and licensed
under Apache-2.0. Model weights are explicit upstream downloads, not included in
plugin or sidecar archives. Original checkpoints and terms:

- https://huggingface.co/Qwen/Qwen3-ASR-0.6B/tree/5eb144179a02acc5e5ba31e748d22b0cf3e303b0
- https://huggingface.co/Qwen/Qwen3-ASR-1.7B/tree/7278e1e70fe206f11671096ffdd38061171dd6e5
- https://github.com/QwenLM/Qwen3-ASR/blob/7c6daf77a2421100f5fb066495372c00129d39ff/LICENSE
- https://www.apache.org/licenses/LICENSE-2.0

The ggml-org Q8 GGUF conversion changes the model representation. The managed
artifact pins and source revisions identify the exact decoder/projector pair.
The ASR helper uses llama.cpp MTMD through llama-cpp-2 0.1.160 and
llama-cpp-sys-2 0.1.161. It accepts bounded PCM directly; it does not expose
MTMD's image/video/file-decoder interfaces or require an external media program.
No endorsement by Qwen, Alibaba, or ggml contributors is implied.

MTMD's linked components carry these retained notices from the pinned vendored
source. The selected licenses are MIT for llama.cpp and stb_image, MIT-0 for
miniaudio, BSD-2-Clause for xxHash, public domain for Igor Pavlov's SHA-256, MIT
for rotate-bits, and the Unlicense for sheredom subprocess.h.

### llama.cpp / MTMD

```text
MIT License

Copyright (c) 2023-2026 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### stb_image

```text
Copyright (c) 2017 Sean Barrett
Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### miniaudio (MIT-0)

```text
Copyright 2026 David Reid

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### xxHash

```text
xxHash Library
Copyright (c) 2012-2021 Yann Collet
All rights reserved.

BSD 2-Clause License (https://www.opensource.org/licenses/bsd-license.php)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this
  list of conditions and the following disclaimer in the documentation and/or
  other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### SHA-256

```text
2010-06-11 : Igor Pavlov : Public domain
```

### rotate-bits

```text
MIT License

Copyright (c) 2021 William Casarin <jb55@jb55.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### sheredom subprocess.h

```text
This is free and unencumbered software released into the public domain.

Anyone is free to copy, modify, publish, use, compile, sell, or
distribute this software, either in source code form or as a compiled
binary, for any purpose, commercial or non-commercial, and by any
means.

In jurisdictions that recognize copyright laws, the author or authors
of this software dedicate any and all copyright interest in the
software to the public domain. We make this dedication for the benefit
of the public at large and to the detriment of our heirs and
successors. We intend this dedication to be an overt act of
relinquishment in perpetuity of all present and future rights to this
software under copyright law.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR
OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.

For more information, please refer to <http://unlicense.org/>
```
