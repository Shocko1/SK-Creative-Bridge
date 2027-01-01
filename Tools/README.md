# Local tools

The [registry](tools.json) maps names to paths relative to the checkout. Run [setup](../setup.ps1) first. It links existing installations into an ignored local folder. Keep them installed. Never add executables, private configuration, credentials, media, logs or model weights to a commit.

| Component | What SK uses it for |
| --- | --- |
| Node.js and npm | Host communication, the MCP server and command-line programs |
| Python x64 | Discovery, background launch, application checks and Dynamic Link |
| FFmpeg and FFprobe | Stream inspection, proxies, retiming, local conversions and delivery checks |
| Optional camera environment | Reconstructing camera and motion evidence with numerical Python packages |

Use the Node and Python paths in the registry when requesting commands from an agent. For portable installs, pass the setup script a tools root containing Node/node.exe, Python/python.exe and FFmpeg/bin/ffmpeg.exe with ffprobe.exe alongside it. Explicit -NodeDir, -PythonDir and -FfmpegDir are also supported. Local tool links are not part of a checkout.

## Included helpers

- [Media analysis](Project/analysis/MEDIA.md) inspects stream timing and makes contact sheets from authorized media. Check adjacent frames for fast motion or exact cuts.
- [Caption adapter](Project/analysis/captions.cjs) accepts timed words supplied by a user or a separate recognizer. Keep the chosen language, wording and style with the job. Review timings against the edited audio before importing the subtitle file. See [Premiere captions](../The%20bridge/Pr/README.md#audio-and-captions).
- [Motion placement](Project/motion/place.cjs) places an existing render. The renderer is a separate choice.
- [Media workflows](../The%20bridge/Workflows/Media/README.md) cover proxies, retiming and local delivery. [Dynamic Link](../The%20bridge/Workflows/Dynamic%20Link/README.md) covers moving editable material between hosts.

Speech recognition, optical character recognition and motion generation are optional. Choose a suitable tool for the job and get permission before sending any media to an external service. No service key is needed to use the bridge.
