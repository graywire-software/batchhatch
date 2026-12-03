# Build and use batchhatch on macOS

Use an Apple Silicon Mac with Xcode 26 or newer, its command-line tools, and Node.js 24 with npm. The build helper stages the project in `~/Library/Caches/batchhatch-macos` so it can build and sign on local disk.

```sh
bash scripts/local-mac.sh install

# Set up the model converter once using Python 3.9 through 3.12.
python3 -m venv "$HOME/Library/Caches/batchhatch-coreml-tools"
"$HOME/Library/Caches/batchhatch-coreml-tools/bin/pip" install -r scripts/coreml-requirements.txt

bash scripts/local-mac.sh build:mac
bash scripts/local-mac.sh start:mac
bash scripts/local-mac.sh dist:mac:native
```

Use `BATCHHATCH_COREML_PYTHON` to point to another Python environment for model conversion. The unpacked app is in `~/Library/Caches/batchhatch-macos/.native-mac/`. The packaging command writes an ad hoc signed DMG and `SHA256SUMS.txt` to `dist/mac-native/`.

## Install and use

Open the DMG and drag **batchhatch** into **Applications**. Drop files into the window or use **Command+O**. **Command+Return** hatches the batch, and **Command+N** opens a new batch. Dropping files onto the app in Finder or the Dock also opens a new batch.

In Finder, select files and choose **Services > Add to batch**. If the command is missing, use **Help > Refresh Finder service** and check **Services** in the macOS Keyboard Shortcuts settings.

Use **Add Action** to chain rename operations, then review the final names in **Export**. See [rename expressions](rename-expressions.md) for numbering and dates and [AI upscaling](ai-upscaling.md) for enlarging images. Conversion and resizing preserve originals. After loading a preset with a Windows output path, choose a destination on your Mac.

## Check a build

Run `npm run test:mac` from the staged checkout after building the unpacked app. Use `npm run test:mac:package` to check the packaged build.
